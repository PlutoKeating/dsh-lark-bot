import type { HarnessNotification } from '@deepseek-ai/dsh-sdk-client';
import type { AgentEvent } from '../types.js';
import { LARK_ASSISTANT_STREAM } from './sdk-extension.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function safeParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function textOfBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter(isRecord)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('');
}

function translateToolResult(data: unknown): AgentEvent[] {
  const message = isRecord(data) && isRecord(data.message) ? data.message : undefined;
  const id = stringValue(message?.toolCallId);
  if (!message || !id) return [];
  return [{
    type: 'tool_result',
    id,
    output: textOfBlocks(message.content),
    isError: message.isError === true,
  }];
}

function translateUsage(usage: unknown): AgentEvent[] {
  if (!isRecord(usage)) return [];
  const event: Extract<AgentEvent, { type: 'usage' }> = { type: 'usage' };
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
    if (typeof usage[key] === 'number') event[key] = usage[key];
  }
  return Object.keys(event).length > 1 ? [event] : [];
}

/** How the model turn that closed most recently ended. */
export type TurnOutcome =
  | { kind: 'completed' }
  | { kind: 'interrupted' }
  | { kind: 'error'; message: string };

function turnOutcome(data: unknown): TurnOutcome {
  const reason = isRecord(data) && isRecord(data.reason) ? data.reason : undefined;
  if (reason?.kind === 'error') {
    const failure = isRecord(reason.error) ? reason.error : undefined;
    return { kind: 'error', message: stringValue(failure?.message) ?? 'dsh turn failed' };
  }
  if (reason?.kind === 'aborted' || reason?.kind === 'interrupted') return { kind: 'interrupted' };
  return { kind: 'completed' };
}

/**
 * Translates one session's wire notifications into bridge events.
 *
 * Durable `session.event` records are authoritative. Live assistant-stream
 * frames only make the same content arrive earlier: a text block is delivered
 * the moment it closes, without waiting for the arguments of a tool call that
 * follows it. The committed `assistant/message` then fills in whatever the
 * stream did not carry, so a runtime without the stream extension still
 * delivers every word.
 */
export class SdkEventTranslator {
  /** Outcome of the latest closed turn; undefined until one closes. */
  outcome: TurnOutcome | undefined;
  /** User messages that entered the model-visible conversation. */
  readonly deliveredMessages = new Set<string>();
  private closedTexts = 0;
  private textOpen = false;
  private streamedReasoning = false;
  private pendingTools = new Set<string>();

  translate(notification: HarnessNotification): AgentEvent[] {
    if (notification.method === LARK_ASSISTANT_STREAM) {
      return this.frame(notification.params.frame);
    }
    return notification.method === 'session.event' ? this.event(notification.params.event) : [];
  }

  private frame(frame: unknown): AgentEvent[] {
    if (!isRecord(frame)) return [];
    if (frame.type === 'start') {
      this.resetAttempt();
      return [];
    }
    if (frame.type === 'end') {
      const outcome = isRecord(frame.outcome) ? frame.outcome : undefined;
      if (outcome?.kind === 'committed' && outcome.eventType === 'assistant/message') return [];
      return this.discardAttempt();
    }
    return this.chunk(frame.chunk);
  }

  private chunk(chunk: unknown): AgentEvent[] {
    if (!isRecord(chunk)) return [];
    switch (chunk.type) {
      case 'reasoning-delta':
        if (typeof chunk.text !== 'string' || !chunk.text) return [];
        this.streamedReasoning = true;
        return [...this.closeText(), { type: 'thinking', delta: chunk.text }];
      case 'text-delta':
        if (typeof chunk.text !== 'string' || !chunk.text) return [];
        this.textOpen = true;
        return [{ type: 'text', delta: chunk.text }];
      case 'block-end':
        return isRecord(chunk.block) && chunk.block.type === 'text' ? this.closeText() : [];
      case 'tool-call-delta': {
        const id = stringValue(chunk.id);
        const name = stringValue(chunk.name);
        if (!id || !name || this.pendingTools.has(id)) return [];
        this.pendingTools.add(id);
        return [...this.closeText(), { type: 'tool_use', id, name, input: undefined }];
      }
      default:
        return [];
    }
  }

  private event(event: unknown): AgentEvent[] {
    if (!isRecord(event) || typeof event.type !== 'string') return [];
    const data = isRecord(event.data) ? event.data : undefined;
    switch (event.type) {
      case 'assistant/message':
        return this.commit(data);
      case 'tool/call': {
        const id = stringValue(data?.callId);
        if (!id) return [];
        this.pendingTools.delete(id);
        return [{
          type: 'tool_use',
          id,
          name: stringValue(data?.name) ?? 'tool',
          input: safeParseJson(data?.arguments),
        }];
      }
      case 'tool/result':
        return translateToolResult(data);
      case 'user/message': {
        const id = stringValue(data?.id);
        if (id) this.deliveredMessages.add(id);
        return [];
      }
      case 'llm/retry':
        return [{ type: 'notice', notice: 'model-retry' }];
      case 'turn/end': {
        this.outcome = turnOutcome(data);
        const reason = isRecord(data?.reason) ? data.reason.kind : undefined;
        return reason === 'max-tokens' ? [{ type: 'notice', notice: 'max-tokens' }] : [];
      }
      default:
        return [];
    }
  }

  private commit(data: Record<string, unknown> | undefined): AgentEvent[] {
    const message = isRecord(data?.message) ? data.message : undefined;
    const blocks = (Array.isArray(message?.content) ? message.content : []).filter(isRecord);
    const events = this.closeText();
    if (!this.streamedReasoning) {
      for (const block of blocks) {
        if (block.type === 'reasoning' && typeof block.text === 'string' && block.text) {
          events.push({ type: 'thinking', delta: block.text });
        }
      }
    }
    const texts = blocks.flatMap((block) =>
      block.type === 'text' && typeof block.text === 'string' && block.text ? [block.text] : []);
    for (const text of texts.slice(this.closedTexts)) {
      events.push({ type: 'text', delta: text }, { type: 'text_end' });
    }
    this.resetAttempt();
    return [...events, ...translateUsage(data?.usage)];
  }

  private closeText(): AgentEvent[] {
    if (!this.textOpen) return [];
    this.textOpen = false;
    this.closedTexts += 1;
    return [{ type: 'text_end' }];
  }

  /** A failed or abandoned attempt: its partial output will be generated again. */
  private discardAttempt(): AgentEvent[] {
    const events: AgentEvent[] = [{ type: 'attempt_discarded', toolIds: [...this.pendingTools] }];
    this.resetAttempt();
    return events;
  }

  private resetAttempt(): void {
    this.closedTexts = 0;
    this.textOpen = false;
    this.streamedReasoning = false;
    this.pendingTools = new Set();
  }
}
