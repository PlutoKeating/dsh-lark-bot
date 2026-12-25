import { readFile } from 'node:fs/promises';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';

interface OverviewData {
  /** The one overview card of each private chat. */
  cards: Record<string, { messageId: string; person: string }>;
  /** Groups moved to the top of the chat list because something waits there. */
  raised: string[];
}

export interface ProjectOverviewDeps {
  path: string;
  /** What the card shows now, to tell whether it has to change. */
  state: (person: string) => unknown;
  render: (chatId: string, person: string) => Promise<object>;
  /** Whether this person may still use the bot in their private chat. */
  allowed: (chatId: string, person: string) => boolean;
  /** False when the card no longer exists. */
  update: (messageId: string, card: object) => Promise<boolean>;
  recall: (messageId: string) => Promise<void>;
  waitingChats: () => string[];
  /** Move a group to the top of its members' chat lists, or back. */
  raise: (chatId: string, raised: boolean) => Promise<void>;
  delayMs?: number;
  retryMs?: number;
}

/** Without another change, a failed update is tried again this many times, waiting longer each time. */
const MAX_RETRIES = 5;
/** Nobody reads a settings page longer than this. */
const AWAY_MS = 10 * 60_000;

/**
 * Keeps the overview in each private chat true, and lifts groups that wait for
 * a person to the top of the chat list until somebody has decided.
 */
export class ProjectOverview {
  private data: OverviewData = { cards: {}, raised: [] };
  private readonly shown = new Map<string, string>();
  /** Cards showing a settings page, and since when. */
  private readonly elsewhere = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  /** A change is waiting to be shown; a retry may be further away. */
  private soon = false;
  private failures = 0;
  private stopped = false;
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ProjectOverviewDeps) {}

  async load(): Promise<void> {
    try {
      this.data = JSON.parse(await readFile(this.deps.path, 'utf8')) as OverviewData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /**
   * Show the overview on a card and keep that card true from now on. An older
   * one in the same chat would only show the past.
   */
  async open(chatId: string, person: string, show: () => Promise<string | undefined>): Promise<void> {
    // Taken first: a change while the card is on its way still has to reach it.
    const state = this.stateOf(person);
    const messageId = await show();
    if (messageId === undefined) return;
    const previous = this.data.cards[chatId]?.messageId;
    this.data.cards[chatId] = { messageId, person };
    this.shown.set(messageId, state);
    this.elsewhere.delete(messageId);
    this.changed();
    await this.save();
    if (previous !== undefined && previous !== messageId) await this.withdraw(previous);
  }

  /** The card shows another page; leave it alone while someone may be reading that. */
  leave(messageId: string): void {
    this.elsewhere.set(messageId, Date.now());
  }

  changed(): void {
    this.failures = 0;
    if (this.soon) return;
    this.soon = true;
    this.schedule(this.deps.delayMs ?? 1_000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.work;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.soon = false;
      this.work = this.work.then(() => this.refresh())
        .catch((error: unknown) => log.fail('overview', error));
    }, delayMs);
    this.timer.unref();
  }

  private stateOf(person: string): string {
    return JSON.stringify(this.deps.state(person));
  }

  private async refresh(): Promise<void> {
    const done = await Promise.all([this.refreshCards(), this.refreshRaised()]);
    await this.save();
    if (done.every(Boolean)) this.failures = 0;
    else if (!this.soon && this.failures < MAX_RETRIES) this.schedule((this.deps.retryMs ?? 5_000) * 3 ** this.failures++);
  }

  /** False when something has to be tried again. */
  private async refreshCards(): Promise<boolean> {
    let done = true;
    for (const [chatId, { messageId, person }] of Object.entries(this.data.cards)) {
      if (!this.deps.allowed(chatId, person)) {
        if (await this.withdraw(messageId)) delete this.data.cards[chatId];
        else done = false;
        continue;
      }
      const state = this.stateOf(person);
      const away = Date.now() - (this.elsewhere.get(messageId) ?? 0) < AWAY_MS;
      if (away || this.shown.get(messageId) === state) continue;
      try {
        if (await this.deps.update(messageId, await this.deps.render(chatId, person))) this.shown.set(messageId, state);
        else if (this.data.cards[chatId]?.messageId === messageId) delete this.data.cards[chatId];
      } catch (error) {
        done = false;
        log.warn('overview', 'update-failed', { error });
      }
    }
    return done;
  }

  private async refreshRaised(): Promise<boolean> {
    let done = true;
    const waiting = new Set(this.deps.waitingChats());
    const raised = new Set(this.data.raised);
    for (const chatId of new Set([...waiting, ...raised])) {
      if (waiting.has(chatId) === raised.has(chatId)) continue;
      try {
        await this.deps.raise(chatId, waiting.has(chatId));
        if (waiting.has(chatId)) raised.add(chatId);
        else raised.delete(chatId);
      } catch (error) {
        done = false;
        log.warn('overview', 'raise-failed', { error });
      }
    }
    this.data.raised = [...raised];
    return done;
  }

  private async withdraw(messageId: string): Promise<boolean> {
    try {
      await this.deps.recall(messageId);
      return true;
    } catch (error) {
      log.warn('overview', 'recall-failed', { error });
      return false;
    }
  }

  private save(): Promise<void> {
    return writeFileAtomic(this.deps.path, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
  }
}
