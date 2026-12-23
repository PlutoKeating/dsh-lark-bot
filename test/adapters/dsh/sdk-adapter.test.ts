import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessClientOptions } from '@deepseek-ai/dsh-sdk-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRun, AgentRunOptions, FollowUpRun } from '../../../src/adapters/types.js';
import { SdkDshAdapter, type SdkAdapterOptions } from '../../../src/adapters/dsh/sdk-adapter.js';

import { collect, FakeHarnessClient } from './fake-harness-client.js';

interface Created {
  cwd: string;
  options: HarnessClientOptions;
  client: FakeHarnessClient;
}

function setup(
  overrides: Partial<SdkAdapterOptions> = {},
  configure: (client: FakeHarnessClient, index: number) => void = () => undefined,
) {
  const created: Created[] = [];
  const adapter = new SdkDshAdapter({
    launch: { command: 'node', args: ['bin.js', '--profile', 'dsh-lark'], profile: 'dsh-lark' },
    provider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    clientFactory: (cwd, options) => {
      const client = new FakeHarnessClient();
      configure(client, created.length);
      created.push({ cwd, options, client });
      return client.asClient();
    },
    ...overrides,
  });
  return { adapter, created };
}

function options(overrides: Partial<AgentRunOptions> = {}): AgentRunOptions {
  return {
    runId: 'r1',
    prompt: 'hi',
    cwd: '/tmp/a',
    sessionId: undefined,
    model: undefined,
    images: undefined,
    stopGraceMs: undefined,
    ...overrides,
  };
}

/** Wait for the prompt number `count` of a client and put its session into a running turn. */
async function running(client: FakeHarnessClient, count = 1): Promise<string> {
  await vi.waitFor(() => expect(client.prompts).toHaveLength(count));
  const { sessionId } = client.prompts[count - 1]!;
  client.status(sessionId, 'running');
  return sessionId;
}

/** Let one run finish normally. */
async function finish(run: AgentRun, client: FakeHarnessClient, count = 1) {
  client.endTurn(await running(client, count));
  return collect(run);
}

describe('SdkDshAdapter', () => {
  it('serves later runs of one conversation from the same process', async () => {
    const { adapter, created } = setup();
    const first = adapter.run(options({ sessionId: 'session-1' }));
    const client = created[0]!.client;
    const sessionId = await running(client);
    client.answer(sessionId, 'ok');
    const events = await collect(first);
    expect(events.map((event) => event.type)).toContain('text');
    expect(events.at(-1)).toMatchObject({ type: 'done', sessionId: 'session-1' });

    await finish(adapter.run(options({
      runId: 'r2',
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
    })), client, 2);
    expect(created.map(({ cwd }) => cwd)).toEqual(['/tmp/a']);
    expect(client.initializations).toEqual([
      expect.objectContaining({ cwd: '/tmp/a', provider: 'deepseek-official', model: 'deepseek-v4-flash' }),
    ]);
    await adapter.dispose();
  });

  it('keeps the process on stop and closes every process on dispose', async () => {
    const { adapter, created } = setup();
    const stopped = adapter.run(options());
    await running(created[0]!.client);
    await stopped.stop();
    expect((await collect(stopped)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect(created[0]!.client.closeCount).toBe(0);

    const active = adapter.run(options({ runId: 'r2', cwd: '/tmp/b' }));
    await running(created[1]!.client);
    await adapter.dispose();
    expect(created.map(({ client }) => client.closeCount)).toEqual([1, 1]);
    expect((await collect(active)).at(-1)).toMatchObject({ type: 'error' });
    expect(() => adapter.run(options())).toThrow(/disposed/);
  });

  it('stopping one scope does not affect another scope in the same cwd', async () => {
    const { adapter, created } = setup();
    const runA = adapter.run(options({ runtimeKey: 'scope-a\0/tmp/a' }));
    const runB = adapter.run(options({ runId: 'r2', runtimeKey: 'scope-b\0/tmp/a' }));
    expect(created).toHaveLength(2);
    await running(created[0]!.client);
    const sessionB = await running(created[1]!.client);
    await runA.stop();
    created[1]!.client.endTurn(sessionB);
    expect((await collect(runB)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    await adapter.dispose();
  });

  it('gives a concurrent run with the same binding its own session', async () => {
    const { adapter, created } = setup();
    const runA = adapter.run(options({ sessionId: 'session-shared' }));
    const runB = adapter.run(options({ runId: 'r2', sessionId: 'session-shared' }));
    expect(created).toHaveLength(1);
    const client = created[0]!.client;
    await vi.waitFor(() => expect(client.prompts).toHaveLength(2));
    const other = client.prompts.map(({ sessionId }) => sessionId).find((id) => id !== 'session-shared');
    expect(other).toBeDefined();
    expect(client.resumed).toEqual(['session-shared']);
    client.answer(other!, 'b');
    expect((await collect(runB)).at(-1)).toMatchObject({ type: 'done', sessionId: other });
    expect(adapter.canResume({ sessionId: 'session-shared' })).toBe(false);
    client.answer('session-shared', 'a');
    expect((await collect(runA)).at(-1)).toMatchObject({ type: 'done', sessionId: 'session-shared' });
    await adapter.dispose();
  });

  it('hot-switches the route on a new process that starts after the idle one closed', async () => {
    const { adapter, created } = setup({}, (client, index) => {
      if (index === 1) {
        client.onInitialize = () => {
          expect(created[0]!.client.closeCount).toBe(1);
          return Promise.resolve();
        };
      }
    });
    await finish(adapter.run(options({ sessionId: 'session-1' })), created[0]!.client);
    const second = adapter.run(options({
      runId: 'r2',
      sessionId: 'session-1',
      provider: 'kingapi',
      model: 'doubao-seed-2-0-lite-260428',
    }));
    expect(created).toHaveLength(2);
    expect((await finish(second, created[1]!.client)).at(-1)).toMatchObject({
      type: 'done',
      sessionId: 'session-1',
    });
    expect(created[1]!.client.initializations).toEqual([
      expect.objectContaining({ provider: 'kingapi', model: 'doubao-seed-2-0-lite-260428' }),
    ]);
    expect(created[1]!.client.resumed).toEqual(['session-1']);
    await adapter.dispose();
  });

  it('retires (not kills) the old process when the route switches mid-flight', async () => {
    const { adapter, created } = setup();
    const first = adapter.run(options({ sessionId: 'session-1' }));
    await running(created[0]!.client);
    const second = adapter.run(options({ runId: 'r2', sessionId: 'session-2', model: 'other' }));
    // The new process does not wait for the busy one.
    await finish(second, created[1]!.client);
    expect(created[0]!.client.closeCount).toBe(0);
    expect(adapter.canResume({ sessionId: 'session-1' })).toBe(false);

    created[0]!.client.endTurn('session-1');
    expect((await collect(first)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    await vi.waitFor(() => expect(created[0]!.client.closeCount).toBe(1));
    expect(adapter.canResume({ sessionId: 'session-1' })).toBe(true);
    await adapter.dispose();
  });

  it('restarts the process when the dsh configuration changed', async () => {
    let revision = 'a';
    const { adapter, created } = setup({ revision: () => revision });
    await finish(adapter.run(options()), created[0]!.client);
    revision = 'b';
    await finish(adapter.run(options({ runId: 'r2' })), created[1]!.client);
    expect(created[0]!.client.closeCount).toBe(1);
    await finish(adapter.run(options({ runId: 'r3' })), created[1]!.client, 2);
    expect(created).toHaveLength(2);
    await adapter.dispose();
  });

  it('replaces a process that died', async () => {
    const { adapter, created } = setup();
    const first = adapter.run(options({ sessionId: 'session-1' }));
    await running(created[0]!.client);
    created[0]!.client.die('exit code 137');
    expect((await collect(first)).at(-1)).toMatchObject({ type: 'error', message: 'exit code 137' });
    const second = adapter.run(options({ runId: 'r2', sessionId: 'session-1' }));
    expect(created).toHaveLength(2);
    expect((await finish(second, created[1]!.client)).at(-1)).toMatchObject({ sessionId: 'session-1' });
    expect(created[1]!.client.resumed).toEqual(['session-1']);
    await adapter.dispose();
  });

  it('can resume any persisted session that no turn is using', async () => {
    const { adapter, created } = setup();
    expect(adapter.resumeCapable).toBe(true);
    // Persisted by an earlier bridge process.
    expect(adapter.canResume({ sessionId: 'session-old' })).toBe(true);
    const run = adapter.run(options({ sessionId: 'session-old' }));
    expect(adapter.canResume({ sessionId: 'session-old' })).toBe(false);
    await finish(run, created[0]!.client);
    expect(adapter.canResume({ sessionId: 'session-old' })).toBe(true);
    await adapter.dispose();
  });

  it('runs a dsh command in a reopened session, and a message sent meanwhile shares that session', async () => {
    const { adapter, created } = setup();
    const target = { ...options({ runtimeKey: 'a', sessionId: 's1' }), sessionId: 's1' };
    const answer = adapter.nativeCommand(target, '/compact', false);
    const run = adapter.run(target);
    expect(await answer).toEqual({ kind: 'success', text: 'done' });
    const { client } = created[0]!;
    await finish(run, client);
    expect(created).toHaveLength(1);
    expect(client.resumed).toEqual(['s1']);
    expect(client.prompts[0]!.sessionId).toBe('s1');
  });

  it('starts a session for a dsh command and announces the turns it causes', async () => {
    const { adapter, created } = setup();
    const followUps: FollowUpRun[] = [];
    adapter.onFollowUp((followUp) => followUps.push(followUp));
    await adapter.nativeCommand({ ...options({ runtimeKey: 'a' }), sessionId: 'new' }, '/goal ship it', true);
    const { client } = created[0]!;
    expect(client.resumed).toEqual([]);
    client.answer('new', 'round one');
    await vi.waitFor(() => expect(followUps).toMatchObject([{ sessionId: 'new', runtimeKey: 'a' }]));
  });

  it('says so when this dsh does not know the command', async () => {
    const { adapter } = setup({}, (client) => { client.onQuery = async () => ({ kind: 'prompt', messageId: 'm' }); });
    await expect(adapter.nativeCommand({ ...options(), sessionId: 's1' }, '/goal x', true)).rejects.toThrow('no /goal command');
  });

  it('retries the initialize handshake on the provider registration race', async () => {
    let failures = 1;
    const { adapter, created } = setup({}, (client) => {
      client.onInitialize = () => failures-- > 0
        ? Promise.reject(new Error('no adapter registered for provider "kingapi"'))
        : Promise.resolve();
    });
    const events = await finish(adapter.run(options({ provider: 'kingapi' })), created[0]!.client);
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(created).toHaveLength(1);
    expect(created[0]!.client.initializations).toHaveLength(2);
    await adapter.dispose();
  });

  it('applies permissions again in every process', async () => {
    const { adapter, created } = setup();
    let bypassed = '';
    const runs = ['a', 'b'].map((key) => adapter.run(options({
      runtimeKey: key, sessionId: `session-${key}`, bypassPermissions: () => bypassed === key,
    })));
    await Promise.all(created.map(({ client }) => running(client)));
    bypassed = 'b';
    await adapter.refreshPermissions();
    expect(created.map(({ client }) => client.requests.at(-1)?.params)).toEqual([
      { sessionId: 'session-a', bypass: false },
      { sessionId: 'session-b', bypass: true },
    ]);
    await Promise.all(runs.map((run) => run.stop()));
    await adapter.dispose();
  });

  it('moves a running session to another model and back for its next message', async () => {
    const { adapter, created } = setup();
    const run = adapter.run(options({ sessionId: 'session-1' }));
    const client = created[0]!.client;
    const pro = { provider: 'deepseek-official', model: 'deepseek-v4-pro' };
    const models = () => client.requests.filter(({ method }) => method === 'lark/model').map(({ params }) => params.model);
    expect(await adapter.selectModel('unknown', pro)).toBe(false);
    await running(client);
    expect(await adapter.selectModel('session-1', pro)).toBe(true);
    expect(await adapter.selectModel('session-1', pro)).toBe(false);
    client.endTurn('session-1');
    expect(await collect(run)).toContainEqual({ type: 'model', ...pro });
    await finish(adapter.run(options({ runId: 'r2', sessionId: 'session-1' })), client, 2);
    expect(models()).toEqual(['deepseek-v4-pro', 'deepseek-v4-flash']);
    expect(created).toHaveLength(1);
    await adapter.dispose();
  });

  it('maps a subagent session to its conversation', async () => {
    const { adapter, created } = setup();
    const run = adapter.run(options({ sessionId: 'session-1' }));
    const client = created[0]!.client;
    await running(client);
    client.emit('subagent.started', { parentSessionId: 'session-1', childSessionId: 'child' });
    await vi.waitFor(() => expect(adapter.rootSessionId('child')).toBe('session-1'));
    expect(adapter.rootSessionId('session-1')).toBe('session-1');
    expect(adapter.rootSessionId('unknown')).toBe('unknown');
    await run.stop();
    await adapter.dispose();
  });

  it('announces follow-up runs with their conversation until unsubscribed', async () => {
    const { adapter, created } = setup();
    const followUps: FollowUpRun[] = [];
    const unsubscribe = adapter.onFollowUp((followUp) => { followUps.push(followUp); });
    await finish(adapter.run(options({ runtimeKey: 'scope-a', sessionId: 'session-1' })), created[0]!.client);
    const client = created[0]!.client;
    client.answer('session-1', 'background');
    await vi.waitFor(() => expect(followUps).toHaveLength(1));
    expect(followUps[0]).toMatchObject({
      runtimeKey: 'scope-a',
      sessionId: 'session-1',
      cwd: '/tmp/a',
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
    });
    expect(await collect(followUps[0]!.run)).toContainEqual({ type: 'text', delta: 'background' });

    unsubscribe();
    client.answer('session-1', 'again');
    await finish(adapter.run(options({ runtimeKey: 'scope-b' })), created[1]!.client);
    expect(followUps).toHaveLength(1);
    await adapter.dispose();
  });

  it('routes runtime questions to the active run', async () => {
    const { adapter, created } = setup();
    const answers = [{ id: 'q', selected: ['A'] }];
    const run = adapter.run(options({
      sessionId: 'session-1',
      onUserQuestion: () => Promise.resolve(answers),
    }));
    await running(created[0]!.client);
    const request = { requestId: 'r', sessionId: 'session-1', questions: [] };
    expect(await created[0]!.options.onUserQuestion!(request as never, { signal: new AbortController().signal }))
      .toEqual({ answers });
    await run.stop();
    await adapter.dispose();
  });

  it('starts over after a failed preparation', async () => {
    let attempts = 0;
    const { adapter, created } = setup({
      prepare: () => attempts++ === 0 ? Promise.reject(new Error('disk full')) : Promise.resolve(),
    });
    expect((await collect(adapter.run(options()))).at(-1)).toMatchObject({ type: 'error', message: 'disk full' });
    const retry = adapter.run(options({ runId: 'r2' }));
    expect((await finish(retry, created[1]!.client)).at(-1)).toMatchObject({ type: 'done' });
    await adapter.dispose();
  });
});

describe('SdkDshAdapter availability', () => {
  it('probes with a process of its own and closes it', async () => {
    const { adapter, created } = setup({ probeTimeoutMs: 1_234 });
    expect(await adapter.checkAvailability()).toEqual({ ok: true, error: undefined, version: 'fake-dsh@1.2.3' });
    expect(created[0]!.options.initializeTimeoutMs).toBe(1_234);
    expect(created[0]!.client.closeCount).toBe(1);
  });

  it('reports a failed probe and a disposed adapter', async () => {
    const { adapter, created } = setup({}, (client) => {
      client.onInitialize = () => Promise.reject(new Error('bad route'));
    });
    expect(await adapter.checkAvailability()).toEqual({ ok: false, error: 'bad route', version: undefined });
    expect(created[0]!.client.closeCount).toBe(1);
    await adapter.dispose();
    expect(await adapter.isAvailable()).toBe(false);
    expect(created).toHaveLength(1);
  });
});

describe('SdkDshAdapter process launch', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  /** A tiny JSON-RPC process driven through the published client, no dsh involved. */
  async function adapterFor(initialize: string): Promise<{ adapter: SdkDshAdapter; root: string }> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-lark-fake-runtime-')));
    roots.push(root);
    const script = join(root, 'runtime.mjs');
    await writeFile(script, `
      import { createInterface } from 'node:readline';
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      const notify = (method, params) => send({ method, params });
      createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') return send({ id, ${initialize} });
        if (method === 'session/prompt') {
          const { sessionId } = params;
          const event = (type, data) => notify('session.event', { sessionId, event: { type, data } });
          send({ id, result: { messageId: 'm1' } });
          notify('session.status', { sessionId, status: 'running' });
          event('assistant/message', { message: { content: [{ type: 'text', text: process.argv.slice(2).join(' ') + ' in ' + process.cwd() }] } });
          event('turn/end', { turn: 1, reason: { kind: 'completed' } });
          return notify('session.status', { sessionId, status: 'idle' });
        }
        send({ id, result: {} });
        if (method === 'shutdown') setImmediate(() => process.exit(0));
      });
    `);
    const adapter = new SdkDshAdapter({
      launch: { command: process.execPath, args: [script, '--profile', 'fake'], profile: 'fake' },
      provider: 'p',
      model: 'm',
    });
    return { adapter, root };
  }

  it('runs the launch command in the workspace', async () => {
    const { adapter, root } = await adapterFor(`result: { serverInfo: { name: 'fake', version: '1' } }`);
    try {
      const events = await collect(adapter.run(options({ cwd: root })));
      expect(events).toContainEqual({ type: 'text', delta: `--profile fake in ${root}` });
      expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    } finally {
      await adapter.dispose();
    }
  });

  it('tells the user why the runtime rejected the handshake', async () => {
    const { adapter, root } = await adapterFor(`error: { code: -32000, message: 'model "m" is not configured' }`);
    try {
      const last = (await collect(adapter.run(options({ cwd: root })))).at(-1);
      expect(last).toMatchObject({ type: 'error', message: expect.stringContaining('model "m" is not configured') });
    } finally {
      await adapter.dispose();
    }
  });
});
