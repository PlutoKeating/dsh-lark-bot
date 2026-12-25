import type { JobLedger, JobRecord } from '../bot/job-ledger.js';
import type { PendingQueue } from '../bot/pending-queue.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { oneLine, projectName, type TaskContext } from '../card/task-context.js';
import type { SessionStore } from '../session/store.js';
import { log } from '../core/logger.js';
import { queuedMessageFromDurable, type QueuedMessage } from './channel.js';
import type { StreamingChannel } from './types.js';
import type { JobState } from '../bot/job-ledger.js';

export interface JobRecoverySummary {
  queued: number;
  interrupted: number;
}

export interface JobRecoveryPlan {
  queued: JobRecord[];
  running: JobRecord[];
  interrupted: JobRecord[];
}

/** Freeze the recovery set before the live channel can accept new events. */
export async function prepareDurableJobRecovery(jobs: JobLedger): Promise<JobRecoveryPlan> {
  return {
    queued: jobs.queued(),
    running: jobs.running(),
    interrupted: jobs.pendingRecoveryNotices(),
  };
}

/**
 * Reconciles durable jobs only after the outbound channel is ready. Queued
 * messages are safe to replay; in-flight jobs become explicit interrupted
 * records and require a human retry because tools may already have had side
 * effects before the previous process stopped.
 */
export async function recoverDurableJobs(
  plan: JobRecoveryPlan,
  jobs: Pick<JobLedger, 'recoverInterrupted' | 'markRecoveryNotified'>,
  pending: Pick<PendingQueue<QueuedMessage>, 'push'>,
  channel: Pick<StreamingChannel, 'sendMarkdown'>,
  sessions: Pick<SessionStore, 'recordUnanswered'>,
): Promise<JobRecoverySummary> {
  for (const record of plan.queued) {
    await channel.sendMarkdown(
      record.message.chatId,
      bilingualMarkdown(
        `♻️ 机器人重启好了，接着处理 **${projectName(taskFor(record))}** 的这条消息：“${quoted(record)}”`,
        `♻️ The bot is back and now working on your message in **${projectName(taskFor(record))}**: “${quoted(record)}”`,
      ),
      routeFor(record.message),
    ).catch((error) => log.fail('job-ledger', error, {
      step: 'queued-recovery-notice',
      messageId: record.message.messageId,
    }));
    pending.push(record.message.scope, queuedMessageFromDurable(record.message));
  }

  // Convert only the pre-connect running snapshot after outbound delivery is
  // ready. A crash before this point leaves it running so the next boot can
  // retry reconciliation. The pending bit makes notification at-least-once.
  const newlyInterrupted = await jobs.recoverInterrupted(
    plan.running.map((record) => record.message.messageId),
  );
  // "Continue" has to make sense also when dsh cannot resume its session and
  // the next task starts from the bridge's own transcript.
  for (const { message } of newlyInterrupted.filter(underway)) {
    sessions.recordUnanswered(message.scope, message.workspaceCwd, message.content);
  }
  const interrupted = new Map<string, JobRecord>();
  for (const record of [...plan.interrupted, ...newlyInterrupted]) {
    interrupted.set(record.message.messageId, record);
  }
  for (const record of interrupted.values()) {
    try {
      await channel.sendMarkdown(
        record.message.chatId,
        interruptedNotice(record),
        routeFor(record.message),
      );
      await jobs.markRecoveryNotified(record.message.messageId);
    } catch (error) {
      log.fail('job-ledger', error, {
        step: 'recovery-notice',
        messageId: record.message.messageId,
      });
    }
  }

  return { queued: plan.queued.length, interrupted: interrupted.size };
}

export async function persistDispatchFailure(input: {
  jobs: Pick<JobLedger, 'finish'>;
  messageIds: string[];
  error: string;
  first: Pick<QueuedMessage, 'chatId' | 'messageId' | 'threadId'>;
  channel: Pick<StreamingChannel, 'sendMarkdown'>;
}): Promise<'failed' | 'queued'> {
  try {
    await input.jobs.finish(input.messageIds, 'failed', `dispatch receipt failed: ${input.error}`);
    await input.channel.sendMarkdown(
      input.first.chatId,
      bilingualMarkdown(
        '⚠️ 这条消息没有执行：电脑上存不了任务记录，可能是磁盘满了。处理好后请再发一次。',
        '⚠️ This message was not executed: the computer could not save the task record, perhaps because the disk is full. Fix that, then send it again.',
      ),
      routeFor(input.first),
    ).catch((noticeError) => log.fail('job-ledger', noticeError, {
      step: 'dispatch-failure-notice',
      messageId: input.first.messageId,
    }));
    return 'failed';
  } catch (persistError) {
    log.fail('job-ledger', persistError, {
      step: 'dispatch-failure-persist',
      messageIds: input.messageIds,
    });
    await input.channel.sendMarkdown(
      input.first.chatId,
      bilingualMarkdown(
        '⚠️ 这条消息还没有执行：电脑上存不了任务记录，可能是磁盘满了。处理好后重启机器人，它会自动接着做，不用再发一次。',
        '⚠️ This message has not been executed yet: the computer could not save the task record, perhaps because the disk is full. Fix that and restart the bot; it will pick the message up by itself, so do not send it again.',
      ),
      routeFor(input.first),
    ).catch((noticeError) => log.fail('job-ledger', noticeError, {
      step: 'dispatch-queued-notice',
      messageId: input.first.messageId,
    }));
    return 'queued';
  }
}

export async function claimJobDispatch(input: {
  jobs: Pick<JobLedger, 'markRunning' | 'finish'>;
  messageIds: string[];
  runId: string;
  first: Pick<QueuedMessage, 'chatId' | 'messageId' | 'threadId'>;
  channel: Pick<StreamingChannel, 'sendMarkdown'>;
}): Promise<boolean> {
  try {
    await input.jobs.markRunning(input.messageIds, input.runId);
    return true;
  } catch (error) {
    await persistDispatchFailure({
      jobs: input.jobs,
      messageIds: input.messageIds,
      error: error instanceof Error ? error.message : String(error),
      first: input.first,
      channel: input.channel,
    });
    return false;
  }
}

export async function persistJobTerminal(input: {
  jobs: Pick<JobLedger, 'finish'>;
  messageIds: string[];
  state: Extract<JobState, 'completed' | 'failed' | 'interrupted'>;
  error?: string;
  first: Pick<QueuedMessage, 'chatId' | 'messageId' | 'threadId'>;
  channel: Pick<StreamingChannel, 'sendMarkdown'>;
}): Promise<boolean> {
  if (input.messageIds.length === 0) return true;
  try {
    await input.jobs.finish(input.messageIds, input.state, input.error);
    return true;
  } catch (error) {
    log.fail('job-ledger', error, {
      step: 'terminal-persist',
      messageIds: input.messageIds,
    });
    await input.channel.sendMarkdown(
      input.first.chatId,
      bilingualMarkdown(
        '⚠️ 这个任务已经结束，但电脑上没能存下结束状态，可能是磁盘满了。机器人下次重启时可能会说它中断了，不用理会。',
        '⚠️ This task has ended, but the computer could not save that, perhaps because the disk is full. After the next restart the bot may report it as interrupted; ignore that.',
      ),
      routeFor(input.first),
    ).catch((noticeError) => log.fail('job-ledger', noticeError, {
      step: 'terminal-persist-notice',
      messageId: input.first.messageId,
    }));
    return false;
  }
}

export async function persistJobTerminalAndNotify(input: {
  jobs: Pick<JobLedger, 'finish'>;
  messageIds: string[];
  state: Extract<JobState, 'completed' | 'failed' | 'interrupted'>;
  error?: string;
  first: Pick<QueuedMessage, 'chatId' | 'messageId' | 'threadId'>;
  channel: Pick<StreamingChannel, 'sendMarkdown'>;
  scope: string;
  notify: (scope: string, event: 'completed' | 'failed') => Promise<unknown>;
}): Promise<boolean> {
  const persisted = await persistJobTerminal(input);
  if (!persisted || input.state === 'interrupted') return persisted;
  await input.notify(input.scope, input.state);
  return true;
}

function taskFor(record: JobRecord): TaskContext {
  return { cwd: record.message.workspaceCwd, request: record.message.content };
}

function quoted(record: JobRecord): string {
  return oneLine(record.message.content);
}

/** Whether the agent had begun to work on the message. Naming a session or starting one comes before that. */
function underway({ checkpoint }: JobRecord): boolean {
  return checkpoint !== undefined && checkpoint.stage !== 'queued' && checkpoint.stage !== 'starting';
}

/** The work is not repeated by itself: it may already have pushed, sent or deleted something. */
function interruptedNotice(record: JobRecord): string {
  const project = projectName(taskFor(record));
  const resumable = underway(record);
  return bilingualMarkdown(
    [
      resumable
        ? `⚠️ **${project}** 有件事做到一半，机器人重启了，现在停着。`
        : `⚠️ **${project}** 有件事还没开始做，机器人就重启了。`,
      `要求是：“${quoted(record)}”`,
      resumable ? '要接着做，发「继续」。' : '还要做的话，请再发一次。',
    ].join('\n'),
    [
      resumable
        ? `⚠️ The bot restarted in the middle of a task in **${project}**, which is now stopped.`
        : `⚠️ The bot restarted before it began a task in **${project}**.`,
      `The request: “${quoted(record)}”`,
      resumable ? 'Send “continue” to go on.' : 'Send it again if you still want it.',
    ].join('\n'),
  );
}

function routeFor(message: { messageId: string; threadId?: string }): {
  replyTo: string;
  threadId?: string;
} {
  return {
    replyTo: message.messageId,
    ...(message.threadId ? { threadId: message.threadId } : {}),
  };
}
