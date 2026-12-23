import { PassThrough } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  LARK_ASSISTANT_STREAM,
  LARK_INTERRUPT,
  LARK_MODEL,
  LARK_PAUSE_GOAL,
  LARK_PERMISSION,
  LARK_STEER,
  LARK_WITHDRAW,
} from '../../../src/adapters/dsh/sdk-extension.js';
import { apply, LarkSdkJsonRpcServer } from '../../../src/adapters/dsh/sdk-server.js';

type Listener = (payload: unknown) => unknown;

function fakeAgent(id: string, options: { status?: string; preset?: string; parent?: string } = {}) {
  return {
    status: options.status ?? 'running',
    session: {
      id,
      preset: options.preset ?? 'workspace-write',
      header: options.parent === undefined ? {} : { delegationDepth: 1, parentSession: options.parent },
    },
    steer: vi.fn(),
    cancel: vi.fn(),
    model: { select: vi.fn() },
    inbox: { nextStep: [] as unknown[], nextTurn: [] as unknown[], remove: vi.fn() },
  };
}

type FakeAgent = ReturnType<typeof fakeAgent>;

function setup(agents: FakeAgent[] = [], services: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const permissionPresets = {
    defaultPreset: 'workspace-write',
    current: (session: FakeAgent['session']) => session.preset,
    set: vi.fn((session: FakeAgent['session'], preset: string) => { session.preset = preset; }),
  };
  const available: Record<string, unknown> = { permissionPresets, ...services };
  const ctx = {
    on: (event: string, listener: Listener) => {
      const registered = listeners.get(event) ?? new Set();
      listeners.set(event, registered.add(listener));
      return () => registered.delete(listener);
    },
    inject: () => ({ dispose: () => Promise.resolve() }),
    get: (name: string) => available[name],
    agents: { list: () => agents },
  };
  const notify = vi.fn();
  const server = new LarkSdkJsonRpcServer(
    ctx as unknown as Context,
    { notify } as unknown as JsonRpcLineTransport,
    {},
  );
  return {
    ctx,
    server,
    notify,
    permissionPresets,
    emit: (event: string, payload: unknown) => {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    },
  };
}

describe('LarkSdkJsonRpcServer steering', () => {
  const contentBlocks = [{ type: 'text', text: 'also do this' }];

  it('hands a user message to the running agent and returns its identity', async () => {
    const agent = fakeAgent('s1');
    const { server } = setup([fakeAgent('other'), agent]);
    const result = await server.handleRequest(LARK_STEER, { sessionId: 's1', contentBlocks });
    expect(agent.steer).toHaveBeenCalledOnce();
    const message = agent.steer.mock.calls[0]![0];
    expect(message).toMatchObject({ role: 'user', content: contentBlocks, source: { kind: 'user' } });
    expect(result).toEqual({ accepted: true, messageId: String(message.id) });
  });

  it('refuses idle and unknown sessions', async () => {
    const agent = fakeAgent('s1', { status: 'idle' });
    const { server } = setup([agent]);
    for (const sessionId of ['s1', 'missing']) {
      expect(await server.handleRequest(LARK_STEER, { sessionId, contentBlocks })).toEqual({ accepted: false });
    }
    expect(agent.steer).not.toHaveBeenCalled();
    await expect(server.handleRequest(LARK_STEER, { contentBlocks })).rejects.toThrow(/sessionId/);
  });

  it('admits image bytes through the runtime attachment store', async () => {
    const saved = [{ attachmentId: 'image-1' }, { attachmentId: 'image-2' }];
    const saveImages = vi.fn().mockResolvedValue(saved);
    const agent = fakeAgent('s1');
    const { server } = setup([agent], { attachments: { saveImages } });
    const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
    const image = { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' };
    await server.handleRequest(LARK_STEER, {
      sessionId: 's1',
      contentBlocks: [{ ...image, name: 'incoming.png' }, ...contentBlocks, { ...image }],
    });
    expect(saveImages).toHaveBeenCalledOnce();
    expect(saveImages.mock.calls[0]![0]).toEqual([
      { mediaType: 'image/png', data: new Uint8Array(bytes), name: 'incoming.png' },
      { mediaType: 'image/png', data: new Uint8Array(bytes) },
    ]);
    expect(agent.steer.mock.calls[0]![0].content).toEqual([
      { type: 'image', attachment: saved[0] },
      ...contentBlocks,
      { type: 'image', attachment: saved[1] },
    ]);
  });

  it('refuses the message when the turn ends while images are admitted', async () => {
    const agent = fakeAgent('s1');
    const saveImages = vi.fn(() => {
      agent.status = 'idle';
      return Promise.resolve([{ attachmentId: 'image-1' }]);
    });
    const { server } = setup([agent], { attachments: { saveImages } });
    expect(await server.handleRequest(LARK_STEER, {
      sessionId: 's1',
      contentBlocks: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
    })).toEqual({ accepted: false });
    expect(agent.steer).not.toHaveBeenCalled();
  });
});

describe('LarkSdkJsonRpcServer interrupt', () => {
  it('cancels only the named running turn', async () => {
    const agent = fakeAgent('s1');
    const other = fakeAgent('s2');
    const idle = fakeAgent('s3', { status: 'idle' });
    const { server } = setup([agent, other, idle]);
    expect(await server.handleRequest(LARK_INTERRUPT, { sessionId: 's1' })).toEqual({ interrupted: true });
    expect(agent.cancel).toHaveBeenCalledWith({ kind: 'user' });
    expect(await server.handleRequest(LARK_INTERRUPT, { sessionId: 's3' })).toEqual({ interrupted: false });
    expect(await server.handleRequest(LARK_INTERRUPT, { sessionId: 'missing' })).toEqual({ interrupted: false });
    expect(other.cancel).not.toHaveBeenCalled();
    expect(idle.cancel).not.toHaveBeenCalled();
  });
});

describe('LarkSdkJsonRpcServer model', () => {
  it('selects a served model for one session', async () => {
    const agent = fakeAgent('s1');
    const { server } = setup([agent], { llm: { listProviders: () => [{ id: 'p' }] } });
    expect(await server.handleRequest(LARK_MODEL, { sessionId: 's1', provider: 'p', model: 'm' })).toEqual({ selected: true });
    expect(agent.model.select).toHaveBeenCalledWith({ provider: 'p', model: 'm' });
    expect(await server.handleRequest(LARK_MODEL, { sessionId: 's1', provider: 'new', model: 'm' })).toEqual({ selected: false });
    expect(await server.handleRequest(LARK_MODEL, { sessionId: 's2', provider: 'p', model: 'm' })).toEqual({ selected: false });
    expect(agent.model.select).toHaveBeenCalledOnce();
  });
});

describe('LarkSdkJsonRpcServer goals', () => {
  it('pauses only a goal in progress', async () => {
    const goal = { id: 'g', revision: 2, phase: 'active' };
    const goals = { get: () => goal, pause: vi.fn(() => { goal.phase = 'paused'; }) };
    const agent = fakeAgent('s1', { status: 'idle' });
    const { server } = setup([agent], { goals });
    expect(await server.handleRequest(LARK_PAUSE_GOAL, { sessionId: 's1' })).toEqual({ paused: true });
    expect(goals.pause).toHaveBeenCalledWith(agent, { id: 'g', revision: 2 });
    expect(await server.handleRequest(LARK_PAUSE_GOAL, { sessionId: 's1' })).toEqual({ paused: false });
    expect(await server.handleRequest(LARK_PAUSE_GOAL, { sessionId: 's2' })).toEqual({ paused: false });
  });
});

describe('LarkSdkJsonRpcServer permissions', () => {
  it('switches an open session to full access and back', async () => {
    const agent = fakeAgent('s1');
    const { server, permissionPresets } = setup([agent]);
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: true });
    expect(agent.session.preset).toBe('danger-full-access');
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: true });
    expect(permissionPresets.set).toHaveBeenCalledOnce();
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: false });
    expect(agent.session.preset).toBe('workspace-write');
  });

  it('applies the mode when a session requested earlier is created', async () => {
    const { server, emit } = setup();
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: true });
    const agent = fakeAgent('s1');
    const other = fakeAgent('s2');
    emit('agent/created', { agent });
    emit('agent/created', { agent: other });
    expect(agent.session.preset).toBe('danger-full-access');
    expect(other.session.preset).toBe('workspace-write');
  });

  it('takes full access away from a reopened session unless it is requested again', () => {
    const { emit } = setup();
    const agent = fakeAgent('s1', { preset: 'danger-full-access' });
    emit('agent/created', { agent });
    expect(agent.session.preset).toBe('workspace-write');
  });

  it('keeps a stricter preset', async () => {
    const strict = fakeAgent('s1', { preset: 'read-only' });
    const { server, emit, permissionPresets } = setup([strict]);
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: false });
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's2', bypass: true });
    emit('agent/created', { agent: fakeAgent('c2', { preset: 'read-only', parent: 's2' }) });
    expect(permissionPresets.set).not.toHaveBeenCalled();
  });

  it('switches the live subagents of a conversation with it, and no others', async () => {
    const agents = [
      fakeAgent('s1'), fakeAgent('c1', { parent: 's1' }), fakeAgent('c2', { parent: 'c1' }),
      fakeAgent('s2'), fakeAgent('d1', { parent: 's2' }),
    ];
    const { server, emit } = setup(agents);
    for (const agent of agents) emit('agent/created', { agent });
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: true });
    const full = 'danger-full-access';
    expect(agents.map(({ session }) => session.preset === full)).toEqual([true, true, true, false, false]);
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: false });
    expect(agents.some(({ session }) => session.preset === full)).toBe(false);
  });
});

describe('LarkSdkJsonRpcServer finished subagents', () => {
  it('takes full access away when a finished subagent is called again', async () => {
    const agents = [fakeAgent('s1')];
    const { server, emit } = setup(agents);
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: true });
    const child = fakeAgent('c1', { parent: 's1' });
    const grandchild = fakeAgent('g1', { parent: 'c1' });
    emit('agent/created', { agent: child });
    emit('agent/created', { agent: grandchild });
    expect([child, grandchild].map(({ session }) => session.preset)).toEqual(['danger-full-access', 'danger-full-access']);
    await server.handleRequest(LARK_PERMISSION, { sessionId: 's1', bypass: false });
    emit('agent/created', { agent: child, source: 'resume' });
    emit('agent/created', { agent: grandchild, source: 'resume' });
    expect([child, grandchild].map(({ session }) => session.preset)).toEqual(['workspace-write', 'workspace-write']);
  });
});

describe('LarkSdkJsonRpcServer unread messages', () => {
  it('takes one message back', async () => {
    const agent = fakeAgent('s1');
    await setup([agent]).server.handleRequest(LARK_WITHDRAW, { sessionId: 's1', messageId: 'm1' });
    expect(agent.inbox.remove).toHaveBeenCalledWith('m1');
  });

  it('drops user messages, but not notices, that a previous process left behind', () => {
    const agent = fakeAgent('s1');
    agent.inbox.nextStep = [{ id: 'mine', source: { kind: 'user' } }, { id: 'notice', source: { kind: 'plugin' } }];
    const { emit } = setup();
    emit('agent/created', { agent, source: 'resume' });
    expect(agent.inbox.remove.mock.calls).toEqual([['mine']]);
  });
});

describe('LarkSdkJsonRpcServer wire', () => {
  it('publishes assistant-stream frames until shutdown', async () => {
    const { server, emit, notify } = setup();
    const frame = { type: 'chunk', chunk: { type: 'text-delta', text: 'hi' } };
    emit('agent/assistant-stream', { agent: fakeAgent('s1'), frame });
    expect(notify).toHaveBeenCalledWith(LARK_ASSISTANT_STREAM, { sessionId: 's1', frame });
    notify.mockClear();
    await server.shutdown();
    emit('agent/assistant-stream', { agent: fakeAgent('s1'), frame });
    expect(notify).not.toHaveBeenCalled();
  });

  it('leaves every other method to the official server', async () => {
    const { server } = setup();
    await expect(server.handleRequest('session/wait', {})).rejects.toThrow(/session\/wait/);
    await expect(server.handleRequest('lark/unknown', {})).rejects.toThrow(/unknown .*method: lark\/unknown/);
  });

  it('answers shutdown before it disposes the runtime and exits', async () => {
    const { ctx } = setup();
    const order: string[] = [];
    const input = new PassThrough();
    const output = new PassThrough();
    output.on('data', (data: Buffer) => order.push(`response ${JSON.parse(data.toString()).id}`));
    const exited = new Promise<number>((resolve) => {
      apply({
        ...ctx,
        [Context.root]: { fiber: { dispose: () => { order.push('dispose'); return Promise.resolve(); } } },
        provide: () => undefined,
        effect: (start: () => unknown) => start(),
      } as unknown as Context, {
        input,
        output,
        exit: (code: number) => { order.push('exit'); resolve(code); },
      } as unknown as Parameters<typeof apply>[1]);
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'shutdown', params: {} })}\n`);
    expect(await exited).toBe(0);
    expect(order).toEqual(['response 7', 'dispose', 'exit']);
  });
});
