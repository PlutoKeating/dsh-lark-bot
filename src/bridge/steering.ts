import type { ActiveRuns } from '../bot/active-runs.js';
import type { JobLedger } from '../bot/job-ledger.js';
import type { PendingQueue } from '../bot/pending-queue.js';
import type { ReplyPolicyStore } from '../bot/reply-policy-store.js';
import { log } from '../core/logger.js';
import type { QueuedMessage } from './channel.js';
import type { MessageReactions } from './message-reactions.js';

export interface SteeringDeps {
  activeRuns: ActiveRuns;
  pending: PendingQueue<QueuedMessage>;
  jobs: Pick<JobLedger, 'finish'>;
  policies: Pick<ReplyPolicyStore, 'get'>;
  reactions: MessageReactions;
  /** Turn a chat message into model input, downloading its attachments. */
  prepare(message: QueuedMessage): Promise<{ text: string; images: string[] }>;
}

/**
 * Brings messages sent during a run into that run. The message stays `queued`
 * in the job ledger until dsh confirms it entered the conversation, so a crash
 * or a run that ends first never loses it.
 */
export class Steering {
  /** Tasks being prepared, with the messages that arrived in the meantime. */
  private readonly starting = new Set<{ scope: string; workspaceCwd: string; held: QueuedMessage[] }>();

  constructor(private readonly deps: SteeringDeps) {}

  /** Route a new message; false when the caller should queue it as a task of its own. */
  async accept(scope: string, message: QueuedMessage): Promise<boolean> {
    const { activeRuns, pending, policies } = this.deps;
    const mode = policies.get(scope).whileBusy;
    if (mode === 'queue') return false;
    if (activeRuns.countWorkspace(scope, message.workspaceCwd) > 0) {
      if (mode === 'steer') return this.steer(scope, message);
      await activeRuns.interruptWorkspace(scope, message.workspaceCwd);
      pending.push(scope, message);
      return true;
    }
    const task = [...this.starting].find((candidate) =>
      candidate.scope === scope && candidate.workspaceCwd === message.workspaceCwd);
    task?.held.push(message);
    return task !== undefined;
  }

  /**
   * Announce a task that is about to run. Messages for the same project wait
   * for `started`; `ended` returns them to the queue if it never got that far.
   */
  prepareTask(scope: string, workspaceCwd: string): { started(): void; ended(): void } {
    const task = { scope, workspaceCwd, held: [] as QueuedMessage[] };
    this.starting.add(task);
    return {
      started: () => {
        this.starting.delete(task);
        void this.deliver(scope, task.held.splice(0)).catch((error: unknown) => {
          log.fail('steering', error, { scope });
        });
      },
      ended: () => {
        this.starting.delete(task);
        for (const message of task.held.splice(0)) this.deps.pending.push(scope, message);
      },
    };
  }

  private async deliver(scope: string, messages: QueuedMessage[]): Promise<void> {
    for (const message of messages) {
      if (!await this.accept(scope, message)) this.deps.pending.push(scope, message);
    }
  }

  private async steer(scope: string, message: QueuedMessage): Promise<boolean> {
    const run = this.deps.activeRuns.listWorkspace(scope, message.workspaceCwd).at(-1);
    if (!run?.steer) return false;
    let prepared: { text: string; images: string[] };
    try {
      prepared = await this.deps.prepare(message);
    } catch (error) {
      // As a task of its own the message either works on a second try or tells the user why not.
      log.fail('steering', error, { scope, messageId: message.messageId });
      return false;
    }
    // Before the agent can read it: from here on it may be acting for this person too.
    run.speakers?.add(message.senderId ?? '');
    run.handedOver = message.handedOver === true;
    const { text, images } = prepared;
    const receipt = await run.steer({
      prompt: text,
      display: message.content,
      ...(images.length > 0 ? { images } : {}),
    });
    if (!receipt) return false;
    void receipt.settled.then(async (outcome) => {
      if (outcome === 'dropped') {
        this.deps.pending.push(scope, message);
        return;
      }
      await this.deps.reactions.set(message.messageId, 'Get');
      await this.deps.jobs.finish([message.messageId], 'completed');
    }).catch((error: unknown) => {
      log.fail('steering', error, { scope, messageId: message.messageId });
    });
    return true;
  }
}
