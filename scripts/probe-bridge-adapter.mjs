// Drives the bridge's own SDK adapter against a real dsh. Started by
// probe-dsh-compat.mjs, which provides the scratch home and the model fixture.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SdkDshAdapter } from '../src/adapters/dsh/sdk-adapter.js';
import { ensureSdkProfile, resolveSdkLaunch } from '../src/adapters/dsh/sdk-runtime.js';

const workspace = process.env.DSH_LARK_WORKSPACE;
const outside = process.env.COMPAT_OUTSIDE_FILE;
const runtime = { home: process.env.HOME, env: process.env, bin: process.env.COMPAT_HARNESS_BIN };
const createAdapter = () => new SdkDshAdapter({
  launch: resolveSdkLaunch(runtime), provider: 'compat-local', model: 'compat-model',
});

async function turn(adapter, prompt, { sessionId, bypass = false, onTool } = {}) {
  const run = adapter.run({
    runId: prompt, runtimeKey: 'compat', prompt, cwd: workspace, sessionId, bypassPermissions: () => bypass,
  });
  const result = { sessionId, text: '', end: undefined, error: undefined };
  let toolSeen = false;
  for await (const event of run.events) {
    if (event.type === 'system') result.sessionId = event.sessionId;
    if (event.type === 'text') result.text += event.delta;
    if (event.type === 'tool_use' && event.input !== undefined && !toolSeen) {
      toolSeen = true;
      onTool?.(run);
    }
    if (event.type === 'done') result.end = event.terminationReason;
    if (event.type === 'error') Object.assign(result, { error: event.message, resumeRejected: event.resumeRejected });
  }
  return result;
}

async function expectText(adapter, prompt, expected, options) {
  const result = await turn(adapter, prompt, options);
  assert.ok(result.text.endsWith(expected), `${prompt} -> ${JSON.stringify(result)}`);
  return result;
}

await ensureSdkProfile(runtime);
let adapter = createAdapter();
try {
  const first = await expectText(adapter, 'Call lark_notify once.', 'tool-ok');
  await expectText(adapter, 'Continue the same session.', 'resume-ok', { sessionId: first.sessionId });
  await adapter.dispose();
  adapter = createAdapter();
  await expectText(adapter, 'Continue the same session.', 'resume-ok', { sessionId: first.sessionId });
  console.log('[probe] sdk session continues in the same and in a new process');

  const missing = await turn(adapter, 'Continue the same session.', { sessionId: 'session-missing' });
  assert.equal(missing.resumeRejected, true, missing.error);
  console.log('[probe] sdk reports a session it cannot resume');

  await expectText(adapter, 'Call lark_ask_user once.', 'ask-ok');
  await expectText(adapter, 'Verify the enforced plan gate.', 'plan-gate-ok');
  await expectText(adapter, 'Verify rejected approval recovery.', 'approval-reject-recovered');
  console.log('[probe] sdk question, plan gate, approval and rejection ok');

  let settled;
  await expectText(adapter, 'Verify steering.', 'steer-ok', {
    bypass: true,
    onTool: (run) => { settled = run.steer({ prompt: 'compat-steer-marker', display: 'steer' }).then((receipt) => receipt?.settled); },
  });
  assert.equal(await settled, 'inserted');
  console.log('[probe] sdk message inserted between tool calls');

  const stopped = await turn(adapter, 'Verify interruption.', {
    bypass: true, onTool: (run) => { void run.stop(); },
  });
  assert.equal(stopped.end, 'interrupted');
  await expectText(adapter, 'Continue after interruption.', 'interrupt-resume-ok', { sessionId: stopped.sessionId });
  console.log('[probe] sdk turn interrupted and session continued');

  await expectText(adapter, 'Verify bypass.', 'bypass-ok', { bypass: true });
  assert.ok(existsSync(outside), 'bypass did not lift the file sandbox');
  console.log('[probe] sdk bypass runs without plan, approval or sandbox');
} finally {
  await adapter.dispose();
}
