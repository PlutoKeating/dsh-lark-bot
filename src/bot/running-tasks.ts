import type { TaskContext } from '../card/task-context.js';
import type { SessionStore } from '../session/store.js';
import type { ActiveRunHandle, ActiveRuns } from './active-runs.js';

export function taskOf(run: Pick<ActiveRunHandle, 'workspaceCwd' | 'project' | 'doing' | 'request' | 'addition' | 'lastSaid'>): TaskContext {
  const lastSaid = run.lastSaid?.();
  return {
    cwd: run.workspaceCwd,
    ...(run.project === undefined ? {} : { project: run.project }),
    ...(run.doing === undefined ? {} : { doing: run.doing }),
    ...(run.request === undefined ? {} : { request: run.request }),
    ...(run.addition === undefined ? {} : { addition: run.addition }),
    ...(lastSaid === undefined ? {} : { lastSaid }),
  };
}

/** What the agent behind a dsh session is working on. */
export class RunningTasks {
  constructor(
    private readonly activeRuns: Pick<ActiveRuns, 'list'>,
    private readonly sessions: Pick<SessionStore, 'scopeForSession' | 'workspaceForSession'>,
  ) {}

  of(sessionId: string): TaskContext {
    const run = this.run(sessionId);
    return run ? taskOf(run) : { cwd: this.sessions.workspaceForSession(sessionId) ?? '' };
  }

  /** Later cards of the same run, such as tool approvals, repeat what the agent said here. */
  describe(sessionId: string, doing: string): TaskContext {
    const run = this.run(sessionId);
    if (run) run.doing = doing;
    return { ...this.of(sessionId), doing };
  }

  private run(sessionId: string): ActiveRunHandle | undefined {
    const scope = this.sessions.scopeForSession(sessionId);
    return scope === undefined
      ? undefined
      : this.activeRuns.list(scope).find((run) => run.sessionId?.() === sessionId);
  }
}
