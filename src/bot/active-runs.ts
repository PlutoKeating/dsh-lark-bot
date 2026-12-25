import type { SteerInput, SteerReceipt } from '../adapters/types.js';

export interface ActiveRunHandle {
  runId: string;
  workspaceCwd: string;
  /** Name of the project, where its directory name alone would be ambiguous. */
  project?: string;
  /** The message that started this run. */
  request?: string;
  /** An agent in another conversation wrote the latest message. */
  handedOver?: boolean;
  /** What a person last added while this run was going on. */
  addition?: string;
  /** What the agent last said it is working on. */
  doing?: string;
  /** The last message the agent wrote in this run. */
  lastSaid?(): string | undefined;
  /** How it ended; unset while it runs and when somebody stopped it. */
  outcome?: 'completed' | 'failed';
  /** Native session once the runtime reported it. */
  sessionId?(): string | undefined;
  /** Everyone whose messages this run is working on; '' for an unknown sender. */
  speakers?: Set<string>;
  /** Insert a message between this run's tool calls; undefined when it no longer can. */
  steer?(input: SteerInput): Promise<SteerReceipt | undefined>;
  stop(): Promise<void>;
}

/**
 * Tracks every running agent run, keyed by scope. A scope can hold several
 * concurrent runs (multi-agent collaboration); `interrupt` stops them all,
 * while `interruptRun` targets one run by id.
 */
export class ActiveRuns {
  private readonly runs = new Map<string, Map<string, ActiveRunHandle>>();
  private readonly waiting = new Set<() => void>();
  /** Told whenever a run starts, or ends and is handed over. */
  onChange: (scope: string, ended?: ActiveRunHandle) => void = () => {};
  /** Runs somebody stopped instead of letting them finish. */
  private readonly interrupted = new WeakSet<ActiveRunHandle>();

  /** What a session was last asked to do, for the turns dsh starts there by itself. */
  private readonly lastTasks = new Map<string, Pick<ActiveRunHandle, 'request' | 'addition' | 'doing'>>();

  rememberTask(sessionId: string, { request, addition, doing }: Pick<ActiveRunHandle, 'request' | 'addition' | 'doing'>): void {
    this.lastTasks.set(sessionId, {
      ...(request === undefined ? {} : { request }),
      ...(addition === undefined ? {} : { addition }),
      ...(doing === undefined ? {} : { doing }),
    });
  }

  lastTask(sessionId: string): Pick<ActiveRunHandle, 'request' | 'addition' | 'doing'> | undefined {
    return this.lastTasks.get(sessionId);
  }

  set(scope: string, handle: ActiveRunHandle): void {
    const scoped = this.runs.get(scope) ?? new Map<string, ActiveRunHandle>();
    scoped.set(handle.runId, handle);
    this.runs.set(scope, scoped);
    this.onChange(scope);
  }

  entries(): Array<[scope: string, run: ActiveRunHandle]> {
    return [...this.runs].flatMap(([scope, runs]) =>
      [...runs.values()].map((run): [string, ActiveRunHandle] => [scope, run]));
  }

  list(scope: string): ActiveRunHandle[] {
    return [...(this.runs.get(scope)?.values() ?? [])];
  }

  count(scope: string): number {
    return this.runs.get(scope)?.size ?? 0;
  }

  listWorkspace(scope: string, workspaceCwd: string): ActiveRunHandle[] {
    return this.list(scope).filter((run) => run.workspaceCwd === workspaceCwd);
  }

  countWorkspace(scope: string, workspaceCwd: string): number {
    return this.listWorkspace(scope, workspaceCwd).length;
  }

  delete(scope: string, runId: string): boolean {
    const scoped = this.runs.get(scope);
    if (!scoped) return false;
    const run = scoped.get(runId);
    const removed = scoped.delete(runId);
    if (scoped.size === 0) this.runs.delete(scope);
    this.wake();
    this.onChange(scope, run);
    return removed;
  }

  /** Resolves once the scope has room for another run, including runs dsh started itself. */
  async whenBelow(scope: string, limit: number): Promise<void> {
    while (this.count(scope) >= limit) {
      await new Promise<void>((resolve) => { this.waiting.add(resolve); });
    }
  }

  /** Waits for the run working in this session. False when somebody stopped it, true when it ended by itself. */
  async whenEnded(scope: string, sessionId: string): Promise<boolean> {
    const run = this.list(scope).find((candidate) => candidate.sessionId?.() === sessionId);
    if (!run) return true;
    while (this.list(scope).includes(run)) {
      await new Promise<void>((resolve) => { this.waiting.add(resolve); });
    }
    return !this.interrupted.has(run);
  }

  private wake(): void {
    const waiting = [...this.waiting];
    this.waiting.clear();
    for (const resolve of waiting) resolve();
  }

  /** Stop every active run in the scope. Returns how many were interrupted. */
  async interrupt(scope: string): Promise<number> {
    const scoped = this.runs.get(scope);
    if (!scoped || scoped.size === 0) return 0;
    const handles = [...scoped.values()];
    this.runs.delete(scope);
    for (const handle of handles) this.interrupted.add(handle);
    await Promise.allSettled(handles.map((handle) => handle.stop()));
    this.wake();
    this.onChange(scope);
    return handles.length;
  }

  /** Stop only runs captured for one workspace, preserving sibling projects. */
  async interruptWorkspace(scope: string, workspaceCwd: string): Promise<number> {
    const scoped = this.runs.get(scope);
    if (!scoped) return 0;
    const handles = [...scoped.values()].filter((run) => run.workspaceCwd === workspaceCwd);
    for (const handle of handles) {
      scoped.delete(handle.runId);
      this.interrupted.add(handle);
    }
    if (scoped.size === 0) this.runs.delete(scope);
    await Promise.allSettled(handles.map((handle) => handle.stop()));
    this.wake();
    this.onChange(scope);
    return handles.length;
  }

  /** Stop one run by id. Returns whether the run existed. */
  async interruptRun(scope: string, runId: string): Promise<boolean> {
    const scoped = this.runs.get(scope);
    const handle = scoped?.get(runId);
    if (!handle) return false;
    scoped?.delete(runId);
    this.interrupted.add(handle);
    if (scoped?.size === 0) this.runs.delete(scope);
    await handle.stop();
    this.wake();
    this.onChange(scope);
    return true;
  }
}
