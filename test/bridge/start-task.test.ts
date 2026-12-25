import { describe, expect, it, vi } from 'vitest';
import type { PermissionPolicy } from '../../src/bot/permission-policy-store.js';
import type { ScopeIsolationMode } from '../../src/bot/isolation-store.js';
import { startTask, type TaskStarterDeps } from '../../src/bridge/start-task.js';
import type { CommandContext } from '../../src/commands/index.js';
import { buildStartTaskHandler } from '../../src/notify/start-task-handler.js';
import { WorkspaceStore } from '../../src/workspace/store.js';

const project = { chatId: 'oc_shop', name: 'shop', cwd: '/tmp', members: ['ou_me'], lastOpened: 1 };

function setup(mode: ScopeIsolationMode, target: PermissionPolicy) {
  const send = vi.fn(async () => ({ messageId: 'om_root' }));
  const reply = vi.fn(async (_request: { data: { content: string; reply_in_thread: boolean } }) =>
    ({ data: { message_id: 'om_first', thread_id: 'omt_1' } }));
  const deps = {
    channel: { send, rawClient: { im: { v1: { message: { reply } } } } },
    isolation: { get: () => mode },
    scopeDirectory: { register: vi.fn() },
    permissions: { get: () => target, set: vi.fn(async () => {}) },
    jobs: { enqueue: vi.fn(async () => true) },
    push: vi.fn(),
  };
  const run = (policy: PermissionPolicy) => startTask(deps as unknown as TaskStarterDeps, project, {
    title: '查登录 <at id=all></at>', request: '查 <at user_id="all"></at> 登录报错', person: 'ou_me', policy,
  });
  return { deps, run, send, reply };
}

describe('startTask', () => {
  it('works in a thread of its own, with the rights of the conversation that started it', async () => {
    const { deps, reply, run, send } = setup('topic', 'bypass');
    await run('ask');
    expect(JSON.stringify(send.mock.calls)).not.toContain('<at');
    const { data } = reply.mock.calls[0]![0];
    expect(data.reply_in_thread).toBe(true);
    expect(JSON.parse(data.content).text).toBe('<at user_id="ou_me"></at> 查 ＜at user_id="all">＜/at> 登录报错');
    expect(deps.permissions.set).toHaveBeenCalledWith('oc_shop:omt_1', 'ask');
    expect(deps.scopeDirectory.register).toHaveBeenCalledWith('oc_shop:omt_1', 'oc_shop', 'omt_1', 'group', 'om_first');
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ scope: 'oc_shop:omt_1', workspaceCwd: '/tmp' }));
    expect(deps.push).toHaveBeenCalledWith('oc_shop:omt_1', expect.objectContaining({
      messageId: 'om_first', threadId: 'omt_1', senderId: 'ou_me', content: '查 <at user_id="all"></at> 登录报错',
    }));
  });

  it('does not lend out the looser rights of a group that shares one session', async () => {
    const loose = setup('group', 'bypass');
    await expect(loose.run('ask')).rejects.toThrow(/looser/u);
    expect(loose.send).not.toHaveBeenCalled();
    const same = setup('group', 'ask');
    await same.run('ask');
    expect(same.deps.push).toHaveBeenCalledWith('oc_shop', expect.anything());
    expect(same.deps.permissions.set).not.toHaveBeenCalled();
  });
});

describe('lark_start_task', () => {
  it('uses the project of the group, and needs one named elsewhere', async () => {
    const workspaces = new WorkspaceStore(':memory:');
    workspaces.bindProject(project);
    const start = vi.fn(async () => {});
    const handler = buildStartTaskHandler({
      sessions: { scopeForSession: (sessionId) => sessionId },
      actorForSession: () => 'ou_me',
      commandContext: (scope, senderId) => ({
        scope, senderId, workspaces, startTask: start, accessManager: { snapshot: () => ({ allowedChats: [] }) },
        projects: { open: async () => ({ project, created: false }), linkTo: () => 'https://link.test' },
        permissions: { get: () => 'allow' },
      }) as unknown as CommandContext,
    });
    const call = (sessionId: string, name?: string) =>
      handler({ token: 't', sessionId, task: { title: 'T', request: 'R', ...(name ? { project: name } : {}) } });
    expect(await call('oc_private')).toMatchObject({ ok: false, error: expect.stringContaining('shop=/tmp') });
    expect(await call('oc_private', '/definitely/missing')).toMatchObject({ ok: false });
    expect(start).not.toHaveBeenCalled();
    expect(await call('oc_shop:omt_9')).toMatchObject({ ok: true, result: expect.stringContaining('https://link.test') });
    expect(await call('oc_private', 'shop')).toMatchObject({ ok: true });
    expect(start.mock.calls).toEqual(Array(2).fill([project, { title: 'T', request: 'R', person: 'ou_me', policy: 'allow' }]));
  });
});
