import { openProject } from '../commands/open.js';
import type { CommandContext } from '../commands/index.js';
import type { SessionStore } from '../session/store.js';
import type { ConfigureResult } from './configure-handler.js';

export interface StartTaskPayload {
  token: string;
  sessionId: string;
  task: { title: string; request: string; project?: string };
}

export interface StartTaskHandlerDeps {
  sessions: Pick<SessionStore, 'scopeForSession'>;
  actorForSession: (sessionId: string) => string | undefined;
  commandContext: (scope: string, senderId: string | undefined) => CommandContext | undefined;
}

/** Starts a task in its own thread of a project group, for an agent whose user asked for it. */
export function buildStartTaskHandler(
  deps: StartTaskHandlerDeps,
): (payload: StartTaskPayload) => Promise<ConfigureResult> {
  return async ({ sessionId, task }) => {
    const scope = deps.sessions.scopeForSession(sessionId);
    const ctx = scope === undefined ? undefined : deps.commandContext(scope, deps.actorForSession(sessionId));
    if (!ctx?.startTask || !ctx.senderId) return { ok: false, error: 'tasks cannot be started from this conversation' };
    const query = task.project ?? ctx.workspaces.projectOf(ctx.scope)?.cwd;
    if (query === undefined) {
      const known = ctx.workspaces.knownProjects().map(({ name, cwd }) => `${name}=${cwd}`).join(', ');
      return { ok: false, error: `This conversation belongs to no project; pass project. Known projects: ${known || 'none'}.` };
    }
    const opened = await openProject(query, ctx);
    if ('problem' in opened) return { ok: false, error: opened.problem.en };
    if ('choices' in opened) {
      return { ok: false, error: `Several projects match; ask the user which one: ${opened.choices.map(({ cwd }) => cwd).join(', ')}` };
    }
    await ctx.startTask(opened.project, {
      title: task.title, request: task.request, person: ctx.senderId, policy: ctx.permissions?.get(ctx.scope) ?? 'ask',
    });
    return {
      ok: true,
      result: `Started in a new thread of the group "${opened.project.name}". Another agent works on it there and answers there; do not do the task yourself. Tell the user in one line, with this link to the group: ${opened.url}`,
    };
  };
}
