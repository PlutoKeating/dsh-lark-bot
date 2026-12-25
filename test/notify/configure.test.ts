import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { ExecutionModeStore } from '../../src/bot/execution-mode-store.js';
import { ModelStore } from '../../src/bot/model-store.js';
import { PermissionControl } from '../../src/bot/permission-control.js';
import { PermissionPolicyStore, type PermissionPolicy } from '../../src/bot/permission-policy-store.js';
import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { RunPolicyStore } from '../../src/bot/run-policy.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { CommandContext } from '../../src/commands/index.js';
import { buildConfigureHandler, type ConfigurePayload } from '../../src/notify/configure-handler.js';
import { apply } from '../../src/notify/configure-tool.js';
import type { RawToolDefinition } from '../../src/notify/raw-tool.js';
import { NotifyServer } from '../../src/notify/server.js';
import { SessionStore } from '../../src/session/store.js';
import { WorkspaceStore } from '../../src/workspace/store.js';
import { channelStubs } from '../fixtures/channel.js';

const SCOPE = 'chat-a';
const SESSION = 'session-1';

async function setup(policy: PermissionPolicy) {
  const sessions = new SessionStore(':memory:');
  sessions.set(SCOPE, SESSION, '/tmp/project');
  const scopeDirectory = new ScopeDirectory(':memory:');
  scopeDirectory.register(SCOPE, SCOPE, undefined, 'p2p', 'msg-1');
  const activeRuns = new ActiveRuns();
  activeRuns.set(SCOPE, { runId: 'run', workspaceCwd: '/tmp/project', sessionId: () => SESSION, stop: vi.fn() });
  const approvals = new ApprovalRegistry();
  const store = new PermissionPolicyStore(':memory:');
  await store.set(SCOPE, policy);
  const permissions = new PermissionControl({
    store, activeRuns, approvals, plans: new PlanApprovalRegistry(), adapter: {},
  });
  const channel = channelStubs();
  const models = new ModelStore();
  const executionModes = new ExecutionModeStore(':memory:');
  const applyModel = vi.fn(async (): Promise<string | undefined> => undefined);
  const senders: Array<string | undefined> = [];
  const workspaces = new WorkspaceStore(':memory:');
  const handler = buildConfigureHandler({
    sessions, tasks: new RunningTasks(activeRuns, sessions), scopeDirectory, approvals, permissionPolicies: store, activeRuns, channel, applyModel,
    actorForSession: () => 'starter',
    commandContext: (scope, senderId) => {
      senders.push(senderId);
      return {
        scope, senderId, chatId: SCOPE, messageId: 'msg-1', threadId: undefined, chatMode: 'p2p',
        sessions, workspaces, activeRuns, scopeDirectory, approvals, permissions, models, executionModes, channel,
        runPolicies: new RunPolicyStore(),
        concurrencyStore: new ConcurrencyStore(),
        roleStore: new RoleStore(':memory:'),
        defaultScopeConcurrency: 1,
        defaultRunTimeoutMs: 0,
        defaultModel: 'p/standard',
        defaultWorkspace: '/tmp/project',
        accessManager: { isAdmin: (id: string | undefined) => id === 'admin' },
        dshConfig: {
          useModel: async (model: string) => model.includes('/')
            ? { provider: model.split('/')[0]!, model: model.split('/')[1]! }
            : undefined,
          listProviders: async () => [{ id: 'p', models: [{ id: 'standard' }, { id: 'large' }] }],
          defaultModelSelection: async () => ({ provider: 'p', model: 'standard' }),
        },
      } as unknown as CommandContext;
    },
  });
  const configure = (commands?: string[], signal?: AbortSignal) => handler({
    token: 't', sessionId: SESSION, description: '换个更强的模型', ...(commands ? { commands } : {}),
  }, signal);
  /** Press a button on the request card. */
  const press = async (outcome: 'allowed-once' | 'rejected', actorId: string): Promise<string> => {
    await vi.waitFor(() => expect(channel.sendCard).toHaveBeenCalled());
    const card = JSON.stringify(vi.mocked(channel.sendCard).mock.calls[0]![1]);
    const id = /"id":"(configure-[^"]+)"/u.exec(card)![1]!;
    expect(approvals.resolve(SCOPE, id, outcome, actorId)).toBe(true);
    return card;
  };
  return { configure, press, channel, models, executionModes, permissions, activeRuns, approvals, applyModel, senders, sessions };
}

describe('lark_configure', () => {
  it('asks first, then runs every command as the person who approved', async () => {
    const t = await setup('ask');
    t.applyModel.mockResolvedValue('p/large');
    const result = t.configure(['/model use p/large', '/mode deep']);
    const card = await t.press('allowed-once', 'admin');
    expect(card).toContain('换个更强的模型');
    expect(card).toContain('/model use p/large');
    expect(card).toContain('任务强度');
    expect(t.models.get(SCOPE)).toBeUndefined();
    const { ok, result: text } = await result;
    expect(ok).toBe(true);
    expect(text).toContain('This turn continues with p/large');
    expect(text).toContain('[Execution mode: deep]');
    expect(t.models.get(SCOPE)).toBe('p/large');
    expect(t.executionModes.get(SCOPE)).toBe('deep');
    expect(t.senders).toEqual(['admin']);
    expect(t.channel.updateCard).toHaveBeenCalledOnce();
    expect(t.channel.sendMarkdown).not.toHaveBeenCalled();
  });

  it('changes nothing when the person declines', async () => {
    const t = await setup('ask');
    const result = t.configure(['/model use p/large']);
    await t.press('rejected', 'admin');
    expect((await result).result).toContain('declined');
    expect(t.models.get(SCOPE)).toBeUndefined();
  });

  it('withdraws the request when the tool call is aborted', async () => {
    const t = await setup('ask');
    const controller = new AbortController();
    const result = t.configure(['/mode deep'], controller.signal);
    await vi.waitFor(() => expect(t.channel.sendCard).toHaveBeenCalled());
    controller.abort();
    expect((await result).ok).toBe(false);
    expect(t.executionModes.get(SCOPE)).toBe('balanced');
  });

  it('never asks under bypass, and still lets only admins change permissions', async () => {
    const t = await setup('bypass');
    const { result } = await t.configure(['/mode quick', '/permission ask']);
    expect(t.channel.sendCard).not.toHaveBeenCalled();
    expect(t.executionModes.get(SCOPE)).toBe('quick');
    expect(result).toContain('仅管理员');
    expect(t.permissions.get(SCOPE)).toBe('bypass');
    expect(t.senders).toEqual(['starter']);
  });

  it('asks under allow only for what decides access', async () => {
    const t = await setup('allow');
    await t.configure(['/mode quick']);
    expect(t.channel.sendCard).not.toHaveBeenCalled();
    const result = t.configure(['/permission bypass']);
    await t.press('allowed-once', 'admin');
    await result;
    expect(t.permissions.get(SCOPE)).toBe('bypass');
  });

  it('does not take switching to allow as consent for more access', async () => {
    const t = await setup('ask');
    const access = t.configure(['/permission bypass']);
    const effort = t.configure(['/mode deep']);
    await vi.waitFor(() => expect(t.approvals.pendingCount(SCOPE)).toBe(2));
    await t.permissions.set(SCOPE, 'allow');
    await effort;
    expect(t.approvals.pendingCount(SCOPE)).toBe(1);
    await t.permissions.set(SCOPE, 'bypass');
    expect((await access).ok).toBe(true);
  });

  it('refuses changes under deny but still reads', async () => {
    const t = await setup('deny');
    expect(await t.configure(['/mode deep'])).toMatchObject({ ok: false, error: expect.stringContaining('deny') });
    expect((await t.configure(['/timeout'])).ok).toBe(true);
    expect(t.executionModes.get(SCOPE)).toBe('balanced');
  });

  it('starts a new session only after the turn that asked for it', async () => {
    const t = await setup('bypass');
    const { result } = await t.configure(['/new']);
    expect(result).toContain('when this turn ends');
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBe(SESSION);
    t.activeRuns.delete(SCOPE, 'run');
    await vi.waitFor(() => expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBeUndefined());
    await vi.waitFor(() => expect(t.channel.sendMarkdown).toHaveBeenCalled());
  });

  it('keeps the order of commands that follow a session switch', async () => {
    const t = await setup('bypass');
    await t.configure(['/mode quick', '/new', '/mode deep']);
    expect(t.executionModes.get(SCOPE)).toBe('quick');
    t.activeRuns.delete(SCOPE, 'run');
    await vi.waitFor(() => expect(t.executionModes.get(SCOPE)).toBe('deep'));
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBeUndefined();
  });

  it('drops the waiting switch when somebody stops the turn', async () => {
    const t = await setup('bypass');
    await t.configure(['/new']);
    await t.activeRuns.interrupt(SCOPE);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBe(SESSION);
  });

  it('reports saved settings when the running turn cannot switch models', async () => {
    const t = await setup('bypass');
    t.applyModel.mockRejectedValue(new Error('process is gone'));
    expect(await t.configure(['/mode deep'])).toMatchObject({ ok: true, result: expect.stringContaining('process is gone') });
    expect(t.executionModes.get(SCOPE)).toBe('deep');
  });

  it('runs nothing when one command is not available', async () => {
    const t = await setup('bypass');
    expect(await t.configure(['/mode deep', '/stop'])).toMatchObject({ ok: false, error: expect.stringContaining('/stop') });
    expect(t.executionModes.get(SCOPE)).toBe('balanced');
  });

  it('describes settings, choices and commands', async () => {
    const t = await setup('ask');
    const { result } = await t.configure();
    expect(result).toContain('permission: ask');
    expect(result).toContain('models: p/standard, p/large');
    expect(result).toContain('/mode | /effort');
    expect(result).not.toContain('/stop');
  });
});

describe('configure tools', () => {
  let server: NotifyServer | undefined;
  afterEach(() => server?.stop());

  it('carry a request from the runtime to the bridge under the conversation it belongs to', async () => {
    const payloads: ConfigurePayload[] = [];
    const started: unknown[] = [];
    server = new NotifyServer({
      token: 'secret', resolve: () => undefined, send: async () => {}, rootSessionId: () => 'root',
      configure: async (payload) => { payloads.push(payload); return { ok: true, result: 'done' }; },
      startTask: async ({ task }) => { started.push(task); return { ok: true }; },
    });
    await server.start();
    const tools = new Map<string, RawToolDefinition>();
    const mount = (token: string) => apply(
      { tools: { register: (tool: RawToolDefinition) => { tools.set(tool.name, tool); } } } as never,
      { endpoint: server!.configureUrl!, token },
    );
    mount('secret');
    const exec = { agent: { session: { id: 'child' } } };
    expect(await tools.get('lark_settings')!.execute({}, exec)).toEqual({ ok: true, result: 'done' });
    await tools.get('lark_configure')!.execute({ commands: ['/mode deep'], description: 'why' }, exec);
    expect(payloads).toEqual([
      { token: 'secret', sessionId: 'root' },
      { token: 'secret', sessionId: 'root', commands: ['/mode deep'], description: 'why' },
    ]);
    expect(() => tools.get('lark_configure')!.execute({ commands: [], description: 'why' }, exec)).toThrow(/empty/u);
    await tools.get('lark_start_task')!.execute({ title: 'T', request: 'R' }, exec);
    expect(started).toEqual([{ title: 'T', request: 'R' }]);
    mount('wrong');
    expect(await tools.get('lark_settings')!.execute({}, exec)).toMatchObject({ ok: false });
    expect(payloads).toHaveLength(2);
  });
});
