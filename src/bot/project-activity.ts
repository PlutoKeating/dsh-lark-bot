import type { TaskContext } from '../card/task-context.js';
import type { Project, WorkspaceStore } from '../workspace/store.js';
import type { ActiveRuns } from './active-runs.js';
import type { ApprovalRegistry } from './approvals.js';
import type { PlanApprovalRegistry } from './plan-approvals.js';
import type { QuestionRegistry } from './questions.js';
import { taskOf } from './running-tasks.js';

export type WaitingFor = 'approval' | 'plan' | 'question';

export interface ProjectActivity {
  project: Project;
  state: 'waiting' | 'running' | 'failed' | 'completed';
  waitingFor?: WaitingFor;
  /** The task that explains the state. */
  task?: TaskContext;
  /** How many tasks are running. */
  running: number;
}

/** A finished task stops being news after a while. */
const NEWS_MS = 12 * 60 * 60_000;
const ORDER = ['waiting', 'running', 'failed', 'completed'] as const;

/** What is going on in the groups of all projects. */
export class ProjectActivities {
  /** The last result of each conversation. */
  private readonly ended = new Map<string, { state: 'failed' | 'completed'; task: TaskContext; at: number }>();

  constructor(
    private readonly deps: {
      workspaces: Pick<WorkspaceStore, 'projectOf' | 'projectsOf'>;
      activeRuns: ActiveRuns;
      approvals: ApprovalRegistry;
      questions: QuestionRegistry;
      plans: PlanApprovalRegistry;
    },
    onChange: () => void,
    private readonly now: () => number = Date.now,
  ) {
    deps.activeRuns.onChange = (scope, run) => {
      if (this.chatOf(scope) !== undefined) {
        for (const [old, { at }] of this.ended) if (this.now() - at >= NEWS_MS) this.ended.delete(old);
        if (run?.outcome) this.ended.set(scope, { state: run.outcome, task: taskOf(run), at: this.now() });
        else if (deps.activeRuns.count(scope) > 0) this.ended.delete(scope);
      }
      onChange();
    };
    deps.approvals.onChange = onChange;
    deps.questions.onChange = onChange;
    deps.plans.onChange = onChange;
  }

  /** Projects with news for this person, the most urgent first. */
  of(person: string): ProjectActivity[] {
    const waiting = this.waiting();
    return this.deps.workspaces.projectsOf(person)
      .flatMap((project): ProjectActivity[] => {
        const runs = this.deps.activeRuns.entries().filter(([scope]) => this.chatOf(scope) === project.chatId);
        const running = runs.length;
        const pending = waiting.get(project.chatId);
        if (pending) {
          const run = runs.find(([scope]) => scope === pending.scope)?.[1];
          return [{ project, state: 'waiting', waitingFor: pending.kind, running, ...(run ? { task: taskOf(run) } : {}) }];
        }
        const latest = runs.at(-1)?.[1];
        if (latest) return [{ project, state: 'running', running, task: taskOf(latest) }];
        const results = [...this.ended]
          .filter(([scope, { at }]) => this.chatOf(scope) === project.chatId && this.now() - at < NEWS_MS)
          .map(([, result]) => result)
          .sort((a, b) => b.at - a.at);
        // A success elsewhere in the project must not hide a failure.
        const ended = results.find(({ state }) => state === 'failed') ?? results[0];
        return ended ? [{ project, state: ended.state, running, task: ended.task }] : [];
      })
      .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  }

  /** Groups in which a person has to decide something. */
  waitingChats(): string[] {
    return [...this.waiting().keys()];
  }

  private waiting(): Map<string, { scope: string; kind: WaitingFor }> {
    const { approvals, questions, plans } = this.deps;
    const found = new Map<string, { scope: string; kind: WaitingFor }>();
    const add = (kind: WaitingFor, scopes: readonly string[]): void => {
      for (const scope of scopes) {
        const chatId = this.chatOf(scope);
        if (chatId !== undefined && !found.has(chatId)) found.set(chatId, { scope, kind });
      }
    };
    add('approval', approvals.waitingScopes());
    add('plan', plans.waitingScopes());
    add('question', questions.waitingScopes());
    return found;
  }

  private chatOf(scope: string): string | undefined {
    return this.deps.workspaces.projectOf(scope)?.chatId;
  }
}
