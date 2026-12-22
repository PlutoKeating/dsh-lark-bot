import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRun, AgentRunOptions } from '../../../src/adapters/types.js';
import {
  LARK_INTERRUPT,
  LARK_PERMISSION,
  LARK_STEER,
  LARK_WITHDRAW,
} from '../../../src/adapters/dsh/sdk-extension.js';
import { initializeRuntime, SdkRuntime } from '../../../src/adapters/dsh/sdk-session.js';
import { collect, FakeHarnessClient } from './fake-harness-client.js';

afterEach(() => {
  vi.useRealTimers();
});

function setup(overrides: { prepare?: () => Promise<void>; maxTokens?: number; bridgeServer?: boolean } = {}) {
  const client = new FakeHarnessClient();
  const followUps: Array<{ sessionId: string; run: AgentRun }> = [];
  const runtime = new SdkRuntime({
    client: client.asClient(),
    cwd: '/work',
    route: { provider: 'p', model: 'm' },
    revision: 'r1',
    bridgeServer: true,
    prepare: () => Promise.resolve(),
    onFollowUp: (sessionId, run) => followUps.push({ sessionId, run }),
    ...overrides,
  });
  return { client, runtime, followUps };
}

function options(overrides: Partial<AgentRunOptions> = {}): AgentRunOptions {
  return {
    runId: 'run-1',
    prompt: 'hi',
    cwd: '/work',
    sessionId: 's1',
    model: undefined,
    images: undefined,
    stopGraceMs: undefined,
    ...overrides,
  };
}

async function prompted(client: FakeHarnessClient, count = 1): Promise<void> {
  await vi.waitFor(() => expect(client.prompts).toHaveLength(count));
}

/** Start a run and bring its session into a running turn. */
async function running(
  { client, runtime }: ReturnType<typeof setup>,
  overrides: Partial<AgentRunOptions> = {},
): Promise<AgentRun> {
  const count = client.prompts.length + 1;
  const run = runtime.run(options(overrides));
  await prompted(client, count);
  client.status(client.prompts.at(-1)!.sessionId, 'running');
  return run;
}

describe('SdkRuntime turns', () => {
  it('opens a new session, prompts it and settles with done', async () => {
    const order: string[] = [];
    const { client, runtime } = setup({
      maxTokens: 77,
      prepare: () => {
        order.push(`prepare after ${client.calls.length} calls`);
        return Promise.resolve();
      },
    });
    const run = runtime.run(options({ sessionId: undefined }));
    await prompted(client);
    const { sessionId, blocks } = client.prompts[0]!;
    client.answer(sessionId, 'hello');

    expect(await collect(run)).toEqual([
      { type: 'system', sessionId, cwd: '/work', model: 'm' },
      { type: 'text', delta: 'hello' },
      { type: 'text_end' },
      { type: 'done', sessionId, terminationReason: 'normal' },
    ]);
    expect(order).toEqual(['prepare after 0 calls']);
    expect(client.calls).toEqual(['initialize', LARK_PERMISSION, `prompt:${sessionId}`]);
    expect(client.initializations).toEqual([{
      cwd: '/work',
      provider: 'p',
      model: 'm',
      approvalRequests: true,
      capabilities: { userQuestions: true },
      maxTokens: 77,
    }]);
    expect(blocks).toEqual([{ type: 'text', text: 'hi' }]);
    expect(await run.waitForExit(1_000)).toBe(true);
    expect(runtime.busy).toBe(false);
  });

  it('delivers text deltas while the turn is still running', async () => {
    const context = setup();
    const run = await running(context);
    const events = run.events[Symbol.asyncIterator]();
    expect((await events.next()).value).toMatchObject({ type: 'system' });
    context.client.chunk('s1', { type: 'text-delta', text: 'hel' });
    expect((await events.next()).value).toEqual({ type: 'text', delta: 'hel' });
    context.client.chunk('s1', { type: 'text-delta', text: 'lo' });
    expect((await events.next()).value).toEqual({ type: 'text', delta: 'lo' });
    expect(context.runtime.isActive('s1')).toBe(true);
    expect(await run.waitForExit(1)).toBe(false);
    context.client.endTurn('s1');
    expect(await run.waitForExit(1_000)).toBe(true);
  });

  it('resumes a persisted session once and keeps it open for later turns', async () => {
    const { client, runtime } = setup();
    const first = runtime.run(options());
    await prompted(client);
    client.answer('s1', 'one');
    await collect(first);
    const second = runtime.run(options({ runId: 'run-2' }));
    await prompted(client, 2);
    client.answer('s1', 'two');

    expect((await collect(second)).at(-1)).toMatchObject({ type: 'done', sessionId: 's1' });
    expect(client.resumed).toEqual(['s1']);
    expect(client.initializations).toHaveLength(1);
  });

  it('reports a rejected session resume without prompting', async () => {
    const { client, runtime } = setup();
    client.onResume = () => Promise.reject(new Error('no such session'));
    const events = await collect(runtime.run(options()));
    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'no such session',
      resumeRejected: true,
      terminationReason: 'failed',
    });
    expect(client.prompts).toEqual([]);
    expect(runtime.owns('s1')).toBe(false);
    expect(runtime.dead).toBe(false);
  });

  it('sends the permission mode of every turn before its prompt', async () => {
    const context = setup();
    for (const bypassPermissions of [() => true, () => false]) {
      const run = await running(context, { bypassPermissions });
      context.client.endTurn('s1');
      await collect(run);
    }
    expect(context.client.requests).toEqual([
      { method: LARK_PERMISSION, params: { sessionId: 's1', bypass: true } },
      { method: LARK_PERMISSION, params: { sessionId: 's1', bypass: false } },
    ]);
    expect(context.client.calls).toEqual([
      'initialize', 'resume:s1',
      LARK_PERMISSION, 'prompt:s1',
      LARK_PERMISSION, 'prompt:s1',
    ]);
  });

  it('reads the permission mode only when the process is ready', async () => {
    let bypass = true;
    const { client, runtime } = setup({ prepare: async () => { bypass = false; } });
    const run = runtime.run(options({ bypassPermissions: () => bypass }));
    await prompted(client);
    expect(client.requests).toEqual([{ method: LARK_PERMISSION, params: { sessionId: 's1', bypass: false } }]);
    client.status('s1', 'running');
    client.endTurn('s1');
    await collect(run);
  });

  it('applies a changed permission mode to idle sessions too', async () => {
    const context = setup();
    let bypass = true;
    const run = await running(context, { bypassPermissions: () => bypass });
    context.client.endTurn('s1');
    await collect(run);
    bypass = false;
    await context.runtime.refreshPermissions();
    expect(context.client.requests.at(-1)).toEqual({
      method: LARK_PERMISSION, params: { sessionId: 's1', bypass: false },
    });
  });

  it('sends no bridge request to the official server', async () => {
    const context = setup({ bridgeServer: false });
    const run = await running(context);
    context.client.answer('s1', 'safe');
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done' });
    expect(context.client.requests).toEqual([]);
  });

  it('sends image bytes inline with the prompt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-sdk-image-'));
    try {
      const image = join(root, 'exact-image.png');
      const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');
      await writeFile(image, bytes);
      const context = setup();
      const run = await running(context, { prompt: 'inspect this', images: [image] });
      expect(context.client.prompts[0]?.blocks).toEqual([
        { type: 'text', text: 'inspect this' },
        { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png', name: 'exact-image.png' },
      ]);
      context.client.endTurn('s1');
      await collect(run);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails the run on a turn error', async () => {
    const context = setup();
    const run = await running(context);
    context.client.endTurn('s1', { kind: 'error', error: { message: 'boom' } });
    expect((await collect(run)).at(-1)).toEqual({ type: 'error', message: 'boom', terminationReason: 'failed' });
  });

  it('waits for the prompted turn when the session first reports idle', async () => {
    const { client, runtime } = setup();
    const run = runtime.run(options());
    await prompted(client);
    client.status('s1', 'idle');
    client.answer('s1', 'late');
    expect(await collect(run)).toContainEqual({ type: 'text', delta: 'late' });
  });

  it('fails a run whose session goes idle without finishing a turn', async () => {
    const context = setup();
    const run = await running(context);
    context.client.status('s1', 'idle');
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'error', terminationReason: 'failed' });
  });

  it('fails every running session when the process dies', async () => {
    const context = setup();
    const first = await running(context, { sessionId: 's1' });
    const second = await running(context, { sessionId: 's2' });
    context.client.die('exit code 1');
    for (const run of [first, second]) {
      expect((await collect(run)).at(-1)).toEqual({
        type: 'error',
        message: 'exit code 1',
        terminationReason: 'failed',
      });
    }
    expect(context.runtime.dead).toBe(true);
  });

  it('reports the preparation failure and gives the process up', async () => {
    const { client, runtime } = setup({ prepare: () => Promise.reject(new Error('profile broken')) });
    expect((await collect(runtime.run(options()))).at(-1)).toMatchObject({
      type: 'error',
      message: 'profile broken',
    });
    expect(client.calls).toEqual([]);
    expect(runtime.dead).toBe(true);
  });

  it('reports the handshake error rather than the shutdown it causes', async () => {
    const { client, runtime } = setup();
    client.onInitialize = () => Promise.reject(new Error('model "m" is not configured'));
    expect((await collect(runtime.run(options()))).at(-1)).toEqual({
      type: 'error',
      message: 'model "m" is not configured',
      terminationReason: 'failed',
    });
    expect(runtime.dead).toBe(true);
    expect(client.closeCount).toBe(1);
  });
});

describe('SdkRuntime steering', () => {
  const steer = { prompt: 'full text', display: 'short' };

  it('settles as inserted once the message enters the conversation', async () => {
    const context = setup();
    const { client } = context;
    const run = await running(context);
    const receipt = await run.steer!(steer);
    expect(client.requests.at(-1)).toEqual({
      method: LARK_STEER,
      params: { sessionId: 's1', contentBlocks: [{ type: 'text', text: 'full text' }] },
    });
    let settled = false;
    void receipt!.settled.then(() => { settled = true; });
    client.event('s1', 'user/message', { id: 'someone-else' });
    client.event('s1', 'tool/call', { callId: 't1', name: 'bash', arguments: '{}' });
    const events = run.events[Symbol.asyncIterator]();
    await events.next();
    expect((await events.next()).value).toMatchObject({ type: 'tool_use' });
    expect(settled).toBe(false);

    client.event('s1', 'user/message', { id: 'steer-1' });
    expect(await receipt!.settled).toBe('inserted');
    expect((await events.next()).value).toEqual({ type: 'steered', text: 'short' });
    client.endTurn('s1');
    expect((await events.next()).value).toMatchObject({ type: 'done', terminationReason: 'normal' });
  });

  it('settles as inserted when delivery overtakes the steer response', async () => {
    const context = setup();
    const { client } = context;
    const run = await running(context);
    client.onSteer = async () => {
      client.event('s1', 'user/message', { id: 'early' });
      client.event('s1', 'tool/call', { callId: 't1', name: 'bash', arguments: '{}' });
      const events = run.events[Symbol.asyncIterator]();
      while ((await events.next()).value?.type !== 'tool_use');
      return { accepted: true, messageId: 'early' };
    };
    expect(await (await run.steer!(steer))!.settled).toBe('inserted');
    client.endTurn('s1');
    expect(await collect(run)).toContainEqual({ type: 'steered', text: 'short' });
  });

  it('settles as dropped when the run ends first', async () => {
    const context = setup();
    const run = await running(context);
    const receipt = await run.steer!(steer);
    context.client.endTurn('s1');
    expect(await receipt!.settled).toBe('dropped');
    expect(context.client.requests.at(-1)).toEqual({
      method: LARK_WITHDRAW, params: { sessionId: 's1', messageId: 'steer-1' },
    });
    expect((await collect(run)).some((event) => event.type === 'steered')).toBe(false);
  });

  it('returns no receipt when the runtime refuses or cannot steer', async () => {
    const context = setup();
    const run = await running(context);
    context.client.onSteer = () => Promise.resolve({ accepted: false });
    expect(await run.steer!(steer)).toBeUndefined();
    context.client.onSteer = () => Promise.reject(new Error('unknown method'));
    expect(await run.steer!(steer)).toBeUndefined();
    context.client.endTurn('s1');
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  });

  it('does not contact the runtime for a finished run', async () => {
    const context = setup();
    const run = await running(context);
    context.client.endTurn('s1');
    await collect(run);
    expect(await run.steer!(steer)).toBeUndefined();
    expect(context.client.calls).not.toContain(LARK_STEER);
  });

  it('waits until the prompt has been delivered', async () => {
    const { client, runtime } = setup();
    const run = runtime.run(options());
    await run.steer!(steer);
    expect(client.calls.slice(-2)).toEqual(['prompt:s1', LARK_STEER]);
    client.status('s1', 'running');
    await run.stop();
  });
});

describe('SdkRuntime stop', () => {
  it('cancels one turn and keeps the process and its other sessions', async () => {
    const context = setup();
    const { client, runtime } = context;
    const stopped = await running(context, { sessionId: 's1' });
    const sibling = await running(context, { sessionId: 's2' });
    await stopped.stop();
    expect((await collect(stopped)).at(-1)).toEqual({
      type: 'done',
      sessionId: 's1',
      terminationReason: 'interrupted',
    });
    expect(client.requests.at(-1)).toEqual({ method: LARK_INTERRUPT, params: { sessionId: 's1' } });
    expect(client.closeCount).toBe(0);
    expect(runtime.dead).toBe(false);
    expect(runtime.isActive('s2')).toBe(true);

    const next = await running(context, { sessionId: 's1' });
    client.endTurn('s1');
    expect((await collect(next)).at(-1)).toMatchObject({ terminationReason: 'normal' });
    expect(client.resumed).toEqual(['s1', 's2']);
    client.endTurn('s2');
    expect((await collect(sibling)).at(-1)).toMatchObject({ terminationReason: 'normal' });
  });

  it('settles at once when no turn is running any more', async () => {
    const context = setup();
    const run = await running(context);
    context.client.onInterrupt = () => Promise.resolve({ interrupted: false });
    await run.stop();
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect(context.client.closeCount).toBe(0);
  });

  it('closes a process that cannot cancel the turn', async () => {
    const context = setup();
    const run = await running(context);
    context.client.onInterrupt = () => Promise.reject(new Error('unknown method'));
    await run.stop();
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect(context.client.closeCount).toBe(1);
    expect(context.runtime.dead).toBe(true);
  });

  it('closes a process that accepts the cancellation but never stops', async () => {
    const context = setup();
    const run = await running(context);
    vi.useFakeTimers();
    context.client.onInterrupt = () => Promise.resolve({ interrupted: true });
    const stopping = run.stop();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(context.client.closeCount).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(context.client.closeCount).toBe(1);
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
  });

  it('stops a run whose process is still booting', async () => {
    const { client, runtime } = setup();
    client.onInitialize = () => new Promise(() => undefined);
    const run = runtime.run(options());
    await vi.waitFor(() => expect(client.initializations).toHaveLength(1));
    await run.stop();
    expect((await collect(run)).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect(client.prompts).toEqual([]);
    expect(client.closeCount).toBe(1);
  });

  it('does nothing for a run that already finished', async () => {
    const context = setup();
    const run = await running(context);
    context.client.endTurn('s1');
    await collect(run);
    await run.stop();
    expect(context.client.calls).not.toContain(LARK_INTERRUPT);
    expect(context.client.closeCount).toBe(0);
  });
});

describe('SdkRuntime follow-ups and subagents', () => {
  it('surfaces a turn that dsh starts by itself as its own run', async () => {
    const context = setup();
    const { client, runtime, followUps } = context;
    const run = await running(context);
    // The background result can arrive right behind the finished turn.
    client.endTurn('s1');
    client.answer('s1', 'background job done');
    const events = await collect(run);
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(events.some((event) => event.type === 'text')).toBe(false);

    await vi.waitFor(() => expect(followUps).toHaveLength(1));
    expect(followUps[0]?.sessionId).toBe('s1');
    expect(followUps[0]?.run.runId).not.toBe(run.runId);
    expect(await collect(followUps[0]!.run)).toEqual([
      { type: 'system', sessionId: 's1', cwd: '/work', model: 'm' },
      { type: 'text', delta: 'background job done' },
      { type: 'text_end' },
      { type: 'done', sessionId: 's1', terminationReason: 'normal' },
    ]);
    expect(runtime.busy).toBe(false);
  });

  it('answers approvals of a follow-up with the callbacks of the last run', async () => {
    const context = setup();
    const onApprovalRequest = vi.fn().mockResolvedValue('allowed-once');
    const run = await running(context, { onApprovalRequest });
    context.client.endTurn('s1');
    await collect(run);
    context.client.status('s1', 'running');
    await vi.waitFor(() => expect(context.followUps).toHaveLength(1));
    expect(await context.client.ask('approval/request', { sessionId: 's1', toolName: 'bash' }))
      .toEqual({ outcome: 'allowed-once' });
    await context.followUps[0]!.run.stop();
  });

  it('ignores turns of sessions it never opened', async () => {
    const context = setup();
    const run = await running(context);
    context.client.answer('foreign', 'x');
    context.client.endTurn('s1');
    await collect(run);
    expect(context.followUps).toEqual([]);
  });

  it('attributes nested subagent work to the root conversation', async () => {
    const context = setup();
    const { client, runtime } = context;
    const onApprovalRequest = vi.fn().mockResolvedValue('rejected');
    const run = await running(context, { onApprovalRequest });
    client.emit('subagent.started', { parentSessionId: 's1', childSessionId: 'c1' });
    client.emit('subagent.started', { parentSessionId: 'c1', childSessionId: 'c2' });
    client.chunk('c2', { type: 'text-delta', text: 'internal' });
    client.event('c2', 'assistant/message', { message: { content: [{ type: 'text', text: 'internal' }] } });
    client.status('c2', 'idle');
    await vi.waitFor(() => expect(runtime.rootOf('c2')).toBe('s1'));
    expect(runtime.owns('c2')).toBe(true);
    expect(await client.ask('approval/request', { sessionId: 'c2', toolName: 'bash' }))
      .toEqual({ outcome: 'rejected' });
    expect(onApprovalRequest).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1' }));
    client.endTurn('s1');

    const events: AgentEvent[] = await collect(run);
    expect(events.map((event) => event.type)).toEqual(['system', 'activity', 'activity', 'done']);
    expect(context.followUps).toEqual([]);
  });
});

describe('SdkRuntime approvals and questions', () => {
  it('forwards an approval request with its call identity', async () => {
    const context = setup();
    const onApprovalRequest = vi.fn().mockResolvedValue('allowed-once');
    const run = await running(context, { onApprovalRequest });
    expect(await context.client.ask('approval/request', {
      sessionId: 's1', toolName: 'bash', callId: 'call-1', reason: 'writes outside the workspace',
    })).toEqual({ outcome: 'allowed-once' });
    expect(onApprovalRequest).toHaveBeenCalledWith({
      id: 'call-1',
      callId: 'call-1',
      sessionId: 's1',
      toolName: 'bash',
      reason: 'writes outside the workspace',
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    });
    await run.stop();
  });

  it('cancels approvals nobody can answer', async () => {
    const context = setup();
    const unavailable = await running(context, {
      sessionId: 's1',
      onApprovalRequest: () => Promise.resolve('unavailable'),
    });
    const silent = await running(context, { sessionId: 's2' });
    for (const sessionId of ['s1', 's2']) {
      expect(await context.client.ask('approval/request', { sessionId, toolName: 'bash' }))
        .toEqual({ outcome: 'cancelled' });
    }
    await expect(context.client.ask('other/request', { sessionId: 's1' })).rejects.toThrow(/other\/request/);
    await Promise.all([unavailable.stop(), silent.stop()]);
  });

  it('forwards questions and returns the answers', async () => {
    const context = setup();
    const answers = [{ id: 'q1', selected: ['A'] }];
    const onUserQuestion = vi.fn().mockResolvedValue(answers);
    const run = await running(context, { onUserQuestion });
    const { signal } = new AbortController();
    expect(await context.runtime.answerQuestion({
      requestId: 'req',
      sessionId: 's1',
      questions: [
        { id: 'q1', question: 'Which?', multiSelect: true, options: [{ label: 'A', description: 'first' }, { label: 'B' }] },
        { id: 'q2', header: 'Free text' },
      ],
    }, signal)).toEqual({ answers });
    expect(onUserQuestion).toHaveBeenCalledWith({
      requestId: 'req',
      sessionId: 's1',
      signal,
      questions: [
        { id: 'q1', question: 'Which?', multiSelect: true, options: [{ label: 'A', description: 'first' }, { label: 'B' }] },
        { id: 'q2', question: 'Free text', multiSelect: false, options: [] },
      ],
    });
    onUserQuestion.mockResolvedValue(undefined);
    expect(await context.runtime.answerQuestion({ requestId: 'r2', sessionId: 's1', questions: [] }, signal))
      .toEqual({ cancelled: true });
    await run.stop();
  });
});

describe('initializeRuntime', () => {
  const params = { cwd: '/work', provider: 'p', model: 'm' };

  it('outlasts a provider that registers late, on the same process', async () => {
    vi.useFakeTimers();
    const client = new FakeHarnessClient();
    let failures = 2;
    client.onInitialize = () => failures-- > 0
      ? Promise.reject(new Error('no adapter registered for provider "p"'))
      : Promise.resolve();
    const ready = initializeRuntime(client.asClient(), params);
    await vi.runAllTimersAsync();
    await expect(ready).resolves.toMatchObject({ serverInfo: { name: 'fake-dsh' } });
    expect(client.initializations).toHaveLength(3);
    expect(client.closeCount).toBe(0);
  });

  it('gives up on a provider that never registers', async () => {
    vi.useFakeTimers();
    const client = new FakeHarnessClient();
    client.onInitialize = () => Promise.reject(new Error('no adapter registered for provider "p"'));
    const failed = expect(initializeRuntime(client.asClient(), params)).rejects.toThrow(/no adapter registered/);
    await vi.runAllTimersAsync();
    await failed;
    expect(client.initializations).toHaveLength(6);
  });

  it('does not retry other handshake errors', async () => {
    const client = new FakeHarnessClient();
    client.onInitialize = () => Promise.reject(new Error('bad route'));
    await expect(initializeRuntime(client.asClient(), params)).rejects.toThrow('bad route');
    expect(client.initializations).toHaveLength(1);
  });
});
