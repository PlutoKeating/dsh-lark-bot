import { HarnessClient, type HarnessClientOptions } from '@deepseek-ai/dsh-sdk-client';
import type {
  AgentAdapter,
  AgentAvailability,
  AgentRun,
  AgentRunOptions,
  FollowUpRun,
  NativeCommandResult,
} from '../types.js';
import type { SdkLaunchSpec } from './sdk-runtime.js';
import { LARK_MODELS, type LarkModelsRequest, type LarkModelsResult } from './sdk-extension.js';
import { initializeRuntime, SdkRuntime, type ModelRoute } from './sdk-session.js';

export type { ModelRoute } from './sdk-session.js';

/** A cold dsh boot composes the whole profile; slow disks need far more than the SDK's 10 s. */
const INITIALIZE_TIMEOUT_MS = 90_000;

export interface SdkAdapterOptions {
  /** Launch spec for the SDK runtime subprocess (command + args, no cwd). */
  launch: SdkLaunchSpec;
  provider: string;
  model: string;
  maxTokens?: number;
  /** False when the profile runs dsh's official SDK server without the bridge extension. */
  bridgeServer?: boolean;
  /** Identifies the dsh configuration a process started with; a change replaces idle processes. */
  revision?: () => string;
  /** Brings the managed profile up to date before a process starts. */
  prepare?: () => Promise<void>;
  /** Timeout for the availability probe. */
  probeTimeoutMs?: number;
  /** Injectable client factory for tests. */
  clientFactory?: (cwd: string, options: HarnessClientOptions) => HarnessClient;
}

/**
 * The published client resolves a dsh installation by itself; the bridge has
 * already located (or been told) which dsh to run, so it passes the process
 * launch directly.
 */
function launchClient(
  launch: SdkLaunchSpec,
  cwd: string,
  options: HarnessClientOptions,
): HarnessClient {
  const Client = HarnessClient as unknown as new (
    options: HarnessClientOptions,
    runtime: object,
  ) => HarnessClient;
  return new Client(options, {
    command: launch.command,
    args: launch.args,
    cwd,
    environment: () => process.env,
    description: `dsh profile "${launch.profile}"`,
    initializeTimeoutMs: options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS,
  });
}

/**
 * Official DeepSeek Harness SDK adapter: one live dsh process per
 * scope/workspace, native session continuation across bridge restarts, turn
 * steering, per-turn cancellation and live assistant output.
 */
export class SdkDshAdapter implements AgentAdapter {
  readonly id = 'dsh-sdk';
  readonly displayName = 'DeepSeek Harness (SDK)';
  readonly resumeCapable = true;

  private readonly route: ModelRoute;
  private readonly maxTokens: number | undefined;
  private readonly bridgeServer: boolean;
  private readonly probeTimeoutMs: number;
  private readonly revision: () => string;
  private readonly prepare: () => Promise<void>;
  private readonly clientFactory: NonNullable<SdkAdapterOptions['clientFactory']>;
  private readonly runtimes = new Map<string, SdkRuntime>();
  /** Replaced processes that still finish their last run. */
  private readonly draining = new Set<SdkRuntime>();
  private readonly followUpListeners = new Set<(followUp: FollowUpRun) => void>();
  private disposed = false;

  constructor(options: SdkAdapterOptions) {
    this.route = { provider: options.provider, model: options.model };
    this.maxTokens = options.maxTokens;
    this.bridgeServer = options.bridgeServer ?? true;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 60_000;
    this.revision = options.revision ?? (() => '');
    this.prepare = options.prepare ?? (() => Promise.resolve());
    this.clientFactory = options.clientFactory ??
      ((cwd, clientOptions) => launchClient(options.launch, cwd, clientOptions));
  }

  async isAvailable(): Promise<boolean> {
    return (await this.checkAvailability()).ok;
  }

  async checkAvailability(): Promise<AgentAvailability> {
    if (this.disposed) return { ok: false, error: 'adapter disposed', version: undefined };
    const cwd = process.cwd();
    await this.prepare();
    const client = this.clientFactory(cwd, { initializeTimeoutMs: this.probeTimeoutMs });
    try {
      const { serverInfo } = await initializeRuntime(client, {
        cwd,
        ...this.route,
        ...(this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens }),
      });
      return { ok: true, error: undefined, version: `${serverInfo.name}@${serverInfo.version}` };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        version: undefined,
      };
    } finally {
      await client.close();
    }
  }

  /** Ask a process that already runs with the current configuration, or a short-lived one. */
  async listModels(request: LarkModelsRequest, fresh = false): Promise<LarkModelsResult> {
    const revision = this.revision();
    const running = fresh ? undefined : [...this.runtimes.values()].find((runtime) => runtime.serving && runtime.revision === revision);
    if (running) return running.listModels(request);
    await this.prepare();
    const client = this.clientFactory(process.cwd(), {});
    try {
      return await client.request(LARK_MODELS, { ...request }, INITIALIZE_TIMEOUT_MS) as LarkModelsResult;
    } finally {
      await client.close();
    }
  }

  run(options: AgentRunOptions): AgentRun {
    const cwd = options.cwd ?? process.cwd();
    const runtime = this.runtimeFor(options.runtimeKey ?? cwd, cwd, {
      provider: options.provider ?? this.route.provider,
      model: options.model ?? this.route.model,
    });
    // Two prompts can race for one persisted binding; the second gets its own session.
    const taken = options.sessionId !== undefined && this.isSessionActive(options.sessionId);
    return runtime.run(taken ? { ...options, sessionId: undefined } : options);
  }

  onFollowUp(listener: (followUp: FollowUpRun) => void): () => void {
    this.followUpListeners.add(listener);
    return () => this.followUpListeners.delete(listener);
  }

  /** The conversation a subagent session works for; its own id when it is a conversation itself. */
  rootSessionId(sessionId: string): string {
    return this.liveRuntimes().find((runtime) => runtime.owns(sessionId))?.rootOf(sessionId) ?? sessionId;
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all(this.liveRuntimes().map((runtime) => runtime.refreshPermissions()));
  }

  async selectModel(sessionId: string, route: ModelRoute): Promise<boolean> {
    return await this.liveRuntimes().find((runtime) => runtime.owns(sessionId))?.selectModel(sessionId, route) ?? false;
  }

  async pauseGoals(matches: (sessionId: string) => boolean): Promise<number> {
    const counts = await Promise.all(this.liveRuntimes().map((runtime) => runtime.pauseGoals(matches)));
    return counts.reduce((sum, count) => sum + count, 0);
  }

  async nativeCommand(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult> {
    const cwd = options.cwd ?? process.cwd();
    const runtime = this.liveRuntimes().find((candidate) => candidate.isActive(options.sessionId)) ??
      this.runtimeFor(options.runtimeKey ?? cwd, cwd, {
        provider: options.provider ?? this.route.provider,
        model: options.model ?? this.route.model,
      });
    return runtime.command(options, line, fresh);
  }

  /** Any persisted session can be reopened unless a turn is using it right now. */
  canResume(options: { sessionId: string }): boolean {
    return !this.isSessionActive(options.sessionId);
  }

  /** Close every runtime subprocess (used on bridge shutdown). */
  async dispose(): Promise<void> {
    this.disposed = true;
    const runtimes = [...this.runtimes.values(), ...this.draining];
    this.runtimes.clear();
    this.draining.clear();
    await Promise.all(runtimes.map((runtime) => runtime.close()));
  }

  private isSessionActive(sessionId: string): boolean {
    return this.liveRuntimes().some((runtime) => runtime.isActive(sessionId));
  }

  private liveRuntimes(): SdkRuntime[] {
    return [...this.runtimes.values(), ...this.draining].filter((runtime) => !runtime.dead);
  }

  private runtimeFor(runtimeKey: string, cwd: string, route: ModelRoute): SdkRuntime {
    if (this.disposed) throw new Error('SdkDshAdapter is disposed');
    const existing = this.runtimes.get(runtimeKey);
    const revision = this.revision();
    let after: Promise<unknown> | undefined;
    if (existing) {
      if (
        !existing.dead &&
        existing.revision === revision &&
        existing.cwd === cwd &&
        existing.route.provider === route.provider &&
        existing.route.model === route.model
      ) return existing;
      // Route and configuration belong to the process, so changing either
      // starts a new one; the old process finishes what it is doing first.
      this.draining.add(existing);
      const closed = existing.whenIdle()
        .then(() => existing.close())
        .then(() => this.draining.delete(existing));
      if (!existing.busy) after = closed;
    }
    let runtime!: SdkRuntime;
    const client = this.clientFactory(cwd, {
      onUserQuestion: (request, { signal }) => runtime.answerQuestion(request, signal),
    });
    runtime = new SdkRuntime({
      client,
      cwd,
      route,
      bridgeServer: this.bridgeServer,
      revision,
      prepare: async () => {
        await after;
        await this.prepare();
      },
      ...(this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens }),
      onFollowUp: (sessionId, run) => {
        for (const listener of this.followUpListeners) {
          listener({ runtimeKey, sessionId, cwd, ...route, run });
        }
      },
    });
    this.runtimes.set(runtimeKey, runtime);
    return runtime;
  }
}
