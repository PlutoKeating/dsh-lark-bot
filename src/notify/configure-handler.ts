import { randomUUID } from 'node:crypto';
import type { ApprovalOutcome } from '../adapters/types.js';
import type { ActiveRuns } from '../bot/active-runs.js';
import type { RunningTasks } from '../bot/running-tasks.js';
import type { ApprovalRegistry } from '../bot/approvals.js';
import type { PermissionPolicyStore } from '../bot/permission-policy-store.js';
import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';
import type { TaskContext } from '../card/task-context.js';
import { renderConfigureCard } from '../card/configure-card.js';
import { configureSettledText, settleCard, type CardUpdater } from '../card/settled-card.js';
import { describeSettings, runCommandQuietly, settingsGuidance } from '../commands/agent-settings.js';
import { agentCommand, type AgentCommand } from '../commands/catalog.js';
import { tryHandleCommand, type CommandContext } from '../commands/index.js';
import { log } from '../core/logger.js';
import type { SessionStore } from '../session/store.js';

export interface ConfigurePayload {
  token: string;
  sessionId: string;
  /** Slash command lines to run; without any the current settings are returned. */
  commands?: string[];
  /** What the change is for, shown to the person who decides. */
  description?: string;
}

export interface ConfigureResult {
  ok: boolean;
  result?: string;
  error?: string;
}

export interface ConfigureHandlerDeps {
  sessions: Pick<SessionStore, 'scopeForSession'>;
  scopeDirectory: Pick<ScopeDirectory, 'resolve'>;
  approvals: ApprovalRegistry;
  permissionPolicies: Pick<PermissionPolicyStore, 'get'>;
  activeRuns: Pick<ActiveRuns, 'whenEnded'>;
  tasks: Pick<RunningTasks, 'of'>;
  onApprovalWaiting?: (scope: string, toolName: string, task: TaskContext) => () => void;
  /** Whose rights the running turn has: the least trusted person whose messages it works on. */
  actorForSession(sessionId: string): string | undefined;
  commandContext(scope: string, senderId: string | undefined): CommandContext | undefined;
  /** Move the running turn to the model now configured; returns its name when that changed anything. */
  applyModel(scope: string, sessionId: string): Promise<string | undefined>;
  channel: CardUpdater & {
    sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
  };
}

const TOOL = 'lark_configure';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Lets the agent run the bridge's own slash commands, so whatever a person can
 * set from chat the agent can set too. The permission policy of the
 * conversation decides whether a person is asked first, and each command still
 * checks who it runs for: whoever approved the card, else the people in the turn.
 */
export function buildConfigureHandler(
  deps: ConfigureHandlerDeps,
): (payload: ConfigurePayload, signal?: AbortSignal) => Promise<ConfigureResult> {
  return async (payload, signal) => {
    const { sessionId } = payload;
    const scope = deps.sessions.scopeForSession(sessionId);
    if (scope === undefined) return { ok: false, error: `unknown session: ${sessionId}` };
    let actor = deps.actorForSession(sessionId);
    const lines = payload.commands ?? [];
    if (lines.length === 0) {
      const ctx = deps.commandContext(scope, actor);
      return ctx ? { ok: true, result: await describeSettings(ctx) } : { ok: false, error: `unknown scope: ${scope}` };
    }

    const commands: AgentCommand[] = [];
    for (const line of lines) {
      const command = agentCommand(line);
      if (!command) return { ok: false, error: `not available to the agent: ${line}. Nothing was changed; lark_settings lists the commands.` };
      commands.push(command);
    }

    const changes = commands.filter(({ needsApproval }) => needsApproval);
    const policy = deps.permissionPolicies.get(scope);
    if (changes.length > 0 && policy === 'deny') {
      return { ok: false, error: 'The permission policy of this conversation is "deny": the agent may not change settings. Tell the user; do not look for another way.' };
    }
    const guarded = changes.some((command) => command.guarded);
    if (changes.length > 0 && (policy === 'ask' || (policy === 'allow' && guarded))) {
      const decision = await askPerson(deps, { scope, sessionId, commands: changes, guarded, description: payload.description ?? '' }, signal);
      if (decision.outcome === 'rejected') {
        return { ok: true, result: 'The user declined. Nothing was changed. Continue without it and do not ask for the same change again.' };
      }
      if (decision.outcome !== 'allowed-once') return { ok: false, error: decision.error ?? 'the request was cancelled' };
      actor = decision.actorId ?? actor;
    }

    const ctx = deps.commandContext(scope, actor);
    if (!ctx) return { ok: false, error: `unknown scope: ${scope}` };
    const guidance = settingsGuidance(ctx);
    const results: string[] = [];
    // Commands keep their order, so whatever follows a session switch waits with it.
    const firstLate = commands.findIndex(({ afterTurn }) => afterTurn);
    const late = firstLate === -1 ? [] : commands.slice(firstLate).map(({ line }) => line);
    for (const { line } of commands.slice(0, commands.length - late.length)) {
      results.push(`${line}\n${await runCommandQuietly(line, ctx).catch((error: unknown) => `Failed: ${errorMessage(error)}`)}`);
    }
    if (changes.length > 0) {
      const model = await deps.applyModel(scope, sessionId).catch((error: unknown) => {
        results.push(`The settings are saved, but this turn keeps its model: ${errorMessage(error)}`);
        return undefined;
      });
      if (model !== undefined) results.push(`This turn continues with ${model} from its next step.`);
      const changed = settingsGuidance(ctx).filter((text, index) => text !== guidance[index]);
      if (changed.length > 0) results.push(`In force for the rest of this turn:\n${changed.join('\n\n')}`);
    }
    if (late.length > 0) {
      void runAfterTurn(deps, ctx, sessionId, late);
      results.push(`${late.join('\n')}\nWill run when this turn ends, unless someone stops it first. Finish your reply now; the user sees the result in the chat.`);
    }
    return { ok: true, result: results.join('\n\n') };
  };
}

async function runAfterTurn(
  deps: ConfigureHandlerDeps,
  ctx: CommandContext,
  sessionId: string,
  lines: string[],
): Promise<void> {
  // Stopping the turn, or switching away from it, is the newer decision.
  if (!await deps.activeRuns.whenEnded(ctx.scope, sessionId)) return;
  for (const line of lines) {
    try {
      await tryHandleCommand(line, ctx);
    } catch (error) {
      log.fail('configure', error, { scope: ctx.scope, line });
      await ctx.channel.sendMarkdown(ctx.chatId, `⚠️ \`${line}\`：${errorMessage(error)}`).catch(() => undefined);
      return;
    }
  }
}

async function askPerson(
  deps: ConfigureHandlerDeps,
  request: { scope: string; sessionId: string; commands: AgentCommand[]; guarded: boolean; description: string },
  signal: AbortSignal | undefined,
): Promise<{ outcome: ApprovalOutcome; actorId?: string; error?: string }> {
  const { scope, sessionId, commands, guarded, description } = request;
  const destination = deps.scopeDirectory.resolve(scope);
  if (!destination) return { outcome: 'cancelled', error: `unknown scope: ${scope}` };
  if (signal?.aborted) return { outcome: 'cancelled' };
  const task = deps.tasks.of(sessionId);
  const id = `configure-${randomUUID().replaceAll('-', '')}`;
  let actorId: string | undefined;
  const decided = deps.approvals.register(
    scope,
    { id, sessionId, toolName: TOOL, reason: description, guarded, options: [] },
    sessionId,
    (person) => { actorId = person; },
  );
  const cancel = (): void => { deps.approvals.cancel(scope, id); };
  signal?.addEventListener('abort', cancel, { once: true });
  let stopReminder: (() => void) | undefined;
  try {
    const messageId = await deps.channel.sendCard(
      destination.chatId,
      renderConfigureCard({ id, scope, task, description, commands }),
      destination.threadId && destination.messageId
        ? { threadId: destination.threadId, replyTo: destination.messageId }
        : undefined,
    );
    stopReminder = deps.onApprovalWaiting?.(scope, TOOL, task);
    const outcome = await decided;
    await settleCard(deps.channel, messageId, configureSettledText(commands, outcome));
    return { outcome, ...(actorId === undefined ? {} : { actorId }) };
  } catch (error) {
    log.fail('configure-card', error, { scope, sessionId });
    cancel();
    return { outcome: 'cancelled', error: `the request card could not be sent: ${errorMessage(error)}` };
  } finally {
    stopReminder?.();
    signal?.removeEventListener('abort', cancel);
  }
}
