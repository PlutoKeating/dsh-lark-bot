import type { PlanApprovalRegistry, PlanDecision } from '../bot/plan-approvals.js';
import type { RunningTasks } from '../bot/running-tasks.js';
import type { PermissionPolicyStore } from '../bot/permission-policy-store.js';
import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';
import { planSettledText, settleCard } from '../card/settled-card.js';
import { renderPlanApprovalCard } from '../card/plan-approval-card.js';
import { log } from '../core/logger.js';
import type { SessionStore } from '../session/store.js';
import { redactEmails, redactSecrets } from '../config/security.js';

export interface PlanPayload {
  token: string;
  sessionId: string;
  /** What the plan achieves, in one line. */
  task: string;
  /** What will change and the main risk; all the decision card shows of the plan. */
  summary: string;
  plan: string;
}

export interface PlanResult {
  ok: boolean;
  decision?: PlanDecision['decision'];
  feedback?: string;
  wholeTurn?: boolean;
  error?: string;
}

export interface PlanHandlerDeps {
  sessions: SessionStore;
  scopeDirectory: ScopeDirectory;
  plans: PlanApprovalRegistry;
  tasks: Pick<RunningTasks, 'describe'>;
  permissionPolicies?: PermissionPolicyStore;
  channel: {
    sendMarkdown(chatId: string, markdown: string, options?: SendOptions): Promise<void>;
    sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
    updateCard(messageId: string, card: object): Promise<void>;
  };
}

/** Send the full plan as readable markdown, then block on a compact decision card. */
export function buildPlanHandler(
  deps: PlanHandlerDeps,
): (payload: PlanPayload, signal?: AbortSignal) => Promise<PlanResult> {
  return async (payload, signal) => {
    const scope = deps.sessions.scopeForSession(payload.sessionId);
    if (!scope) return { ok: false, error: `unknown session: ${payload.sessionId}` };
    const task = deps.tasks.describe(payload.sessionId, payload.task);
    if (deps.permissionPolicies?.get(scope) === 'bypass') {
      return {
        ok: true,
        decision: 'approved',
        feedback: 'The user turned off all permission checks. Continue directly and do not request plan approval again.',
      };
    }
    const destination = deps.scopeDirectory.resolve(scope);
    if (!destination) return { ok: false, error: `unknown scope: ${scope}` };
    const options = destination.threadId ? { threadId: destination.threadId } : undefined;
    let id: string | undefined;
    let cardMessageId: string | undefined;
    const cancel = (): void => {
      if (id !== undefined) deps.plans.cancel(scope, id);
    };
    try {
      if (signal?.aborted) return { ok: false, error: 'plan approval cancelled' };
      await deps.channel.sendMarkdown(
        destination.chatId,
        redactEmails(redactSecrets(payload.plan)),
        options,
      );
      if (signal?.aborted) {
        return { ok: false, error: 'plan approval cancelled' };
      }
      const registered = deps.plans.register(scope, payload.sessionId);
      id = registered.id;
      signal?.addEventListener('abort', cancel, { once: true });
      // Abort may have happened after the check above but before listener
      // registration. EventTarget does not replay an already-fired abort.
      if (signal?.aborted) {
        cancel();
        return { ok: false, error: 'plan approval cancelled' };
      }
      cardMessageId = await deps.channel.sendCard(
        destination.chatId,
        renderPlanApprovalCard({ id: registered.id, task, summary: redactEmails(redactSecrets(payload.summary)), actionScope: scope }),
        options,
      );
      const result = await registered.promise;
      await settleCard(deps.channel, cardMessageId, planSettledText(result, payload.task));
      if (!result) {
        return { ok: false, error: 'plan approval cancelled' };
      }
      return { ok: true, ...result };
    } catch (error) {
      log.fail('plan-card', error, { scope });
      cancel();
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}
