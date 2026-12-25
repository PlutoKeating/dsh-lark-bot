import { openProject, worksIn } from '../commands/open.js';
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
    const run = ctx.activeRuns.list(ctx.scope).find((candidate) => candidate.sessionId?.() === sessionId);
    // One task a person asked for must not grow into many that nobody did.
    if (run?.handedOver) {
      return { ok: false, error: 'This task was itself started from another conversation. Do all of it here, or ask the user.' };
    }
    let project = ctx.workspaces.projectOf(ctx.scope);
    if (task.project !== undefined) {
      const opened = await openProject(task.project, ctx);
      if ('problem' in opened) return { ok: false, error: opened.problem.en };
      if ('choices' in opened) {
        return { ok: false, error: `Several projects match; ask the user which one: ${opened.choices.map(({ cwd }) => cwd).join(', ')}` };
      }
      project = opened.project;
    }
    if (!project || !ctx.projects) {
      const known = ctx.workspaces.knownProjects().map(({ name, cwd }) => `${name}=${cwd}`).join(', ');
      return { ok: false, error: `This conversation belongs to no project; pass project. Known projects: ${known || 'none'}.` };
    }
    const { chatId, name } = project;
    if (!worksIn(chatId, ctx)) {
      return { ok: false, error: `The bot does not work in the group of "${name}" at the moment; an administrator can change that by sending /open with the project name.` };
    }
    await ctx.projects.checkMembers([chatId]);
    if (!ctx.workspaces.projectOf(chatId)?.members.includes(ctx.senderId)) {
      return { ok: false, error: `The user is not known to be in the group of "${name}". Someone there has to add them, or they write there once if they are in it already.` };
    }
    await ctx.startTask(project, { title: task.title, request: task.request, person: ctx.senderId, from: ctx.scope });
    return {
      ok: true,
      result: `Started in a new thread of the group "${name}". Another agent works on it there and answers there; do not do the task yourself. Tell the user in one line, with this link to the group: ${ctx.projects.linkTo(chatId)}`,
    };
  };
}
