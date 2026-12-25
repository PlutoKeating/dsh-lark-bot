import { randomUUID } from 'node:crypto';
import type {
  AgentAdapter,
  AgentRun,
  AgentRunOptions,
  NativeCommandResult,
  UserQuestionAnswer,
  UserQuestionRequest,
} from '../adapters/types.js';
import type { ActiveRunHandle, ActiveRuns } from '../bot/active-runs.js';
import { taskOf } from '../bot/running-tasks.js';
import { lastRemark, type TaskContext } from '../card/task-context.js';
import { ApprovalRegistry } from '../bot/approvals.js';
import type { DensityStore } from '../bot/density-store.js';
import type { RunPolicyStore } from '../bot/run-policy.js';
import type { QuestionRegistry } from '../bot/questions.js';
import type { PlanApprovalRegistry } from '../bot/plan-approvals.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { deniedNotice } from '../card/denied-notice.js';
import { renderApprovalCard } from '../card/approval-card.js';
import {
  approvalSettledText,
  questionSettledText,
  settleCard,
  type CardUpdater,
} from '../card/settled-card.js';
import { renderQuestionCard } from '../card/question-card.js';
import { log } from '../core/logger.js';
import type { SessionStore } from '../session/store.js';
import type { SessionArchive } from '../session/archive.js';
import type { RoleDefinition } from '../bot/role-store.js';
import type { WorkspaceStore } from '../workspace/store.js';
import { formatDuration, type ProcessOutcome } from '../card/process-card.js';
import { redactSecrets, truncateUtf8Safe } from '../config/security.js';
import type { StreamingChannel } from './types.js';
import type { ChatBubbles } from './chat-bubbles.js';
import { RunPresenter } from './run-presenter.js';
import type { ApprovalOutcome, ApprovalRequest } from '../adapters/types.js';
import type { QuestionCardInput } from '../card/question-card.js';
import type { SendOptions } from './send-options.js';
import type { PermissionPolicyStore } from '../bot/permission-policy-store.js';
import type { ExecutionMode } from '../bot/execution-mode-store.js';
import { renderChannelContext, type ChannelContext } from './channel-context.js';

export interface RunFlowInput {
  scope: string;
  chatId: string;
  messages: string[];
  adapter: AgentAdapter;
  sessions: SessionStore;
  archiver?: SessionArchive;
  role?: RoleDefinition;
  /** Live messages kept before overflow is archived; defaults to 40. */
  retention?: number;
  archiveMax?: number;
  archiveMaxAgeDays?: number;
  workspaces: WorkspaceStore;
  /** Workspace selected when the inbound batch was queued; immutable for this run. */
  workspaceCwd?: string;
  /** Where the session of this scope works; the project directory when omitted. */
  sessionDirectory?: (scope: string, project: string) => Promise<string>;
  activeRuns: ActiveRuns;
  runPolicies?: RunPolicyStore;
  /** Max concurrent runs allowed in the scope (queue enforces; guard is a fallback). */
  maxConcurrency?: number;
  approvals?: ApprovalRegistry;
  permissionPolicies?: PermissionPolicyStore;
  onApprovalWaiting?: (scope: string, toolName: string, task: TaskContext) => () => void;
  questions?: QuestionRegistry;
  plans?: PlanApprovalRegistry;
  densityStore?: DensityStore;
  /** Everyone whose messages the run works on; people who join in later are added. */
  speakers?: Set<string>;
  /** An agent in another conversation wrote the messages. */
  handedOver?: boolean;
  channel: StreamingChannel;
  /** Announces messages posted by other parts of the bridge in this chat. */
  chatBubbles?: ChatBubbles;
  defaultWorkspace: string;
  /** Provider route resolved from `model` (hot-switch support). */
  provider?: string;
  model?: string;
  /** Snapshotted when this run starts; later /mode changes affect only later runs. */
  executionMode?: ExecutionMode;
  stopGraceMs?: number;
  runTimeoutMs?: number;
  images?: string[];
  replyTo?: string;
  /** Optional per-scope final-answer batching/rate-limit seam. */
  deliverFinalReply?: (
    scope: string,
    chatId: string,
    markdown: string,
    options?: SendOptions,
  ) => Promise<void>;
  /** Silence before a process card appears for work that has shown nothing yet. */
  cardDelayMs?: number;
  /** Quote the user's message only on the first output (private chats). */
  quoteOnce?: boolean;
  /** Called once the run can be steered. */
  onStarted?: (run: ActiveRunHandle) => void;
  /** Visible member identity when the group uses member-isolated scopes. */
  scopeOwner?: string;
  /** Trusted peer identities available for an explicit lark_notify handoff. */
  collaborationPeers?: Array<{ name: string; openId: string; displayName?: string }>;
  /** Non-secret bridge metadata injected on every fresh and resumed turn. */
  channelContext?: ChannelContext;
  onCheckpoint?: (checkpoint: {
    runId: string;
    stage: 'starting' | 'thinking' | 'tool' | 'responding' | 'finalizing';
    detail?: string;
    nativeSessionId?: string;
  }) => void | Promise<void>;
}

export type RunBatchOutcome = 'completed' | 'failed' | 'interrupted';

export async function runAgentBatch(input: RunFlowInput): Promise<RunBatchOutcome> {
  try {
    return await runBatch(input);
  } catch (error) {
    // Nothing was shown yet: the workspace or the adapter could not start.
    log.fail('run-flow', error, { scope: input.scope });
    const reason = truncateUtf8Safe(redactSecrets(errorMessage(error)), 1_500);
    await input.channel.sendMarkdown(
      input.chatId,
      bilingualMarkdown(`⚠️ 任务没能启动：${reason}`, `⚠️ The task could not start: ${reason}`),
      input.replyTo ? { replyTo: input.replyTo } : {},
    );
    return 'failed';
  }
}

async function runBatch(input: RunFlowInput): Promise<RunBatchOutcome> {
  const replyOptions = input.replyTo ? { replyTo: input.replyTo } : {};

  // dsh may have started a turn of its own since the message left the queue.
  if (input.maxConcurrency !== undefined) {
    await input.activeRuns.whenBelow(input.scope, input.maxConcurrency);
  }

  const requestedCwd = input.workspaceCwd ??
    input.workspaces.cwdFor(input.scope) ?? input.defaultWorkspace;
  const activeInWorkspace = input.activeRuns.countWorkspace(input.scope, requestedCwd);
  const cwd = await input.sessionDirectory?.(input.scope, requestedCwd) ?? requestedCwd;
  // Only the first run in this scope+workspace resumes its native dsh session:
  // concurrent runs in the same workspace get fresh wire session ids, while a
  // sibling workspace may safely resume its own independent binding.
  const runtimeKey = `${input.scope}\0${requestedCwd ?? ''}`;
  const storedSessionId =
    activeInWorkspace === 0
      ? input.sessions.resumeFor(input.scope, requestedCwd)
      : undefined;
  const resuming =
    storedSessionId !== undefined &&
    input.adapter.resumeCapable === true &&
    (input.adapter.canResume?.({
      runtimeKey,
      cwd,
      sessionId: storedSessionId,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      model: input.model,
    }) ?? true);
  const sessionId = resuming ? storedSessionId : undefined;

  let result = await runAttempt(input, cwd, requestedCwd, sessionId, replyOptions);
  if (result.resumeFailed) {
    // The persisted dsh session cannot be continued. Its history is replayed
    // from the bridge's own transcript in a new session.
    await input.channel.sendMarkdown(input.chatId, bilingualMarkdown(
      'ℹ️ 之前的 dsh 会话无法继续，已带着聊天记录开了新会话。',
      'ℹ️ The previous dsh session could not be continued, so a new one was started with the chat history.',
    ), replyOptions);
    result = await runAttempt(input, cwd, requestedCwd, undefined, replyOptions);
  }
  return outcomeOf(result.outcome);
}

type RunOutcome = Exclude<ProcessOutcome, 'running'>;

interface RunResult {
  outcome: RunOutcome;
  /** A resumed session was refused before doing any work, so the turn can be retried. */
  resumeFailed: boolean;
}

async function runAttempt(
  input: RunFlowInput,
  cwd: string,
  workspaceCwd: string,
  sessionId: string | undefined,
  replyOptions: SendOptions,
): Promise<RunResult> {
  // A resumed dsh session already holds the conversation; every other run
  // replays the bridge's transcript.
  const history = sessionId !== undefined ? [] : input.sessions.historyFor(input.scope, workspaceCwd);
  const prompt = buildPrompt(history, input.messages, input.role, input.collaborationPeers, input.executionMode ?? 'balanced', input.channelContext);
  const runId = randomUUID();
  const run = input.adapter.run(runOptions(input, { runId, cwd, workspaceCwd, sessionId, prompt, replyOptions }));
  return followRun(input, run, { runId, workspaceCwd, sessionId, replyOptions });
}

/**
 * Run one of dsh's own slash commands in the session of this workspace. Undefined when there is no
 * session yet and the command does not start one.
 */
export async function runNativeCommand(
  input: RunFlowInput,
  line: string,
  create: boolean,
  onSession: (sessionId: string) => void,
): Promise<NativeCommandResult | undefined> {
  if (!input.adapter.nativeCommand) throw new Error('this runtime has no commands of its own');
  const workspaceCwd = input.workspaceCwd ?? input.workspaces.cwdFor(input.scope) ?? input.defaultWorkspace;
  const stored = input.sessions.resumeFor(input.scope, workspaceCwd);
  if (stored === undefined && !create) return undefined;
  const cwd = await input.sessionDirectory?.(input.scope, workspaceCwd) ?? workspaceCwd;
  const sessionId = stored ?? `session-${randomUUID().replaceAll('-', '')}`;
  // Before the command runs: the turns it starts find their conversation through this binding.
  if (stored === undefined) input.sessions.set(input.scope, sessionId, workspaceCwd);
  onSession(sessionId);
  const replyOptions = input.replyTo ? { replyTo: input.replyTo } : {};
  try {
    return await input.adapter.nativeCommand(
      { ...runOptions(input, { runId: randomUUID(), cwd, workspaceCwd, sessionId, prompt: '', replyOptions }), sessionId },
      line,
      stored === undefined,
    );
  } catch (error) {
    if (stored === undefined) input.sessions.clearSession(input.scope, workspaceCwd);
    throw error;
  }
}

function runOptions(
  input: RunFlowInput,
  { runId, cwd, workspaceCwd, sessionId, prompt, replyOptions }: {
    runId: string;
    cwd: string;
    workspaceCwd: string;
    sessionId: string | undefined;
    prompt: string;
    replyOptions: SendOptions;
  },
): AgentRunOptions {
  return {
    runId,
    runtimeKey: `${input.scope}\0${workspaceCwd}`,
    prompt,
    cwd,
    sessionId,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    model: input.model,
    images: input.images,
    stopGraceMs: input.stopGraceMs,
    bypassPermissions: () => input.permissionPolicies?.get(input.scope) === 'bypass',
    ...(input.replyTo
      ? {
          origin: {
            source: 'feishu' as const,
            messageId: input.replyTo,
            scope: input.scope,
            workspaceCwd,
          },
        }
      : {}),
    ...humanInputHandlers(input, runId, workspaceCwd, replyOptions),
  };
}

/** Show a turn that dsh started by itself, such as after a background job finished. */
export async function presentFollowUp(
  input: RunFlowInput,
  followUp: { run: AgentRun; sessionId: string; workspaceCwd: string },
): Promise<RunBatchOutcome> {
  const { outcome } = await followRun(input, followUp.run, {
    runId: followUp.run.runId,
    workspaceCwd: followUp.workspaceCwd,
    sessionId: followUp.sessionId,
    replyOptions: input.replyTo ? { replyTo: input.replyTo } : {},
  });
  return outcomeOf(outcome);
}

function humanInputHandlers(
  input: RunFlowInput,
  runId: string,
  workspaceCwd: string,
  sendOptions: SendOptions,
): Pick<AgentRunOptions, 'onApprovalRequest' | 'onUserQuestion'> {
  const task = (sessionId: string | undefined): TaskContext => {
    // A turn dsh starts by itself reuses these handlers under a run id of its own.
    const runs = input.activeRuns.list(input.scope);
    const run = runs.find((candidate) => candidate.runId === runId) ??
      runs.find((candidate) => sessionId !== undefined && candidate.sessionId?.() === sessionId);
    return run ? taskOf(run) : { cwd: workspaceCwd };
  };
  const shared = { channel: input.channel, chatId: input.chatId, scope: input.scope, task, ownerSessionId: runId, sendOptions };
  return {
    ...(input.approvals
      ? {
          onApprovalRequest: approvalHandlerFor({
            ...shared,
            approvals: input.approvals,
            ...(input.permissionPolicies ? { permissionPolicies: input.permissionPolicies } : {}),
            ...(input.onApprovalWaiting ? { onApprovalWaiting: input.onApprovalWaiting } : {}),
          }),
        }
      : {}),
    ...(input.questions
      ? { onUserQuestion: (request) => answerUserQuestions({ ...shared, questions: input.questions }, request) }
      : {}),
  };
}

async function answerUserQuestions(
  input: Parameters<typeof questionHandlerFor>[0] & { task: (sessionId: string | undefined) => TaskContext },
  request: UserQuestionRequest,
): Promise<UserQuestionAnswer[] | undefined> {
  const ask = questionHandlerFor(input);
  // dsh's own question tool has no field for it; what the agent wrote before asking is the background.
  const task = input.task(request.sessionId);
  const background = lastRemark(task);
  const answers: UserQuestionAnswer[] = [];
  for (const question of request.questions) {
    const labels = question.options.map((option) => option.label);
    const details = question.options
      .filter((option) => option.description)
      .map((option) => `- **${option.label}**：${option.description!}`);
    const reply = await ask({
      id: question.id,
      task,
      ...(background === undefined ? {} : { background }),
      kind: labels.length === 0 ? 'text' : question.multiSelect ? 'multi' : 'single',
      question: [question.question, ...details].join('\n'),
      ...(labels.length === 0 ? {} : { options: labels }),
    }, request.signal);
    if (reply === undefined) return undefined;
    const given = Array.isArray(reply) ? reply : [reply];
    const custom = given.filter((answer) => !labels.includes(answer)).join('\n');
    answers.push({
      id: question.id,
      selected: given.filter((answer) => labels.includes(answer)),
      ...(custom ? { custom } : {}),
    });
  }
  return answers;
}

async function followRun(
  input: RunFlowInput,
  run: AgentRun,
  options: { runId: string; workspaceCwd: string; sessionId: string | undefined; replyOptions: SendOptions },
): Promise<RunResult> {
  const { runId, workspaceCwd, replyOptions } = options;
  const userMessages = [...input.messages];
  let activeSessionId = options.sessionId;
  let activeModel = modelRoute(input.provider, input.model);
  const generation = input.sessions.generation(input.scope, workspaceCwd);
  /** A conversation the user cleared during the run must not come back. */
  const cleared = (): boolean => input.sessions.generation(input.scope, workspaceCwd) !== generation;
  let resumeRejected = false;
  let outcome: RunOutcome = 'done';
  let failure: string | undefined;

  const project = input.workspaces.projectIn(workspaceCwd)?.name;
  const handle: ActiveRunHandle = {
    runId,
    workspaceCwd,
    ...(project === undefined ? {} : { project }),
    ...(input.messages[0]
      ? { request: input.messages[0] }
      : options.sessionId === undefined ? {} : input.activeRuns.lastTask(options.sessionId)),
    lastSaid: () => presenter.lastSaid,
    sessionId: () => activeSessionId,
    stop: run.stop,
    ...(input.speakers ? { speakers: input.speakers } : {}),
    ...(input.handedOver ? { handedOver: true } : {}),
    ...(run.steer ? { steer: run.steer } : {}),
  };
  input.activeRuns.set(input.scope, handle);
  input.onStarted?.(handle);
  const presenter = new RunPresenter({
    channel: input.channel,
    chatId: input.chatId,
    scope: input.scope,
    runId,
    density: () => input.densityStore?.get(input.scope) ?? 'standard',
    sendOptions: replyOptions,
    ...(input.quoteOnce ? { quoteOnce: true } : {}),
    ...(input.scopeOwner ? { owner: input.scopeOwner } : {}),
    ...(input.cardDelayMs === undefined ? {} : { cardDelayMs: input.cardDelayMs }),
    ...(input.deliverFinalReply
      ? {
          deliverFinal: (markdown, sendOptions) =>
            input.deliverFinalReply!(input.scope, input.chatId, markdown, sendOptions),
        }
      : {}),
  });
  const stopWatchingChat = input.chatBubbles?.onBubble(input.chatId, () => presenter.covered());

  let checkpointKey = '';
  const checkpoint = async (
    stage: 'starting' | 'thinking' | 'tool' | 'responding' | 'finalizing',
    detail?: string,
  ): Promise<void> => {
    const key = `${stage}:${detail ?? ''}:${activeSessionId ?? ''}`;
    if (key === checkpointKey) return;
    checkpointKey = key;
    try {
      await input.onCheckpoint?.({
        runId,
        stage,
        ...(detail ? { detail } : {}),
        ...(activeSessionId ? { nativeSessionId: activeSessionId } : {}),
      });
    } catch (error) {
      // The ledger observes runs; a failed write must not end a live one.
      log.warn('run-flow', 'checkpoint-failed', { scope: input.scope, runId, stage, error });
    }
  };

  const waitingForHuman = (): boolean =>
    [runId, activeSessionId].some((owner) => owner !== undefined && Boolean(
      input.approvals?.pendingCount(input.scope, owner) ||
      input.questions?.pendingCount(input.scope, owner) ||
      input.plans?.pendingCount(input.scope, owner),
    ));
  const timeoutMs = (): number => input.runPolicies?.get(input.scope) ?? input.runTimeoutMs ?? 0;
  const watchdog = new IdleWatchdog(timeoutMs, waitingForHuman);
  const rearm = (owner: string | undefined): void => {
    if (owner === runId || owner === activeSessionId) watchdog.touch();
  };
  const unsubscribe = [
    input.questions?.onSettled(input.scope, rearm),
    input.plans?.onSettled(input.scope, rearm),
    input.approvals?.onSettled(input.scope, rearm),
  ];

  const consume = async (): Promise<void> => {
    for await (const event of run.events) {
      if (watchdog.expired) return;
      watchdog.touch();
      if (event.type === 'system' && event.sessionId) {
        activeSessionId = event.sessionId;
        activeModel = modelRoute(input.provider, event.model ?? input.model);
        if (!cleared()) input.sessions.set(input.scope, event.sessionId, workspaceCwd);
        await checkpoint('starting');
        continue;
      }
      if (event.type === 'done') {
        outcome = event.terminationReason === 'interrupted'
          ? 'interrupted'
          : event.terminationReason === 'timeout' ? 'idle_timeout' : 'done';
        return;
      }
      if (event.type === 'error') {
        outcome = event.terminationReason === 'interrupted'
          ? 'interrupted'
          : event.terminationReason === 'timeout' ? 'idle_timeout' : 'error';
        failure = event.message;
        resumeRejected = event.resumeRejected === true;
        return;
      }
      if (event.type === 'steered') {
        userMessages.push(event.text);
        handle.addition = event.text;
        // It may have changed the task; until the agent says so again, quote the people.
        delete handle.doing;
      }
      if (event.type === 'thinking') await checkpoint('thinking');
      if (event.type === 'text' || event.type === 'final_text') await checkpoint('responding');
      if (event.type === 'tool_use') {
        await checkpoint('tool', event.name);
        if (activeSessionId !== undefined) {
          input.approvals?.recordToolCall(activeSessionId, event.id, event.input);
        }
      }
      if (event.type === 'usage' && !cleared()) {
        const { type: _type, ...usage } = event;
        input.sessions.recordUsage(input.scope, workspaceCwd, usage);
      }
      if (event.type === 'model') activeModel = modelRoute(event.provider, event.model);
      if (event.type === 'context_usage' && activeSessionId !== undefined && activeModel !== undefined && !cleared()) {
        input.sessions.recordContextUsage(input.scope, workspaceCwd, {
          usedTokens: event.usedTokens,
          contextWindow: event.contextWindow,
          sessionId: activeSessionId,
          model: activeModel,
        });
      }
      presenter.handle(event);
    }
  };

  try {
    await checkpoint('starting');
    try {
      await Promise.race([consume(), watchdog.expiry]);
    } catch (error) {
      outcome = 'error';
      failure = errorMessage(error);
    }
    if (watchdog.expired) {
      outcome = 'idle_timeout';
      void run.stop();
    }
    if (resumeRejected) {
      log.warn('run-flow', 'resume-rejected', { scope: input.scope, sessionId: activeSessionId, failure });
      if (!cleared()) input.sessions.clearSession(input.scope, workspaceCwd);
      await presenter.discard();
      return { outcome: 'error', resumeFailed: true };
    }
    const ended = watchdog.expired ? 'failed' : outcomeOf(outcome);
    if (ended !== 'interrupted') handle.outcome = ended;
    if (outcome === 'error') log.fail('run-flow', new Error(failure ?? 'run failed'), { scope: input.scope, runId });
    await checkpoint('finalizing');
    await presenter.finish(outcome, outcome === 'idle_timeout'
      ? formatDuration(timeoutMs())
      : failure === undefined ? undefined : truncateUtf8Safe(redactSecrets(failure), 1_500));
    if (!cleared()) input.sessions.recordExchange(
      input.scope,
      workspaceCwd,
      userMessages,
      presenter.messages.join('\n\n'),
      {
        ...(input.retention === undefined ? {} : { retention: input.retention }),
        ...(input.archiver
          ? {
              onArchive: (overflow) =>
                input.archiver!.archive({
                  scope: input.scope,
                  cwd: workspaceCwd,
                  messages: overflow,
                  source: 'retention',
                }).then(() => pruneArchives(input, workspaceCwd)),
            }
          : {}),
      },
    );
    return { outcome, resumeFailed: false };
  } finally {
    watchdog.stop();
    stopWatchingChat?.();
    for (const off of unsubscribe) off?.();
    if (activeSessionId !== undefined) input.activeRuns.rememberTask(activeSessionId, handle);
    input.activeRuns.delete(input.scope, runId);
    for (const owner of [runId, activeSessionId]) {
      if (owner === undefined) continue;
      input.approvals?.settleSession(input.scope, owner, 'cancelled');
      input.questions?.settleSession(input.scope, owner);
      input.plans?.settleSession(input.scope, owner);
    }
    if (activeSessionId !== undefined) input.approvals?.clearToolCalls(activeSessionId);
  }
}

/** Expires after a stretch without agent events, except while a person has to decide something. */
export class IdleWatchdog {
  expired = false;
  readonly expiry: Promise<void>;
  private resolve!: () => void;
  private timer: NodeJS.Timeout | undefined;
  private lastActivityMs = Date.now();

  constructor(
    private readonly timeoutMs: () => number,
    private readonly waitingForHuman: () => boolean = () => false,
  ) {
    this.expiry = new Promise((resolve) => { this.resolve = resolve; });
    this.check();
  }

  touch(): void {
    this.lastActivityMs = Date.now();
    if (!this.expired) this.check();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Looks again at least once a minute, so a changed timeout also reaches a task that has gone quiet. */
  private check(): void {
    clearTimeout(this.timer);
    if (this.waitingForHuman()) this.lastActivityMs = Date.now();
    const timeoutMs = this.timeoutMs();
    const remainingMs = timeoutMs > 0 ? this.lastActivityMs + timeoutMs - Date.now() : Infinity;
    if (remainingMs <= 0) {
      this.expired = true;
      this.resolve();
      return;
    }
    this.timer = setTimeout(() => { this.check(); }, Math.min(remainingMs, 60_000));
  }
}

function outcomeOf(outcome: RunOutcome): RunBatchOutcome {
  if (outcome === 'done') return 'completed';
  return outcome === 'error' ? 'failed' : 'interrupted';
}

function modelRoute(provider: string | undefined, model: string | undefined): string | undefined {
  if (model === undefined) return undefined;
  return provider === undefined ? model : `${provider}/${model}`;
}

async function pruneArchives(input: RunFlowInput, workspaceCwd: string): Promise<void> {
  if (!input.archiver) return;
  await input.archiver.prune({
    scope: input.scope,
    cwd: workspaceCwd,
    ...(input.archiveMax !== undefined && input.archiveMax > 0
      ? { maxArchives: input.archiveMax }
      : {}),
    ...(input.archiveMaxAgeDays !== undefined && input.archiveMaxAgeDays > 0
      ? { maxAgeMs: input.archiveMaxAgeDays * 24 * 60 * 60 * 1000 }
      : {}),
  });
}

/** Build the per-run approval handler wiring runtime requests to approval cards. */
export function approvalHandlerFor(
  input: {
    approvals: ApprovalRegistry | undefined;
    channel: {
      sendCard: (
        chatId: string,
        card: object,
        options?: SendOptions,
      ) => Promise<string | undefined>;
      sendMarkdown: (
        chatId: string,
        markdown: string,
        options?: SendOptions,
      ) => Promise<void>;
    } & CardUpdater;
    chatId: string;
    scope: string;
    task: (sessionId: string | undefined) => TaskContext;
    ownerSessionId?: string;
    sendOptions?: SendOptions;
    permissionPolicies?: PermissionPolicyStore;
    onApprovalWaiting?: (scope: string, toolName: string, task: TaskContext) => () => void;
  },
): (request: ApprovalRequest) => Promise<ApprovalOutcome> {
  return async (request) => {
    const policy = input.permissionPolicies?.get(input.scope) ?? 'ask';
    if (policy === 'allow' || policy === 'bypass') return 'allowed-once';
    if (policy === 'deny') {
      try {
        await input.channel.sendMarkdown(
          input.chatId,
          deniedNotice(input.task(request.sessionId), request.toolName, request.toolInput),
          input.sendOptions,
        );
      } catch (error) {
        log.warn('approval-policy', 'deny-notice-failed', { scope: input.scope, error });
      }
      return 'rejected';
    }
    if (!input.approvals) return 'cancelled';
    const task = input.task(request.sessionId);
    const cardRequest: ApprovalRequest = {
      ...request,
      id: `approval-${randomUUID().replaceAll('-', '')}`,
      callId: request.callId ?? request.id,
    };
    const promise = input.approvals.register(input.scope, cardRequest, input.ownerSessionId);
    let messageId: string | undefined;
    try {
      messageId = await input.channel.sendCard(
        input.chatId,
        renderApprovalCard({
          id: cardRequest.id,
          task,
          toolName: cardRequest.toolName,
          reason: cardRequest.reason,
          ...(cardRequest.toolInput === undefined ? {} : { toolInput: cardRequest.toolInput }),
          options: cardRequest.options,
          actionScope: input.scope,
        }),
        input.sendOptions,
      );
    } catch (error) {
      log.fail('approval-card', error, { scope: input.scope });
      input.approvals.cancel(input.scope, cardRequest.id);
      return 'cancelled';
    }
    const cancelReminder = input.onApprovalWaiting?.(input.scope, cardRequest.toolName, task);
    let outcome: ApprovalOutcome;
    try {
      outcome = await promise;
    } finally {
      cancelReminder?.();
    }
    await settleCard(input.channel, messageId, approvalSettledText(request.toolName, request.toolInput, outcome));
    return outcome;
  };
}

/** Build the per-run question handler wiring `/ask` cards back to sessions. */
export function questionHandlerFor(
  input: {
    questions: QuestionRegistry | undefined;
    channel: {
      sendCard: (
        chatId: string,
        card: object,
        options?: SendOptions,
      ) => Promise<string | undefined>;
    } & CardUpdater;
    chatId: string;
    scope: string;
    ownerSessionId?: string;
    sendOptions?: SendOptions;
  },
): (question: QuestionCardInput, signal?: AbortSignal) => Promise<string | string[] | undefined> {
  return async (question, signal) => {
    if (!input.questions) return undefined;
    const { id, promise } = input.questions.register(input.scope, {
      kind: question.kind,
      question: question.question,
      ...(question.options === undefined ? {} : { options: question.options }),
      ...(question.placeholder === undefined ? {} : { placeholder: question.placeholder }),
    }, input.ownerSessionId);
    let messageId: string | undefined;
    try {
      messageId = await input.channel.sendCard(
        input.chatId,
        renderQuestionCard({ ...question, id, actionScope: input.scope }),
        input.sendOptions,
      );
      if (messageId) input.questions.bindMessage(input.scope, id, messageId);
    } catch (error) {
      log.fail('question-card', error, { scope: input.scope });
      input.questions.cancel(input.scope, id);
      return undefined;
    }
    signal?.addEventListener('abort', () => input.questions!.cancel(input.scope, id), { once: true });
    const answer = await promise;
    await settleCard(input.channel, messageId, questionSettledText(question.question, answer));
    return answer;
  };
}

function buildPrompt(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  messages: string[],
  role: RoleDefinition | undefined,
  collaborationPeers: RunFlowInput['collaborationPeers'],
  executionMode: ExecutionMode,
  channelContext?: ChannelContext,
): string {
  const rolePreamble = role ? renderRolePreamble(role) : undefined;
  const collaborationPreamble = renderCollaborationPreamble(collaborationPeers);
  const executionPreamble = renderExecutionModePreamble(executionMode);
  const userText = messages.join('\n\n');

  const transcript = history
    .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content}`)
    .join('\n\n');

  const parts: string[] = [];
  if (channelContext) parts.push(renderChannelContext(channelContext), '');
  parts.push(executionPreamble, '');
  if (rolePreamble) parts.push(rolePreamble, '');
  if (collaborationPreamble) parts.push(collaborationPreamble, '');
  if (history.length > 0) {
    parts.push('Continue the conversation using the history below.', '', transcript, '');
  }
  parts.push(`Current user message:\n${userText}`);
  return parts.join('\n');
}

export function renderExecutionModePreamble(mode: ExecutionMode): string {
  const guidance = mode === 'quick'
    ? 'Answer directly with only the necessary investigation and verification. Prefer the shortest reliable path.'
    : mode === 'deep'
      ? 'Investigate thoroughly and verify assumptions and results. Use additional checks when they materially reduce uncertainty.'
      : 'Balance speed with reasonable investigation and verification. Use the normal reliable workflow for the task.';
  return [
    `[Execution mode: ${mode}]`,
    guidance,
    'The mode changes neither the permission rules nor the scope the user asked for.',
  ].join('\n');
}

function renderCollaborationPreamble(
  peers: RunFlowInput['collaborationPeers'],
): string | undefined {
  if (!peers || peers.length === 0) return undefined;
  return [
    '[Trusted bot collaboration peers]',
    ...peers.map((peer) =>
      `- ${peer.name}${peer.displayName ? ` (${peer.displayName})` : ''}: open_id=${peer.openId}`
    ),
    'When the user or your assigned workflow requests a handoff, call lark_notify for the current chat/scope, include a concise result/next-step summary, and pass exactly one listed open_id in mention_user_ids. Never guess an identity or start an unrequested bot loop.',
  ].join('\n');
}

export function renderRolePreamble(role: RoleDefinition): string {
  const lines = [
    `[Role instructions]`,
    `Role: ${role.name} (${role.id})`,
    `Persona: ${role.persona}`,
  ];
  if (role.model) lines.push(`Model preference: ${role.model}`);
  if (role.tools) lines.push(`Tools guidance: ${role.tools}`);
  if (role.agentsMd) {
    lines.push('', 'Role rules (AGENTS.md):', role.agentsMd);
  }
  lines.push(
    '',
    'Stay in this role for the whole turn unless the user explicitly changes it.',
  );
  return lines.join('\n');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
