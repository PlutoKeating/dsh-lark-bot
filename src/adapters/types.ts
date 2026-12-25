import type { LarkModelsRequest, LarkModelsResult } from './dsh/sdk-extension.js';

export type AgentEvent =
  | { type: 'system'; sessionId: string | undefined; cwd: string | undefined; model: string | undefined }
  /** The session continues with another model. */
  | { type: 'model'; provider: string; model: string }
  | { type: 'text'; delta: string }
  /** The current text segment is complete and can be shown as one message. */
  | { type: 'text_end' }
  | { type: 'final_text'; content: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; isError: boolean }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  /** A model attempt failed and will be retried: unfinished text and unstarted tools are void. */
  | { type: 'attempt_discarded'; toolIds: string[] }
  /** A steered user message entered the conversation before the next model step. */
  | { type: 'steered'; text: string }
  /** Work that has no visible output of its own (for example a running subagent). */
  | { type: 'activity' }
  | { type: 'notice'; notice: 'model-retry' | 'max-tokens' }
  | { type: 'context_usage'; usedTokens: number; contextWindow: number }
  | { type: 'done'; sessionId: string | undefined; terminationReason: 'normal' | 'interrupted' | 'timeout' }
  | {
      type: 'error';
      message: string;
      terminationReason: 'failed' | 'interrupted' | 'timeout';
      /** dsh refused to resume the session, so nothing of the prompt ran. */
      resumeRejected?: true;
    };

export type ApprovalOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export interface ApprovalOption {
  optionId: string;
  name: string;
  kind: ApprovalOptionKind;
}

export interface ApprovalRequest {
  id: string;
  /** Runtime tool-call identity shown for audit; card action uses the unique id above. */
  callId?: string;
  sessionId: string | undefined;
  toolName: string;
  reason: string | undefined;
  /** Exact arguments already presented for this tool call, when available. */
  toolInput?: unknown;
  /** Only a person or a full bypass may allow it; approving tools automatically does not. */
  guarded?: boolean;
  options: readonly ApprovalOption[];
}

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

export interface AgentRunOptions {
  runId: string;
  /** Stable cancellation/runtime ownership domain (normally scope + workspace). */
  runtimeKey?: string;
  prompt: string;
  cwd: string | undefined;
  sessionId: string | undefined;
  /** Provider route for this run; adapters that bind a runtime route at
   *  construction time (the SDK adapter) rebind when it differs from the default. */
  provider?: string;
  model: string | undefined;
  images: readonly string[] | undefined;
  stopGraceMs: number | undefined;
  /** Trusted inbound transport identity used for event-log echo suppression. */
  origin?: {
    source: 'feishu';
    messageId: string;
    scope: string;
    workspaceCwd: string;
  };
  /** Whether to run without a sandbox and any approval prompt; read again whenever the policy changes. */
  bypassPermissions?: () => boolean;
  /** Runtime approval channel: invoked when the agent requests a one-shot permission. */
  onApprovalRequest?: (request: ApprovalRequest) => Promise<ApprovalOutcome>;
  /** Runtime question channel (dsh `user-question/ask`); undefined means dismissed. */
  onUserQuestion?: (request: UserQuestionRequest) => Promise<UserQuestionAnswer[] | undefined>;
}

export interface UserQuestion {
  id: string;
  question: string;
  options: ReadonlyArray<{ label: string; description?: string }>;
  multiSelect: boolean;
}

export interface UserQuestionRequest {
  requestId: string;
  sessionId: string;
  questions: readonly UserQuestion[];
  signal: AbortSignal;
}

export interface UserQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

/** A turn dsh started by itself, e.g. after a background job or subagent finished. */
export interface FollowUpRun {
  runtimeKey: string;
  sessionId: string;
  cwd: string;
  provider: string;
  model: string;
  run: AgentRun;
}

export interface SteerInput {
  /** Exact text delivered to the model. */
  prompt: string;
  /** Short form shown in the process card. */
  display: string;
  images?: readonly string[];
}

export interface SteerReceipt {
  /** `inserted` once the model sees the message, `dropped` when the run ended first. */
  settled: Promise<'inserted' | 'dropped'>;
}

export interface AgentRun {
  readonly runId: string;
  readonly events: AsyncIterable<AgentEvent>;
  /**
   * Insert a user message before the running turn's next model step, i.e.
   * between tool calls. Resolves to undefined when the run can no longer take
   * it; the caller then handles the message as an ordinary new prompt.
   */
  steer?(input: SteerInput): Promise<SteerReceipt | undefined>;
  stop(): Promise<void>;
  waitForExit(timeoutMs: number): Promise<boolean>;
}

/** Answer of a slash command that the runtime itself implements. */
export interface NativeCommandResult {
  kind: 'success' | 'error';
  text: string;
}

export interface AgentAvailability {
  ok: boolean;
  error: string | undefined;
  version: string | undefined;
}

export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  /**
   * Whether `run()` natively resumes the session identified by
   * `options.sessionId` (the SDK adapter does). The headless
   * adapter always starts a fresh session, so the bridge replays the scope
   * transcript into the prompt instead.
   */
  resumeCapable?: boolean;
  /** Whether this live adapter instance still owns the named native session. */
  canResume?(options: {
    runtimeKey?: string;
    cwd: string | undefined;
    sessionId: string;
    provider?: string;
    model: string | undefined;
  }): boolean;
  isAvailable(): Promise<boolean>;
  checkAvailability(): Promise<AgentAvailability>;
  run(options: AgentRunOptions): AgentRun;
  /** What the runtime can use right now; `fresh` when credentials changed a moment ago. */
  listModels?(request: LarkModelsRequest, fresh: boolean): Promise<LarkModelsResult>;
  /** Apply `bypassPermissions` again to every open session, running or idle. */
  refreshPermissions?(): Promise<void>;
  /** Move an open session to another model from its next step on. False when it stays as it is. */
  selectModel?(sessionId: string, route: { provider: string; model: string }): Promise<boolean>;
  /**
   * Run one of the runtime's own slash commands without a model turn. `fresh` opens a new session
   * under the given id; turns the command starts arrive through `onFollowUp`.
   */
  nativeCommand?(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult>;
  /** Keep the goals of matching open sessions from continuing by themselves; resolves to how many did. */
  pauseGoals?(matches: (sessionId: string) => boolean): Promise<number>;
  /** Map a subagent session to the conversation it works for. */
  rootSessionId?(sessionId: string): string;
  /** Observe turns that start without a bridge prompt so their output is not lost. */
  onFollowUp?(listener: (followUp: FollowUpRun) => void): () => void;
  /** Optional teardown hook called on bridge shutdown. */
  dispose?(): Promise<void>;
}
