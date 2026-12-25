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
  update: (messageId: string, card: object) => Promise<void>;
  recall: (messageId: string) => Promise<void>;
  waitingChats: () => string[];
  /** Move a group to the top of its members' chat lists, or back. */
  raise: (chatId: string, raised: boolean) => Promise<void>;
  delayMs?: number;
}

/**
 * Keeps the overview in each private chat true, and lifts groups that wait for
 * a person to the top of the chat list until somebody has decided.
 */
export class ProjectOverview {
  private data: OverviewData = { cards: {}, raised: [] };
  private readonly shown = new Map<string, string>();
  /** Cards on which someone is looking at a settings page. */
  private readonly elsewhere = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ProjectOverviewDeps) {}

  async load(): Promise<void> {
    try {
      this.data = JSON.parse(await readFile(this.deps.path, 'utf8')) as OverviewData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** A new overview was sent; the older one would only show the past. */
  async opened(chatId: string, person: string, messageId: string): Promise<void> {
    const previous = this.data.cards[chatId]?.messageId;
    this.data.cards[chatId] = { messageId, person };
    this.shown.set(messageId, this.stateOf(person));
    await this.save();
    if (previous !== undefined) {
      await this.deps.recall(previous).catch((error: unknown) => log.warn('overview', 'recall-failed', { error }));
    }
  }

  /** Leave a card alone while it shows another page. */
  showing(messageId: string, home: boolean): void {
    if (!home) this.elsewhere.add(messageId);
    else if (this.elsewhere.delete(messageId)) this.changed();
  }

  changed(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.work = this.work.then(() => this.refresh())
        .catch((error: unknown) => log.fail('overview', error));
    }, this.deps.delayMs ?? 1_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    await this.work;
  }

  private stateOf(person: string): string {
    return JSON.stringify(this.deps.state(person));
  }

  private async refresh(): Promise<void> {
    await Promise.all([this.refreshCards(), this.refreshRaised()]);
    await this.save();
  }

  private async refreshCards(): Promise<void> {
    for (const [chatId, { messageId, person }] of Object.entries(this.data.cards)) {
      const state = this.stateOf(person);
      if (this.elsewhere.has(messageId) || this.shown.get(messageId) === state) continue;
      try {
        await this.deps.update(messageId, await this.deps.render(chatId, person));
        this.shown.set(messageId, state);
      } catch (error) {
        log.warn('overview', 'update-failed', { error });
      }
    }
  }

  private async refreshRaised(): Promise<void> {
    const waiting = new Set(this.deps.waitingChats());
    const raised = new Set(this.data.raised);
    for (const chatId of new Set([...waiting, ...raised])) {
      if (waiting.has(chatId) === raised.has(chatId)) continue;
      try {
        await this.deps.raise(chatId, waiting.has(chatId));
        if (waiting.has(chatId)) raised.add(chatId);
        else raised.delete(chatId);
      } catch (error) {
        log.warn('overview', 'raise-failed', { error });
      }
    }
    this.data.raised = [...raised];
  }

  private save(): Promise<void> {
    return writeFileAtomic(this.deps.path, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
  }
}
