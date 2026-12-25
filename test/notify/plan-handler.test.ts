import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import { buildPlanHandler } from '../../src/notify/plan-handler.js';
import { SessionStore } from '../../src/session/store.js';
import { channelStubs } from '../fixtures/channel.js';

describe('buildPlanHandler', () => {
  it('sends the full plan before the decision card and returns feedback', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', 'oc_thread');
    const plans = new PlanApprovalRegistry();
    const order: string[] = [];
    const sendMarkdown = vi.fn(async (_chatId: string, _markdown: string, _options?: unknown) => {
      order.push('plan');
    });
    const sendCard = vi.fn(async (_chatId: string, _card: object, _options?: unknown) => {
      order.push('card');
      return 'card-1';
    });
    const handler = buildPlanHandler({
      sessions,
      tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      plans,
      channel: { ...channelStubs(), sendMarkdown, sendCard },
    });

    const resultPromise = handler({
      token: 't',
      sessionId: 'session-1',
      task: '修好登录页 sk-abcdefghijkl1234',
      summary: '改两个文件',
      plan: '## Plan\n\n1. Inspect git@github.com:org/repo.git\n2. Change',
    });
    await vi.waitFor(() => expect(sendCard).toHaveBeenCalledOnce());
    expect(order).toEqual(['plan', 'card']);
    expect(sendMarkdown).toHaveBeenCalledWith(
      'oc_group',
      '## Plan\n\n1. Inspect [redacted-email]:org/repo.git\n2. Change',
      { threadId: 'oc_thread' },
    );
    expect(JSON.stringify(sendCard.mock.calls[0]?.[1])).toContain('改两个文件');
    const serialized = JSON.stringify(sendCard.mock.calls[0]?.[1]);
    const id = /"id":"([^"]+)"/.exec(serialized)?.[1];
    expect(id).toBeTruthy();
    plans.resolve('chat-a', id!, { decision: 'revise', feedback: 'keep it read-only' });
    await expect(resultPromise).resolves.toEqual({
      ok: true,
      decision: 'revise',
      feedback: 'keep it read-only',
    });
  });

  it('rejects unknown sessions without sending anything', async () => {
    const sessions = new SessionStore(':memory:');
    const sendMarkdown = vi.fn();
    const sendCard = vi.fn();
    const handler = buildPlanHandler({
      sessions, tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: new ScopeDirectory(':memory:'),
      plans: new PlanApprovalRegistry(),
      channel: { ...channelStubs(), sendMarkdown, sendCard },
    });
    await expect(handler({ token: 't', sessionId: 'missing', task: 'T', summary: 'S', plan: 'Plan' })).resolves.toEqual({
      ok: false,
      error: 'unknown session: missing',
    });
    expect(sendMarkdown).not.toHaveBeenCalled();
    expect(sendCard).not.toHaveBeenCalled();
  });

  it('cancels only its gate and marks the stale card when the request aborts', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', undefined);
    const plans = new PlanApprovalRegistry();
    const sendMarkdown = vi.fn(async () => undefined);
    const sendCard = vi.fn(async () => 'card-1');
    const updateCard = vi.fn(async (_messageId: string, _card: object) => undefined);
    const handler = buildPlanHandler({
      sessions,
      tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      plans,
      channel: { sendMarkdown, sendCard, updateCard },
    });
    const controller = new AbortController();

    const result = handler(
      { token: 't', sessionId: 'session-1', task: 'T', summary: 'S', plan: 'Plan' },
      controller.signal,
    );
    await vi.waitFor(() => expect(sendCard).toHaveBeenCalledOnce());
    controller.abort();

    await expect(result).resolves.toEqual({ ok: false, error: 'plan approval cancelled' });
    expect(plans.pendingCount('chat-a', 'session-1')).toBe(0);
    expect(updateCard.mock.calls[0]?.[0]).toBe('card-1');
    expect(JSON.stringify(updateCard.mock.calls[0]?.[1])).toContain('计划确认已取消：T');
  });

  it('does not register or send a card when abort happens while the plan message is sending', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', undefined);
    const plans = new PlanApprovalRegistry();
    let releasePlan: (() => void) | undefined;
    let firstSend = true;
    const sendMarkdown = vi.fn(async () => {
      if (!firstSend) return;
      firstSend = false;
      await new Promise<void>((resolve) => { releasePlan = resolve; });
    });
    const sendCard = vi.fn(async () => 'card-1');
    const handler = buildPlanHandler({
      sessions,
      tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      plans,
      channel: { ...channelStubs(), sendMarkdown, sendCard },
    });
    const controller = new AbortController();

    const result = handler(
      { token: 't', sessionId: 'session-1', task: 'T', summary: 'S', plan: 'Plan' },
      controller.signal,
    );
    await vi.waitFor(() => expect(sendMarkdown).toHaveBeenCalledOnce());
    controller.abort();
    releasePlan?.();

    await expect(result).resolves.toEqual({ ok: false, error: 'plan approval cancelled' });
    expect(sendCard).not.toHaveBeenCalled();
    expect(plans.pendingCount('chat-a', 'session-1')).toBe(0);
    expect(sendMarkdown).toHaveBeenCalledOnce();
  });
});
