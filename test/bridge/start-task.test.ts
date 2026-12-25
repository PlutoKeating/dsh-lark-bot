import { describe, expect, it, vi } from 'vitest';
import type { PermissionPolicy } from '../../src/bot/permission-policy-store.js';
import type { ScopeIsolationMode } from '../../src/bot/isolation-store.js';
import { startTask, type TaskStarterDeps } from '../../src/bridge/start-task.js';
import type { CommandContext } from '../../src/commands/index.js';
import { buildStartTaskHandler } from '../../src/notify/start-task-handler.js';
import { WorkspaceStore } from '../../src/workspace/store.js';

const project = { chatId: 'oc_shop', name: 'shop', cwd: '/tmp', members: ['ou_me'], lastOpened: 1 };

function setup(mode: ScopeIsolationMode, policies: Record<string, PermissionPolicy>) {
  const send = vi.fn(async () => ({ messageId: 'om_root' }));
  const recallMessage = vi.fn(async (_messageId: string) => {});
  const reply = vi.fn(async (_request: { data: { content: string; reply_in_thread: boolean } }) =>
    ({ data: { message_id: 'om_first', thread_id: 'omt_1' } }));
  const deps = {
    channel: { send, recallMessage, rawClient: { im: { v1: { message: { reply } } } } },
    isolation: { get: () => mode },
    scopeDirectory: { register: vi.fn() },
    permissions: { get: (scope: string) => policies[scope] ?? 'ask', set: vi.fn(async () => {}) },
    jobs: { enqueue: vi.fn(async () => true) },
    push: vi.fn(),
  };
  const run = (from: string) => startTask(deps as unknown as TaskStarterDeps, project, {
    title: '查登录 <at id=all></at>', request: '查 <at user_id="all"></at> 登录报错', person: 'ou_me', from,
  });
  return { deps, run, send, reply, recallMessage };
}

describe('startTask', () => {
  it('works in a thread of its own', async () => {
    const { deps, reply, run, send } = setup('topic', {});
    await run('oc_shop');
    expect(JSON.stringify(send.mock.calls)).not.toContain('<at');
    const { data } = reply.mock.calls[0]![0];
    expect(data.reply_in_thread).toBe(true);
    expect(JSON.parse(data.content).text).toBe('<at user_id="ou_me"></at> 查 ＜at user_id="all">＜/at> 登录报错');
    expect(deps.permissions.set).not.toHaveBeenCalled();
    expect(deps.scopeDirectory.register).toHaveBeenCalledWith('oc_shop:omt_1', 'oc_shop', 'omt_1', 'group', 'om_first');
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ scope: 'oc_shop:omt_1', workspaceCwd: '/tmp', handedOver: true }));
    expect(deps.push).toHaveBeenCalledWith('oc_shop:omt_1', expect.objectContaining({
      messageId: 'om_first', threadId: 'omt_1', senderId: 'ou_me', content: '查 <at user_id="all"></at> 登录报错',
    }));
  });

  it.each<[string, Record<string, PermissionPolicy>, PermissionPolicy | undefined]>([
    ['oc_shop:omt_0', { 'oc_shop:omt_0': 'bypass' }, 'bypass'],
    ['oc_private', { oc_private: 'bypass' }, undefined],
    ['oc_private', { oc_private: 'bypass', oc_shop: 'allow' }, 'allow'],
    ['oc_private', { oc_private: 'deny', oc_shop: 'allow' }, 'deny'],
  ])('gives the thread no more than the group and %s with %j have', async (from, policies, expected) => {
    const { deps, run } = setup('topic', policies);
    await run(from);
    expect(deps.permissions.set.mock.calls).toEqual(expected ? [['oc_shop:omt_1', expected]] : []);
  });

  it('does not lend out the looser rights of a group that shares one session', async () => {
    const loose = setup('group', { oc_shop: 'bypass' });
    await expect(loose.run('oc_private')).rejects.toThrow(/looser/u);
    expect(loose.send).not.toHaveBeenCalled();
    const same = setup('group', {});
    await same.run('oc_private');
    expect(same.deps.push).toHaveBeenCalledWith('oc_shop', expect.anything());
  });

  it('leaves nothing behind when the task cannot be accepted', async () => {
    const { deps, recallMessage, run } = setup('topic', {});
    deps.jobs.enqueue.mockRejectedValue(new Error('disk full'));
    await expect(run('oc_shop')).rejects.toThrow('disk full');
    expect(recallMessage.mock.calls).toEqual([['om_first'], ['om_root']]);
    expect(deps.push).not.toHaveBeenCalled();
  });
});

describe('lark_start_task', () => {
  function handle() {
    const workspaces = new WorkspaceStore(':memory:');
    workspaces.bindProject(project);
    const start = vi.fn(async () => {});
    const world = { person: 'ou_me', allowedChats: [] as string[], handedOver: false };
    const handler = buildStartTaskHandler({
      sessions: { scopeForSession: (sessionId) => sessionId },
      actorForSession: () => world.person,
      commandContext: (scope, senderId) => ({
        scope, senderId, workspaces, startTask: start,
        accessManager: { snapshot: () => ({ allowedChats: world.allowedChats }), isAdmin: () => false },
        activeRuns: { list: () => [{ sessionId: () => scope, handedOver: world.handedOver }] },
        projects: { open: async () => ({ project, created: false }), linkTo: () => 'https://link.test', checkMembers: async () => {} },
      }) as unknown as CommandContext,
    });
    const call = (sessionId: string, name?: string) =>
      handler({ token: 't', sessionId, task: { title: 'T', request: 'R', ...(name ? { project: name } : {}) } });
    return { call, start, world };
  }

  it('uses the project of the group, and needs one named elsewhere', async () => {
    const { call, start } = handle();
    expect(await call('oc_private')).toMatchObject({ ok: false, error: expect.stringContaining('shop=/tmp') });
    expect(await call('oc_private', '/definitely/missing')).toMatchObject({ ok: false });
    expect(start).not.toHaveBeenCalled();
    expect(await call('oc_shop:omt_9')).toMatchObject({ ok: true, result: expect.stringContaining('https://link.test') });
    expect(await call('oc_private', 'shop')).toMatchObject({ ok: true });
    expect(start.mock.calls).toEqual(['oc_shop:omt_9', 'oc_private'].map((from) => [project, { title: 'T', request: 'R', person: 'ou_me', from }]));
  });

  it.each([
    ['someone outside the group', { person: 'ou_other' }, /not known to be in the group/u],
    ['a group the bot is kept out of', { allowedChats: ['oc_else'] }, /does not work in the group/u],
    ['a task that was handed over itself', { handedOver: true }, /itself started/u],
  ])('refuses %s', async (_what, change, error) => {
    const { call, start, world } = handle();
    Object.assign(world, change);
    expect(await call('oc_private', 'shop')).toMatchObject({ ok: false, error: expect.stringMatching(error) });
    expect(start).not.toHaveBeenCalled();
  });
});
