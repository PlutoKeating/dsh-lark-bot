import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { buildAskHandler } from '../../src/notify/ask-handler.js';
import { QuestionRegistry } from '../../src/bot/questions.js';
import { SessionStore } from '../../src/session/store.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import { channelStubs } from '../fixtures/channel.js';

describe('buildAskHandler', () => {
  it('routes a session to its chat, sends a question card and returns the answer', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', 'oc_thread', 'topic', 'om_anchor');
    const questions = new QuestionRegistry();
    const sendCard = vi.fn().mockResolvedValue('question-card-message');

    const handler = buildAskHandler({ sessions, tasks: new RunningTasks(new ActiveRuns(), sessions), scopeDirectory: directory, questions, channel: { ...channelStubs(), sendCard } });
    const answerPromise = handler({
      token: 't',
      sessionId: 'session-1',
      task: '修好登录页',
      background: '两种做法都行',
      question: 'Which plan?',
      kind: 'single',
      options: ['A', 'B'],
    });

    // The card is sent before the handler waits for the answer.
    expect(sendCard).toHaveBeenCalledOnce();
    const card = sendCard.mock.calls[0] as [string, object, unknown];
    expect(card[0]).toBe('oc_group');
    expect(card[2]).toEqual({ threadId: 'oc_thread', replyTo: 'om_anchor' });
    for (const shown of ['project', '修好登录页', '两种做法都行']) expect(JSON.stringify(card[1])).toContain(shown);
    // Resolve the registered question the way the card submit path does.
    const registered = JSON.stringify(sendCard.mock.calls[0]?.[1] ?? {});
    const cardId = /"id":"([^"]+)"/.exec(registered)?.[1];
    expect(cardId).toBeTruthy();
    await vi.waitFor(() => {
      expect(questions.pendingForMessage('question-card-message')?.id).toBe(cardId);
    });
    questions.resolve('chat-a', cardId!, 'A');

    await expect(answerPromise).resolves.toEqual({ ok: true, answer: 'A' });
  });

  it('rejects unknown sessions', async () => {
    const sessions = new SessionStore(':memory:');
    const directory = new ScopeDirectory(':memory:');
    const handler = buildAskHandler({
      sessions, tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      questions: new QuestionRegistry(),
      channel: { ...channelStubs(), sendCard: vi.fn() },
    });
    await expect(
      handler({ token: 't', sessionId: 'nope', task: 'T', background: 'B', question: 'Q' }),
    ).resolves.toEqual({ ok: false, error: 'unknown session: nope' });
  });

  it('settles pending questions when the card cannot be sent', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', undefined);
    const questions = new QuestionRegistry();
    const sendCard = vi.fn().mockRejectedValue(new Error('send failed'));
    const handler = buildAskHandler({
      sessions, tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      questions,
      channel: { ...channelStubs(), sendCard },
    });
    await expect(
      handler({ token: 't', sessionId: 'session-1', task: 'T', background: 'B', question: 'Q' }),
    ).resolves.toEqual({ ok: false, error: 'send failed' });
    expect(questions.pendingCount('chat-a')).toBe(0);
  });

  it('cancels the exact pending question when its callback disconnects', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-1', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', undefined);
    const questions = new QuestionRegistry();
    const sendCard = vi.fn().mockResolvedValue('question-card-message');
    const handler = buildAskHandler({
      sessions, tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      questions,
      channel: { ...channelStubs(), sendCard },
    });
    const controller = new AbortController();

    const result = handler(
      { token: 't', sessionId: 'session-1', task: 'T', background: 'B', question: 'Q' },
      controller.signal,
    );
    await vi.waitFor(() => expect(questions.pendingCount('chat-a')).toBe(1));
    controller.abort();

    await expect(result).resolves.toEqual({ ok: false, error: 'question cancelled' });
    expect(questions.pendingCount('chat-a')).toBe(0);
  });

  it('does not cancel another session question when one card send fails', async () => {
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'session-b', '/tmp/project');
    const directory = new ScopeDirectory(':memory:');
    directory.register('chat-a', 'oc_group', undefined);
    const questions = new QuestionRegistry();
    const first = questions.register('chat-a', { kind: 'text', question: 'Q1' }, 'session-a');
    questions.bindMessage('chat-a', first.id, 'card-a');
    const handler = buildAskHandler({
      sessions, tasks: new RunningTasks(new ActiveRuns(), sessions),
      scopeDirectory: directory,
      questions,
      channel: { ...channelStubs(), sendCard: vi.fn().mockRejectedValue(new Error('send failed')) },
    });

    await handler({ token: 't', sessionId: 'session-b', task: 'T', background: 'B', question: 'Q2' });

    expect(questions.pendingForMessage('card-a')?.id).toBe(first.id);
    questions.resolve('chat-a', first.id, 'still active');
    await expect(first.promise).resolves.toBe('still active');
  });
});
