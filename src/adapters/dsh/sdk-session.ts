import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type {
  HarnessClient,
  HarnessNotification,
  SdkPromptContentBlock,
} from '@deepseek-ai/dsh-sdk-client';
import type { SessionQueryResult } from '@deepseek-ai/dsh-sdk-protocol';
import { detectImageType } from '../../media/image-file.js';
import type {
  AgentEvent,
  AgentRun,
  AgentRunOptions,
  ApprovalOutcome,
  NativeCommandResult,
  SteerInput,
  SteerReceipt,
  UserQuestion,
  UserQuestionAnswer,
} from '../types.js';
import { EventChannel } from './event-channel.js';
import {
  LARK_ASSISTANT_STREAM,
  LARK_INTERRUPT,
  LARK_MODEL,
  LARK_MODELS,
  LARK_PAUSE_GOAL,
  LARK_PERMISSION,
  LARK_STEER,
  LARK_WITHDRAW,
  type LarkInterruptResult,
  type LarkModelResult,
  type LarkModelsRequest,
  type LarkModelsResult,
  type LarkPauseGoalResult,
  type LarkSteerResult,
} from './sdk-extension.js';
import { SdkEventTranslator } from './sdk-translate.js';

export interface ModelRoute {
  provider: string;
  model: string;
}

/**
 * dsh registers some provider routes shortly after its JSON-RPC server starts,
 * so an early handshake can fail for a provider that is configured correctly.
 */
const RETRYABLE_INIT_ERROR = /no adapter registered for provider/i;
const INIT_RETRY_ATTEMPTS = 6;
const INIT_RETRY_DELAY_MS = 250;
const INTERRUPT_TIMEOUT_MS = 5_000;

type SessionNotice = HarnessNotification & { params: { sessionId: string } };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function contentBlocks(
  prompt: string,
  images: readonly string[] | undefined,
): Promise<SdkPromptContentBlock[]> {
  const encoded = await Promise.all((images ?? []).map(async (path) => {
    const [{ mediaType }, data] = await Promise.all([detectImageType(path), readFile(path)]);
    return {
      type: 'image',
      data: data.toString('base64'),
      mimeType: mediaType,
      name: basename(path),
    } as SdkPromptContentBlock;
  }));
  return [{ type: 'text', text: prompt }, ...encoded];
}

/** Handshake that outlasts late provider registration on the same process. */
export async function initializeRuntime(
  client: HarnessClient,
  params: Parameters<HarnessClient['initialize']>[0],
): Promise<Awaited<ReturnType<HarnessClient['initialize']>>> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await client.initialize(params);
    } catch (error) {
      if (attempt >= INIT_RETRY_ATTEMPTS || !RETRYABLE_INIT_ERROR.test(errorMessage(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, INIT_RETRY_DELAY_MS * attempt));
    }
  }
}

function sameRoute(left: ModelRoute, right: ModelRoute): boolean {
  return left.provider === right.provider && left.model === right.model;
}

interface PendingSteer {
  text: string;
  settle(outcome: 'inserted' | 'dropped'): void;
}

/** One contiguous busy interval of one dsh session, shown to the user as one run. */
class SessionActivity {
  readonly events = new EventChannel<AgentEvent>();
  readonly settled: Promise<void>;
  readonly options: AgentRunOptions | undefined;
  stopRequested = false;
  /** Set once the prompt reached the runtime; steering and stopping wait for it. */
  started: Promise<unknown> = Promise.resolve();
  private readonly translator = new SdkEventTranslator();
  private readonly steers = new Map<string, PendingSteer>();
  private sawRunning = false;
  private ended = false;
  private resolveSettled!: () => void;

  constructor(
    readonly sessionId: string,
    where: { cwd: string; model: string },
    options: AgentRunOptions | undefined,
    /** Takes an undelivered message out of dsh so that it can be sent again. */
    private readonly withdraw: (messageId: string) => Promise<unknown>,
  ) {
    this.options = options;
    this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
    this.events.push({ type: 'system', sessionId, cwd: where.cwd, model: where.model });
  }

  get active(): boolean {
    return !this.ended;
  }

  accept(notification: SessionNotice): void {
    if (notification.method === 'session.status') {
      if (notification.params.status === 'running') this.sawRunning = true;
      else if (this.sawRunning) this.finish();
      return;
    }
    for (const event of this.translator.translate(notification)) this.events.push(event);
    this.settleDelivered();
  }

  childActivity(): void {
    this.events.push({ type: 'activity' });
  }

  addSteer(messageId: string, text: string): SteerReceipt {
    let settle!: PendingSteer['settle'];
    const settled = new Promise<'inserted' | 'dropped'>((resolve) => { settle = resolve; });
    if (this.ended) settle(this.translator.deliveredMessages.has(messageId) ? 'inserted' : 'dropped');
    else {
      this.steers.set(messageId, { text, settle });
      this.settleDelivered();
    }
    return { settled };
  }

  finish(): void {
    const outcome = this.translator.outcome;
    if (this.stopRequested || outcome?.kind === 'interrupted') this.complete('interrupted');
    else if (outcome?.kind === 'error') this.fail(outcome.message);
    else if (outcome === undefined) this.fail('dsh became idle without finishing a turn');
    else this.complete('normal');
  }

  complete(terminationReason: 'normal' | 'interrupted'): void {
    this.end({ type: 'done', sessionId: this.sessionId, terminationReason });
  }

  fail(message: string): void {
    if (this.stopRequested) this.complete('interrupted');
    else this.end({ type: 'error', message, terminationReason: 'failed' });
  }

  rejectResume(message: string): void {
    if (this.stopRequested) this.complete('interrupted');
    else this.end({ type: 'error', message, terminationReason: 'failed', resumeRejected: true });
  }

  private end(event: AgentEvent): void {
    if (this.ended) return;
    this.ended = true;
    this.events.push(event);
    this.events.close();
    for (const [id, steer] of this.steers) {
      void this.withdraw(id).catch(() => undefined).then(() => steer.settle('dropped'));
    }
    this.steers.clear();
    this.resolveSettled();
  }

  private settleDelivered(): void {
    for (const [id, steer] of this.steers) {
      if (!this.translator.deliveredMessages.has(id)) continue;
      this.steers.delete(id);
      this.events.push({ type: 'steered', text: steer.text });
      steer.settle('inserted');
    }
  }
}

export interface SdkRuntimeOptions {
  client: HarnessClient;
  cwd: string;
  route: ModelRoute;
  maxTokens?: number;
  /** Whether the process runs the bridge's own SDK server; the safe profile runs the official one. */
  bridgeServer: boolean;
  revision: string;
  /** Runs before the process starts, e.g. to let a replaced one release its sessions. */
  prepare(): Promise<void>;
  onFollowUp(sessionId: string, run: AgentRun): void;
}

/**
 * One dsh SDK process and the sessions opened in it. Turns are steered and
 * cancelled per session, so stopping a task keeps the process, its context and
 * its sibling sessions alive.
 */
export class SdkRuntime {
  readonly cwd: string;
  readonly route: ModelRoute;
  readonly revision: string;
  /** True once the process can no longer serve requests. */
  dead = false;
  private started = false;
  private readonly client: HarnessClient;
  private readonly opened = new Set<string>();
  private readonly activities = new Map<string, SessionActivity>();
  private readonly lastOptions = new Map<string, AgentRunOptions>();
  private readonly parents = new Map<string, string>();
  /** Sessions moved off this process's own route in the middle of a turn. */
  private readonly moved = new Map<string, ModelRoute>();
  private readonly resuming = new Map<string, Promise<unknown>>();
  /** Slash commands of dsh that have not answered yet. */
  private readonly commands = new Set<Promise<unknown>>();
  private ready: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly options: SdkRuntimeOptions) {
    this.client = options.client;
    this.cwd = options.cwd;
    this.route = options.route;
    this.revision = options.revision;
  }

  get busy(): boolean {
    return this.activities.size > 0 || this.commands.size > 0;
  }

  isActive(sessionId: string): boolean {
    return this.activities.has(sessionId);
  }

  run(options: AgentRunOptions): AgentRun {
    const fresh = options.sessionId === undefined;
    const sessionId = options.sessionId ?? `session-${randomUUID().replaceAll('-', '')}`;
    const activity = new SessionActivity(
      sessionId,
      { cwd: this.cwd, model: this.route.model },
      options,
      (messageId) => this.withdraw(sessionId, messageId),
    );
    this.track(activity);
    this.lastOptions.set(sessionId, options);
    activity.started = this.start(activity, options, fresh)
      .catch((error: unknown) => activity.fail(errorMessage(error)));
    return this.handleFor(options.runId, activity);
  }

  close(): Promise<void> {
    this.dead = true;
    this.closing ??= this.client.close().catch(() => undefined);
    return this.closing;
  }

  owns(sessionId: string): boolean {
    return this.opened.has(this.rootOf(sessionId));
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all([...this.opened].map((sessionId) => this.applyPermissions(sessionId)));
  }

  private async applyPermissions(sessionId: string): Promise<void> {
    if (!this.options.bridgeServer) return;
    const bypass = this.lastOptions.get(sessionId)?.bypassPermissions?.() === true;
    await this.client.request(LARK_PERMISSION, { sessionId, bypass });
  }

  async selectModel(sessionId: string, route: ModelRoute): Promise<boolean> {
    const current = this.moved.get(sessionId) ?? this.route;
    if (!this.options.bridgeServer || !this.opened.has(sessionId) || sameRoute(current, route)) return false;
    const { selected } = await this.client.request(LARK_MODEL, { sessionId, ...route }) as LarkModelResult;
    if (!selected) return false;
    if (sameRoute(route, this.route)) this.moved.delete(sessionId);
    else this.moved.set(sessionId, route);
    this.activities.get(sessionId)?.events.push({ type: 'model', ...route });
    return true;
  }

  /** Whether the process finished starting and still runs. */
  get serving(): boolean {
    return this.started && !this.dead;
  }

  async listModels(request: LarkModelsRequest): Promise<LarkModelsResult> {
    return await this.client.request(LARK_MODELS, { ...request }) as LarkModelsResult;
  }

  /** How many of the matching sessions had a goal in progress. */
  async pauseGoals(matches: (sessionId: string) => boolean): Promise<number> {
    if (!this.options.bridgeServer) return 0;
    const results = await Promise.all([...this.opened].filter(matches).map((sessionId) =>
      this.client.request(LARK_PAUSE_GOAL, { sessionId }) as Promise<LarkPauseGoalResult>));
    return results.filter(({ paused }) => paused).length;
  }

  async command(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult> {
    const work = this.runCommand(options, line, fresh);
    this.commands.add(work);
    try {
      return await work;
    } finally {
      this.commands.delete(work);
    }
  }

  private async runCommand(
    options: AgentRunOptions & { sessionId: string },
    line: string,
    fresh: boolean,
  ): Promise<NativeCommandResult> {
    const { sessionId } = options;
    this.lastOptions.set(sessionId, options);
    await this.ensureReady();
    await this.open(sessionId, fresh);
    await this.applyPermissions(sessionId);
    if (!this.isActive(sessionId)) await this.selectModel(sessionId, this.route);
    const result = await this.client.request('session/query', {
      sessionId, contentBlocks: [{ type: 'text', text: line }],
    }) as SessionQueryResult;
    if (result.kind !== 'command') throw new Error(`this dsh version has no ${line.split(' ')[0]!} command`);
    const { kind, text } = result.execution.result;
    return { kind, text: text ?? '' };
  }

  /** A command and a message can need the same session at once; dsh resumes it only one time. */
  private async open(sessionId: string, fresh: boolean): Promise<void> {
    if (this.opened.has(sessionId)) return;
    if (!fresh) {
      const resuming = this.resuming.get(sessionId) ?? this.client.resumeSession(sessionId)
        .finally(() => this.resuming.delete(sessionId));
      this.resuming.set(sessionId, resuming);
      await resuming;
    }
    this.opened.add(sessionId);
  }

  private async withdraw(sessionId: string, messageId: string): Promise<void> {
    await this.client.request(LARK_WITHDRAW, { sessionId, messageId });
  }

  whenIdle(): Promise<unknown> {
    return Promise.allSettled([...this.commands, ...[...this.activities.values()].map((activity) => activity.settled)]);
  }

  private async start(
    activity: SessionActivity,
    options: AgentRunOptions,
    fresh: boolean,
  ): Promise<void> {
    const blocks = await contentBlocks(options.prompt, options.images);
    await this.ensureReady();
    if (activity.stopRequested) return activity.complete('interrupted');
    try {
      await this.open(activity.sessionId, fresh);
    } catch (error) {
      return activity.rejectResume(errorMessage(error));
    }
    await this.applyPermissions(activity.sessionId);
    await this.selectModel(activity.sessionId, this.route);
    if (activity.stopRequested) return activity.complete('interrupted');
    await this.client.prompt(activity.sessionId, blocks);
  }

  private ensureReady(): Promise<void> {
    this.ready ??= (async () => {
      await this.options.prepare();
      const subscription = this.client.subscribe();
      this.client.start();
      this.client.onRequest((method, params) => this.answerRequest(method, params));
      void this.pump(subscription);
      await initializeRuntime(this.client, {
        cwd: this.cwd,
        provider: this.route.provider,
        model: this.route.model,
        approvalRequests: true,
        capabilities: { userQuestions: true },
        ...(this.options.maxTokens === undefined ? {} : { maxTokens: this.options.maxTokens }),
      });
      this.started = true;
    })().catch(async (error: unknown) => {
      // Closing ends the notification stream, which would report only the exit.
      for (const activity of this.activities.values()) activity.fail(errorMessage(error));
      await this.close();
      throw error;
    });
    return this.ready;
  }

  private async pump(subscription: AsyncIterable<HarnessNotification>): Promise<void> {
    try {
      for await (const notification of subscription) this.dispatch(notification);
    } catch (error) {
      this.dead = true;
      for (const activity of this.activities.values()) activity.fail(errorMessage(error));
    }
  }

  private dispatch(notification: HarnessNotification): void {
    const { params } = notification;
    if (notification.method === 'subagent.started') {
      this.parents.set(String(params.childSessionId), String(params.parentSessionId));
      return;
    }
    if (typeof params.sessionId !== 'string') return;
    const root = this.rootOf(params.sessionId);
    if (root !== params.sessionId) {
      if (notification.method !== LARK_ASSISTANT_STREAM) this.activities.get(root)?.childActivity();
      return;
    }
    let activity = this.activities.get(root);
    if (
      activity === undefined &&
      notification.method === 'session.status' &&
      params.status === 'running' &&
      this.opened.has(root)
    ) {
      activity = new SessionActivity(
        root,
        { cwd: this.cwd, model: (this.moved.get(root) ?? this.route).model },
        this.lastOptions.get(root),
        (messageId) => this.withdraw(root, messageId),
      );
      this.track(activity);
      this.options.onFollowUp(root, this.handleFor(randomUUID(), activity));
    }
    activity?.accept(notification as SessionNotice);
  }

  private track(activity: SessionActivity): void {
    this.activities.set(activity.sessionId, activity);
    void activity.settled.then(() => {
      if (this.activities.get(activity.sessionId) === activity) {
        this.activities.delete(activity.sessionId);
      }
    });
  }

  rootOf(sessionId: string): string {
    let current = sessionId;
    for (let parent = this.parents.get(current); parent !== undefined; parent = this.parents.get(current)) {
      current = parent;
    }
    return current;
  }

  private handleFor(runId: string, activity: SessionActivity): AgentRun {
    return {
      runId,
      events: activity.events,
      steer: (input) => this.steer(activity, input),
      stop: () => this.stop(activity),
      waitForExit: (timeoutMs) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs > 0 ? timeoutMs : 5_000);
        void activity.settled.then(() => {
          clearTimeout(timer);
          resolve(true);
        });
      }),
    };
  }

  private async steer(
    activity: SessionActivity,
    input: SteerInput,
  ): Promise<SteerReceipt | undefined> {
    await activity.started;
    if (!activity.active || activity.stopRequested) return undefined;
    let result: LarkSteerResult;
    try {
      result = await this.client.request(LARK_STEER, {
        sessionId: activity.sessionId,
        contentBlocks: await contentBlocks(input.prompt, input.images),
      }) as LarkSteerResult;
    } catch {
      // The process died or this dsh runs without the bridge extension: the
      // caller keeps the message and starts a normal run with it.
      return undefined;
    }
    return result.accepted && result.messageId !== undefined
      ? activity.addSteer(result.messageId, input.display)
      : undefined;
  }

  private async stop(activity: SessionActivity): Promise<void> {
    if (!activity.active) return;
    activity.stopRequested = true;
    if (this.opened.has(activity.sessionId)) {
      try {
        await activity.started;
        const result = await this.client.request(
          LARK_INTERRUPT,
          { sessionId: activity.sessionId },
          INTERRUPT_TIMEOUT_MS,
        ) as LarkInterruptResult;
        if (!result.interrupted) activity.complete('interrupted');
        const settled = await Promise.race([
          activity.settled.then(() => true),
          new Promise<false>((resolve) => { setTimeout(() => resolve(false), INTERRUPT_TIMEOUT_MS).unref(); }),
        ]);
        if (settled) return;
      } catch {
        // Fall through: a runtime that cannot cancel a turn is closed instead.
      }
    }
    activity.complete('interrupted');
    await this.close();
  }

  private async answerRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const sessionId = this.rootOf(String(params.sessionId));
    const options = this.activities.get(sessionId)?.options ?? this.lastOptions.get(sessionId);
    if (method === 'approval/request') {
      const callId = typeof params.callId === 'string' ? params.callId : undefined;
      const outcome: ApprovalOutcome = await options?.onApprovalRequest?.({
        id: callId ?? randomUUID(),
        ...(callId === undefined ? {} : { callId }),
        sessionId,
        toolName: String(params.toolName),
        reason: typeof params.reason === 'string' ? params.reason : undefined,
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      }) ?? 'cancelled';
      return { outcome: outcome === 'unavailable' ? 'cancelled' : outcome };
    }
    throw new Error(`unknown runtime request: ${method}`);
  }

  /** Answers dsh `user-question/ask`; wired through the client options. */
  async answerQuestion(
    request: { requestId: string; sessionId: string; questions: readonly unknown[] },
    signal: AbortSignal,
  ): Promise<{ answers: UserQuestionAnswer[] } | { cancelled: true }> {
    const sessionId = this.rootOf(request.sessionId);
    const options = this.activities.get(sessionId)?.options ?? this.lastOptions.get(sessionId);
    const answers = await options?.onUserQuestion?.({
      requestId: request.requestId,
      sessionId,
      questions: request.questions.filter(isRecord).map(toUserQuestion),
      signal,
    });
    return answers === undefined ? { cancelled: true } : { answers };
  }
}

function toUserQuestion(raw: Record<string, unknown>): UserQuestion {
  return {
    id: String(raw.id),
    question: String(raw.question ?? raw.header ?? ''),
    multiSelect: raw.multiSelect === true,
    options: (Array.isArray(raw.options) ? raw.options : []).filter(isRecord).map((option) => ({
      label: String(option.label),
      ...(typeof option.description === 'string' ? { description: option.description } : {}),
    })),
  };
}
