import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../../src/adapters/types.js';
import { LARK_ASSISTANT_STREAM } from '../../../src/adapters/dsh/sdk-extension.js';
import { SdkEventTranslator } from '../../../src/adapters/dsh/sdk-translate.js';

function harness() {
  const translator = new SdkEventTranslator();
  const frame = (value: unknown): AgentEvent[] =>
    translator.translate({ method: LARK_ASSISTANT_STREAM, params: { sessionId: 's', frame: value } });
  return {
    translator,
    frame,
    chunk: (chunk: unknown) => frame({ type: 'chunk', chunk }),
    event: (type: string, data: unknown) =>
      translator.translate({ method: 'session.event', params: { sessionId: 's', event: { type, data } } }),
  };
}

const text = (value: string) => ({ type: 'text', text: value });

describe('SdkEventTranslator', () => {
  it('maps reasoning/text/tool chunks to streaming events', () => {
    const { chunk } = harness();
    expect(chunk({ type: 'reasoning-delta', text: 'think' })).toEqual([{ type: 'thinking', delta: 'think' }]);
    expect(chunk({ type: 'text-delta', text: 'hel' })).toEqual([{ type: 'text', delta: 'hel' }]);
    expect(chunk({ type: 'text-delta', text: 'lo' })).toEqual([{ type: 'text', delta: 'lo' }]);
    expect(chunk({ type: 'block-end', block: text('hello') })).toEqual([{ type: 'text_end' }]);
    // The call is announced as soon as its name is known, once.
    expect(chunk({ type: 'tool-call-delta', id: 't1', name: 'bash', argumentsDelta: '{' })).toEqual([
      { type: 'tool_use', id: 't1', name: 'bash', input: undefined },
    ]);
    expect(chunk({ type: 'tool-call-delta', id: 't1', name: 'bash', argumentsDelta: '}' })).toEqual([]);
    expect(chunk({ type: 'tool-call-delta', id: 't1', argumentsDelta: 'x' })).toEqual([]);
  });

  it('closes an open text segment when reasoning or a tool call follows it', () => {
    const { chunk } = harness();
    chunk({ type: 'text-delta', text: 'a' });
    expect(chunk({ type: 'tool-call-delta', id: 't1', name: 'bash', argumentsDelta: '' }).map((e) => e.type))
      .toEqual(['text_end', 'tool_use']);
    chunk({ type: 'text-delta', text: 'b' });
    expect(chunk({ type: 'reasoning-delta', text: 'c' }).map((e) => e.type)).toEqual(['text_end', 'thinking']);
  });

  it('ignores empty deltas and block ends of non-text blocks', () => {
    const { chunk } = harness();
    expect(chunk({ type: 'text-delta', text: '' })).toEqual([]);
    expect(chunk({ type: 'reasoning-delta', text: '' })).toEqual([]);
    chunk({ type: 'text-delta', text: 'a' });
    expect(chunk({ type: 'block-end', block: { type: 'reasoning', text: 'r' } })).toEqual([]);
  });

  it('delivers the whole committed message when no stream frames arrived', () => {
    const { event } = harness();
    expect(event('assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'think' }, text('one'), text(''), text('two')] },
    })).toEqual([
      { type: 'thinking', delta: 'think' },
      { type: 'text', delta: 'one' },
      { type: 'text_end' },
      { type: 'text', delta: 'two' },
      { type: 'text_end' },
    ]);
  });

  it('does not repeat streamed content when the message commits', () => {
    const { frame, chunk, event } = harness();
    frame({ type: 'start' });
    chunk({ type: 'reasoning-delta', text: 'think' });
    chunk({ type: 'text-delta', text: 'one' });
    chunk({ type: 'block-end', block: text('one') });
    // The second block never reached the live stream.
    expect(event('assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'think' }, text('one'), text('two')] },
    })).toEqual([{ type: 'text', delta: 'two' }, { type: 'text_end' }]);
    expect(frame({ type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message' } })).toEqual([]);

    // The next step starts from scratch.
    expect(event('assistant/message', { message: { content: [text('three')] } })).toEqual([
      { type: 'text', delta: 'three' },
      { type: 'text_end' },
    ]);
  });

  it('closes a text segment that is still open when the message commits', () => {
    const { chunk, event } = harness();
    chunk({ type: 'text-delta', text: 'one' });
    expect(event('assistant/message', { message: { content: [text('one')] } })).toEqual([{ type: 'text_end' }]);
  });

  it.each([
    { kind: 'abandoned' },
    { kind: 'committed', eventType: 'assistant/attempt' },
  ])('discards a failed attempt together with its unstarted tools ($kind)', (outcome) => {
    const { frame, chunk, event } = harness();
    frame({ type: 'start' });
    chunk({ type: 'text-delta', text: 'half' });
    chunk({ type: 'tool-call-delta', id: 't1', name: 'bash', argumentsDelta: '' });
    expect(frame({ type: 'end', outcome })).toEqual([{ type: 'attempt_discarded', toolIds: ['t1'] }]);
    // The retry is delivered in full.
    expect(event('assistant/message', { message: { content: [text('whole')] } })).toEqual([
      { type: 'text', delta: 'whole' },
      { type: 'text_end' },
    ]);
  });

  it('does not void a tool that already started', () => {
    const { frame, chunk, event } = harness();
    chunk({ type: 'tool-call-delta', id: 't1', name: 'bash', argumentsDelta: '' });
    event('tool/call', { callId: 't1', name: 'bash', arguments: '{}' });
    expect(frame({ type: 'end', outcome: { kind: 'abandoned' } })).toEqual([
      { type: 'attempt_discarded', toolIds: [] },
    ]);
  });

  it('maps tool/call and tool/result with errors', () => {
    const { event } = harness();
    expect(event('tool/call', { callId: 'c1', name: 'bash', arguments: '{"cmd":"ls"}' })).toEqual([
      { type: 'tool_use', id: 'c1', name: 'bash', input: { cmd: 'ls' } },
    ]);
    expect(event('tool/call', { callId: 'c2', name: 'bash', arguments: '{broken' })).toEqual([
      { type: 'tool_use', id: 'c2', name: 'bash', input: '{broken' },
    ]);
    expect(event('tool/result', {
      message: { role: 'tool', toolCallId: 'c1', content: [text('o'), { type: 'image' }, text('k')], isError: true },
      error: { name: 'E', code: 'X' },
    })).toEqual([{ type: 'tool_result', id: 'c1', output: 'ok', isError: true }]);
    expect(event('tool/result', { message: { role: 'tool', toolCallId: 'c2', content: [text('fine')] } }))
      .toEqual([{ type: 'tool_result', id: 'c2', output: 'fine', isError: false }]);
  });

  it('surfaces usage of a committed message', () => {
    const { event } = harness();
    const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 };
    expect(event('assistant/message', { usage })).toEqual([{ type: 'usage', ...usage }]);
    expect(event('assistant/message', { usage: {} })).toEqual([]);
  });

  it('records how the latest turn ended without ending the run itself', () => {
    const { translator, event } = harness();
    expect(translator.outcome).toBeUndefined();
    expect(event('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } })).toEqual([]);
    expect(translator.outcome).toEqual({ kind: 'error', message: 'boom' });
    event('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } });
    expect(translator.outcome).toEqual({ kind: 'interrupted' });
    event('turn/end', { turn: 3, reason: { kind: 'completed' } });
    expect(translator.outcome).toEqual({ kind: 'completed' });
  });

  it('reports a max-token turn as a notice, not as a failure', () => {
    const { translator, event } = harness();
    expect(event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } })).toEqual([
      { type: 'notice', notice: 'max-tokens' },
    ]);
    expect(translator.outcome).toEqual({ kind: 'completed' });
  });

  it('reports model retries and remembers delivered user messages', () => {
    const { translator, event } = harness();
    expect(event('llm/retry', {})).toEqual([{ type: 'notice', notice: 'model-retry' }]);
    expect(event('user/message', { id: 'm1', content: [] })).toEqual([]);
    expect([...translator.deliveredMessages]).toEqual(['m1']);
  });

  it('ignores unknown notifications and malformed payloads', () => {
    const { translator, frame, event } = harness();
    expect(translator.translate({ method: 'other', params: {} })).toEqual([]);
    expect(translator.translate({ method: 'session.event', params: {} })).toEqual([]);
    expect(frame(undefined)).toEqual([]);
    expect(event('step/start', {})).toEqual([]);
    expect(event('tool/result', {})).toEqual([]);
  });
});
