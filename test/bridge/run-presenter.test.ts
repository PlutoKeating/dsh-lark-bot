import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../src/adapters/types.js';
import { RunPresenter, type RunPresenterOptions } from '../../src/bridge/run-presenter.js';
import type { SendOptions } from '../../src/bridge/types.js';
import { channelStubs } from '../fixtures/channel.js';

/** Records the chat exactly as a user would see it, cards updated in place. */
function makeChat() {
  const chat: Array<{ kind: 'text' | 'card'; content: string; options: SendOptions | undefined }> = [];
  const channel: RunPresenterOptions['channel'] = {
    ...channelStubs(),
    async sendMarkdown(_chatId, markdown, options) {
      chat.push({ kind: 'text', content: markdown, options });
    },
    async openCard(_chatId, card, options) {
      const entry = { kind: 'card' as const, content: JSON.stringify(card), options };
      chat.push(entry);
      return {
        update: (next) => { entry.content = JSON.stringify(next); },
        settle: async (next) => { entry.content = JSON.stringify(next); },
      };
    },
  };
  return { chat, channel };
}

function makePresenter(channel: RunPresenterOptions['channel'], extra: Partial<RunPresenterOptions> = {}): RunPresenter {
  return new RunPresenter({
    channel, chatId: 'oc', scope: 'oc', runId: 'run-1', density: () => 'standard', sendOptions: {}, ...extra,
  });
}

const tool = (id: string, command: string): AgentEvent[] => [
  { type: 'tool_use', id, name: 'bash', input: { command } },
  { type: 'tool_result', id, output: 'ok', isError: false },
];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('RunPresenter', () => {
  it('alternates message bubbles with a new folded card for the tools after each message', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel);
    const events: AgentEvent[] = [
      { type: 'text', delta: 'Looking ' }, { type: 'text', delta: 'around' }, { type: 'text_end' },
      ...tool('1', 'ls'), ...tool('2', 'pwd'),
      { type: 'text', delta: 'Found it' }, { type: 'text_end' },
      ...tool('3', 'date'),
      { type: 'text', delta: 'All done' }, { type: 'text_end' },
    ];
    for (const event of events) presenter.handle(event);
    await presenter.finish('done');

    expect(chat.map(({ kind }) => kind)).toEqual(['text', 'card', 'text', 'card', 'text']);
    expect(chat.filter(({ kind }) => kind === 'text').map(({ content }) => content))
      .toEqual(['Looking around', 'Found it', 'All done']);
    expect(chat[1]!.content).toContain('ls');
    expect(chat[1]!.content).toContain('pwd');
    expect(chat[1]!.content).not.toContain('date');
    expect(chat[3]!.content).toContain('date');
    for (const { kind, content } of chat) {
      if (kind === 'card') expect(content).not.toContain('"cmd":"stop"');
    }
  });

  it('sends a finished message while the next tool is still running', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel);
    presenter.handle({ type: 'text', delta: 'Starting now' });
    presenter.handle({ type: 'text_end' });
    presenter.handle({ type: 'tool_use', id: '1', name: 'bash', input: { command: 'sleep 60' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(chat[0]).toMatchObject({ kind: 'text', content: 'Starting now' });
    expect(chat[1]!.content).toContain('"cmd":"stop"');
    await presenter.finish('interrupted');
    expect(chat[1]!.content).toContain('已停止');
  });

  it('keeps quick answers free of cards and shows one for long silent work', async () => {
    const quick = makeChat();
    const presenter = makePresenter(quick.channel);
    presenter.handle({ type: 'text', delta: 'Hi' });
    await presenter.finish('done');
    expect(quick.chat.map(({ kind }) => kind)).toEqual(['text']);

    const slow = makeChat();
    const waiting = makePresenter(slow.channel, { cardDelayMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(slow.chat.map(({ kind }) => kind)).toEqual(['card']);
    waiting.handle({ type: 'text', delta: 'Hello' });
    await waiting.finish('done');
    expect(slow.chat.map(({ kind }) => kind)).toEqual(['card', 'text']);
  });

  it('continues in a new card below a message the user sent meanwhile', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel);
    for (const event of tool('1', 'first')) presenter.handle(event);
    await vi.advanceTimersByTimeAsync(0);
    presenter.covered();
    for (const event of tool('2', 'second')) presenter.handle(event);
    await presenter.finish('done');
    const cards = chat.filter(({ kind }) => kind === 'card');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.content).not.toContain('second');
    expect(cards[1]!.content).toContain('second');
  });

  it('does not repeat streamed text that the final result contains again', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel);
    presenter.handle({ type: 'text', delta: 'Part one' });
    for (const event of tool('1', 'ls')) presenter.handle(event);
    presenter.handle({ type: 'text', delta: 'Part two' });
    presenter.handle({ type: 'final_text', content: 'Part one\n\nPart two' });
    await presenter.finish('done');
    expect(chat.filter(({ kind }) => kind === 'text').map(({ content }) => content)).toEqual(['Part one', 'Part two']);
  });

  it('keeps every step of long work by continuing in further cards', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel);
    for (let step = 0; step < 95; step += 1) {
      for (const event of tool(String(step), `step-${step}-end`)) presenter.handle(event);
    }
    await presenter.finish('done');
    expect(chat.map(({ kind }) => kind)).toEqual(['card', 'card', 'card', 'text']);
    const all = chat.map(({ content }) => content).join('');
    for (let step = 0; step < 95; step += 1) expect(all).toContain(`step-${step}-end`);
  });

  it('delivers messages without a card when Feishu refuses cards, and as a card when it refuses text', async () => {
    const noCards = makeChat();
    const openCard = vi.fn().mockRejectedValue(new Error('denied'));
    const presenter = makePresenter({ ...noCards.channel, openCard });
    for (const event of tool('1', 'ls')) presenter.handle(event);
    presenter.handle({ type: 'text', delta: 'Result' });
    await presenter.finish('done');
    expect(noCards.chat.map(({ content }) => content)).toEqual(['Result']);

    const sendCard = vi.fn().mockResolvedValue('card');
    const textRefused = makePresenter({
      ...makeChat().channel, sendCard, sendMarkdown: vi.fn().mockRejectedValue(new Error('bad markdown')),
    });
    textRefused.handle({ type: 'text', delta: 'Important result' });
    await textRefused.finish('done');
    expect(JSON.stringify(sendCard.mock.calls[0]![1])).toContain('Important result');
  });

  it('says why a run ended and quotes the user once when asked to', async () => {
    const { chat, channel } = makeChat();
    const presenter = makePresenter(channel, { sendOptions: { replyTo: 'om_1' }, quoteOnce: true });
    presenter.handle({ type: 'text', delta: 'Trying' });
    presenter.handle({ type: 'text_end' });
    await presenter.finish('error', 'quota exceeded');
    expect(chat.map(({ options }) => options?.replyTo)).toEqual(['om_1', undefined]);
    expect(chat[1]!.content).toContain('quota exceeded');
  });
});
