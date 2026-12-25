import type { AgentEvent } from '../adapters/types.js';
import type { CardDensity } from '../card/density.js';
import { bilingualMarkdown } from '../card/i18n.js';
import {
  hasRoomForStep,
  renderProcessCard,
  type ProcessCardState,
  type ProcessOutcome,
} from '../card/process-card.js';
import { log } from '../core/logger.js';
import type { LiveCard, SendOptions, StreamingChannel } from './types.js';

/** A card appears for silent work only after this long, so quick answers stay card-free. */
export const CARD_DELAY_MS = 2_500;
/** A finished message waits this long to learn whether it is the final answer. */
const FINAL_HOLD_MS = 300;
const CARD_TICK_MS = 5_000;
const FALLBACK_CARD_CHARS = 6_000;

export interface RunPresenterOptions {
  channel: Pick<StreamingChannel, 'openCard' | 'sendMarkdown' | 'sendCard'>;
  chatId: string;
  scope: string;
  runId: string;
  density: () => CardDensity;
  sendOptions: SendOptions;
  /** Quote the user's message once instead of on every output. */
  quoteOnce?: boolean;
  owner?: string;
  cardDelayMs?: number;
  /** Delivery of the final answer, which may be batched by the reply policy. */
  deliverFinal?: (markdown: string, options: SendOptions) => Promise<void>;
}

interface Segment {
  state: ProcessCardState;
  /** Resolves once the card was sent; undefined when Feishu refused it. */
  live: Promise<LiveCard | undefined>;
  collapsible: boolean;
  /** Something newer is below this card: the next step starts another one. */
  covered: boolean;
}

/**
 * Turns one run into a chat conversation: every message the agent writes is an
 * ordinary bubble, and the tool calls between two messages fold into one live
 * card. All output goes through one queue, so the chat order is the work order.
 */
export class RunPresenter {
  /** Everything the agent said, in order. */
  readonly messages: string[] = [];
  private outbox: Promise<void> = Promise.resolve();
  private text = '';
  private held: string | undefined;
  private holdTimer: NodeJS.Timeout | undefined;
  private segment: Segment | undefined;
  private readonly stepOwners = new Map<string, Segment>();
  private cardTimer: NodeJS.Timeout | undefined;
  private readonly ticker: NodeJS.Timeout;
  private quietSince = Date.now();
  private lastActivityMs = Date.now();
  private retrying = false;
  private quoted = false;
  private sendingOwn = 0;
  private closed = false;

  constructor(private readonly options: RunPresenterOptions) {
    this.ticker = setInterval(() => { this.refresh(this.segment); }, CARD_TICK_MS);
    this.ticker.unref();
    this.scheduleCard();
  }

  /** The latest message of the agent, also while it is still waiting to be sent. */
  get lastSaid(): string | undefined {
    return this.held ?? this.messages.at(-1);
  }

  handle(event: AgentEvent): void {
    this.lastActivityMs = Date.now();
    if (event.type === 'text' || event.type === 'tool_use' || event.type === 'final_text') {
      this.retrying = false;
    }
    switch (event.type) {
      case 'text':
        this.releaseHeld();
        this.text += event.delta;
        break;
      case 'text_end':
        this.completeText();
        break;
      case 'final_text':
        this.completeWith(event.content);
        break;
      case 'thinking':
        this.completeText();
        this.releaseHeld();
        break;
      case 'tool_use':
        this.completeText();
        this.releaseHeld();
        this.addStep(event);
        break;
      case 'tool_result': {
        const owner = this.stepOwners.get(event.id);
        const step = owner?.state.steps.find((candidate) => candidate.id === event.id);
        if (!owner || !step) break;
        step.status = event.isError ? 'error' : 'done';
        step.output = event.output;
        if (owner !== this.segment) this.refresh(owner);
        break;
      }
      case 'attempt_discarded':
        this.text = '';
        this.dropSteps(event.toolIds);
        break;
      case 'steered':
        this.completeText();
        this.releaseHeld();
        this.closeSegment('done');
        break;
      case 'notice':
        if (event.notice === 'model-retry') this.retrying = true;
        else {
          this.completeText();
          this.releaseHeld();
          this.say(bilingualMarkdown(
            '⚠️ 模型的单次输出到了长度上限，上面的内容可能不完整。发「继续」可以接着写。',
            '⚠️ The model hit its output limit, so the message above may be incomplete. Send “continue” to go on.',
          ));
        }
        break;
    }
    this.refresh(this.segment);
  }

  /** Another message was posted in the chat below the current card. */
  covered(): void {
    if (this.sendingOwn === 0 && this.segment) this.segment.covered = true;
  }

  /** A bridge message that belongs to this run's conversation. */
  say(markdown: string): void {
    this.closeSegment('done');
    this.enqueue(() => this.sendText(markdown, false));
  }

  async finish(outcome: Exclude<ProcessOutcome, 'running'>, detail?: string): Promise<void> {
    clearTimeout(this.cardTimer);
    clearTimeout(this.holdTimer);
    this.completeText();
    clearTimeout(this.holdTimer);
    const final = this.held;
    this.held = undefined;
    if (final !== undefined) {
      this.closeSegment('done');
      this.messages.push(final);
      this.enqueue(() => this.sendText(final, outcome === 'done'));
    }
    const hadCard = this.segment !== undefined;
    this.closeSegment(outcome);
    if (outcome === 'error') {
      this.enqueue(() => this.sendText(bilingualMarkdown(
        `⚠️ 运行失败：${detail ?? '未知错误'}`,
        `⚠️ Run failed: ${detail ?? 'unknown error'}`,
      ), false));
    } else if (outcome === 'idle_timeout') {
      this.enqueue(() => this.sendText(bilingualMarkdown(
        `⏱ ${detail ?? ''}没有任何进展，任务已停止。直接发消息可以继续。`,
        `⏱ Stopped after ${detail ?? 'a while'} without progress. Send a message to continue.`,
      ), false));
    } else if (outcome === 'interrupted' && !hadCard) {
      this.enqueue(() => this.sendText(bilingualMarkdown('⏹ 已停止', '⏹ Stopped'), false));
    } else if (outcome === 'done' && this.messages.length === 0) {
      this.enqueue(() => this.sendText(bilingualMarkdown(
        '✅ 已完成，这一轮没有文字回复。',
        '✅ Done. There was no written reply this time.',
      ), true));
    }
    this.closed = true;
    clearTimeout(this.cardTimer);
    clearInterval(this.ticker);
    await this.outbox;
  }

  /** Stop without output, for a run that is about to be retried from scratch. */
  async discard(): Promise<void> {
    this.closed = true;
    clearTimeout(this.cardTimer);
    clearTimeout(this.holdTimer);
    clearInterval(this.ticker);
    this.closeSegment('done');
    await this.outbox;
  }

  private completeText(): void {
    const text = this.text;
    this.text = '';
    if (text.trim()) this.hold(text.trim());
  }

  /** `content` may repeat the streamed text of this segment or of the whole run. */
  private completeWith(content: string): void {
    this.text = '';
    const known = [...this.messages, ...(this.held === undefined ? [] : [this.held])];
    let rest = content.trim();
    if (known.at(-1) === rest) return;
    for (const message of known) {
      if (!rest.startsWith(message)) break;
      rest = rest.slice(message.length).trimStart();
    }
    if (!rest) return;
    this.hold(rest);
  }

  private hold(text: string): void {
    this.releaseHeld();
    this.held = text;
    this.holdTimer = setTimeout(() => { this.releaseHeld(); }, FINAL_HOLD_MS);
    this.holdTimer.unref();
  }

  private releaseHeld(): void {
    clearTimeout(this.holdTimer);
    if (this.held === undefined) return;
    const text = this.held;
    this.held = undefined;
    this.closeSegment('done');
    this.enqueue(() => this.sendText(text, false));
    this.messages.push(text);
  }

  private addStep(event: Extract<AgentEvent, { type: 'tool_use' }>): void {
    const existing = this.stepOwners.get(event.id)?.state.steps.find((step) => step.id === event.id);
    if (existing) {
      existing.name = event.name;
      existing.input = event.input ?? existing.input;
      return;
    }
    if (this.segment && (this.segment.covered || !hasRoomForStep(this.segment.state, this.options.density()))) {
      this.closeSegment('done');
    }
    const segment = this.segment ?? this.openSegment({ id: event.id, name: event.name, input: event.input, status: 'running' });
    if (!segment.state.steps.some((step) => step.id === event.id)) {
      segment.state.steps.push({ id: event.id, name: event.name, input: event.input, status: 'running' });
    }
    this.stepOwners.set(event.id, segment);
  }

  private dropSteps(ids: readonly string[]): void {
    for (const id of ids) {
      const owner = this.stepOwners.get(id);
      if (!owner) continue;
      owner.state.steps = owner.state.steps.filter((step) => step.id !== id);
      this.stepOwners.delete(id);
    }
  }

  private scheduleCard(): void {
    clearTimeout(this.cardTimer);
    this.cardTimer = setTimeout(() => {
      if (!this.closed && this.segment === undefined) this.openSegment();
    }, this.options.cardDelayMs ?? CARD_DELAY_MS);
    this.cardTimer.unref();
  }

  private openSegment(first?: ProcessCardState['steps'][number]): Segment {
    clearTimeout(this.cardTimer);
    const segment: Segment = {
      state: {
        steps: first ? [first] : [],
        phase: 'thinking',
        outcome: 'running',
        startedAtMs: this.quietSince,
        lastActivityMs: this.lastActivityMs,
        scope: this.options.scope,
        runId: this.options.runId,
        ...(this.options.owner ? { owner: this.options.owner } : {}),
      },
      live: Promise.resolve(undefined),
      collapsible: true,
      covered: false,
    };
    this.segment = segment;
    this.syncState(segment);
    segment.live = this.enqueue(async () => {
      const options = this.nextOptions();
      this.sendingOwn += 1;
      try {
        try {
          return await this.options.channel.openCard(this.options.chatId, this.render(segment), options);
        } catch (error) {
          log.warn('run-presenter', 'card-rejected', { scope: this.options.scope, error });
          segment.collapsible = false;
          return await this.options.channel.openCard(this.options.chatId, this.render(segment), options);
        }
      } catch (error) {
        // The work and its messages continue without a process card.
        log.warn('run-presenter', 'card-unavailable', { scope: this.options.scope, error });
        return undefined;
      } finally {
        this.sendingOwn -= 1;
      }
    });
    return segment;
  }

  private closeSegment(outcome: Exclude<ProcessOutcome, 'running'>): void {
    const segment = this.segment;
    this.segment = undefined;
    this.quietSince = Date.now();
    if (!this.closed) this.scheduleCard();
    if (!segment) return;
    segment.state.outcome = outcome;
    segment.state.endedAtMs = Date.now();
    delete segment.state.preview;
    this.enqueue(async () => {
      const live = await segment.live;
      await live?.settle(this.render(segment));
    });
  }

  private refresh(segment: Segment | undefined): void {
    if (!segment) return;
    if (segment === this.segment) this.syncState(segment);
    void segment.live.then((live) => { live?.update(this.render(segment)); });
  }

  private syncState(segment: Segment): void {
    const { state } = segment;
    state.lastActivityMs = this.lastActivityMs;
    state.retrying = this.retrying;
    state.phase = this.text
      ? 'responding'
      : state.steps.some((step) => step.status === 'running') ? 'tool' : 'thinking';
    if (this.text) state.preview = this.text;
    else delete state.preview;
  }

  private render(segment: Segment): object {
    return renderProcessCard(segment.state, {
      density: this.options.density(),
      now: Date.now(),
      collapsible: segment.collapsible,
    });
  }

  private nextOptions(): SendOptions {
    const { replyTo, ...rest } = this.options.sendOptions;
    if (replyTo === undefined || (this.options.quoteOnce && this.quoted)) return rest;
    this.quoted = true;
    return { ...rest, replyTo };
  }

  private async sendText(markdown: string, final: boolean): Promise<void> {
    const options = this.nextOptions();
    this.sendingOwn += 1;
    try {
      if (final && this.options.deliverFinal) await this.options.deliverFinal(markdown, options);
      else await this.options.channel.sendMarkdown(this.options.chatId, markdown, options);
    } catch (error) {
      log.warn('run-presenter', 'message-failed', { scope: this.options.scope, error });
      await this.sendAsCard(markdown, options);
    } finally {
      this.sendingOwn -= 1;
    }
  }

  /** Feishu refuses some markdown as a message that it still accepts as plain card text. */
  private async sendAsCard(text: string, options: SendOptions): Promise<void> {
    for (let start = 0; start < text.length; start += FALLBACK_CARD_CHARS) {
      try {
        await this.options.channel.sendCard(this.options.chatId, {
          schema: '2.0',
          body: {
            elements: [{
              tag: 'div',
              text: { tag: 'plain_text', content: text.slice(start, start + FALLBACK_CARD_CHARS) },
            }],
          },
        }, options);
      } catch (error) {
        log.fail('run-presenter', error, { scope: this.options.scope, step: 'message-lost' });
        return;
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.outbox.then(task);
    this.outbox = result.then(() => undefined, (error: unknown) => {
      log.fail('run-presenter', error, { scope: this.options.scope });
    });
    return result;
  }
}
