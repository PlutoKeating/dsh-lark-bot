import { randomUUID } from 'node:crypto';
import type { ApprovalOutcome, ApprovalRequest } from '../adapters/types.js';
import type { RunningTasks } from '../bot/running-tasks.js';
import type { TaskContext } from '../card/task-context.js';
import type { ApprovalRegistry } from '../bot/approvals.js';
import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';
import { deniedNotice } from '../card/denied-notice.js';
import { renderApprovalCard } from '../card/approval-card.js';
import { approvalSettledText, settleCard } from '../card/settled-card.js';
import { log } from '../core/logger.js';
import type { SessionStore } from '../session/store.js';
import type { PermissionPolicy, PermissionPolicyStore } from '../bot/permission-policy-store.js';
import {
  permissionPolicyDenial,
  toolApprovalDenial,
  type PolicyDenial,
} from '../policy/tool-policy.js';

export interface ApprovalPayload {
  token: string;
  sessionId: string;
  toolName: string;
  callId?: string;
  reason?: string;
  toolInput?: unknown;
  /** Resolve the persisted scope policy without creating an approval card. */
  policyCheckOnly?: boolean;
  /** Low-risk calls are silently allowed while the scope policy is `ask`. */
  lowRisk?: boolean;
}

export interface ApprovalResult {
  ok: boolean;
  outcome?: ApprovalOutcome;
  error?: string;
  denial?: PolicyDenial;
  policy?: PermissionPolicy;
}

export interface ApprovalHandlerDeps {
  sessions: SessionStore;
  scopeDirectory: ScopeDirectory;
  approvals: ApprovalRegistry;
  tasks: Pick<RunningTasks, 'of'>;
  permissionPolicies?: PermissionPolicyStore;
  onApprovalWaiting?: (scope: string, toolName: string, task: TaskContext) => () => void;
  channel: {
    sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
    sendMarkdown(chatId: string, markdown: string, options?: SendOptions): Promise<void>;
    updateCard(messageId: string, card: object): Promise<void>;
  };
}

export function buildApprovalHandler(
  deps: ApprovalHandlerDeps,
): (payload: ApprovalPayload, signal?: AbortSignal) => Promise<ApprovalResult> {
  return async (payload, signal) => {
    const scope = deps.sessions.scopeForSession(payload.sessionId);
    if (!scope) return { ok: false, error: `unknown session: ${payload.sessionId}` };
    const destination = deps.scopeDirectory.resolve(scope);
    if (!destination) return { ok: false, error: `unknown scope: ${scope}` };
    const policy = deps.permissionPolicies?.get(scope) ?? 'ask';
    if (payload.policyCheckOnly) {
      return {
        ok: true,
        policy,
        ...(policy === 'deny'
          ? { denial: permissionPolicyDenial(scope, payload.toolName) }
          : {}),
      };
    }
    // The first two follow the policy themselves, command by command; a new task takes it along.
    if (['lark_settings', 'lark_configure', 'lark_start_task'].includes(payload.toolName)) {
      return { ok: true, outcome: 'allowed-once' };
    }
    if (policy === 'allow' || policy === 'bypass') return { ok: true, outcome: 'allowed-once' };
    if (policy === 'deny') {
      const denial = permissionPolicyDenial(scope, payload.toolName);
      const options = destination.threadId && destination.messageId
        ? { threadId: destination.threadId, replyTo: destination.messageId }
        : undefined;
      try {
        await deps.channel.sendMarkdown(
          destination.chatId,
          deniedNotice(deps.tasks.of(payload.sessionId), payload.toolName, payload.toolInput),
          options,
        );
      } catch (error) {
        log.warn('approval-policy', 'deny-notice-failed', { scope, error });
      }
      return { ok: true, outcome: 'rejected', denial };
    }
    if (payload.lowRisk) return { ok: true, outcome: 'allowed-once' };
    const id = `approval-${randomUUID().replaceAll('-', '')}`;
    const request: ApprovalRequest = {
      id,
      ...(payload.callId === undefined ? {} : { callId: payload.callId }),
      sessionId: payload.sessionId,
      toolName: payload.toolName,
      reason: payload.reason,
      toolInput: payload.toolInput ?? (payload.callId
        ? deps.approvals.toolInput(payload.sessionId, payload.callId)
        : undefined),
      options: [
        { optionId: 'allow-once', name: '允许执行一次', kind: 'allow_once' },
        { optionId: 'reject-once', name: '拒绝', kind: 'reject_once' },
      ],
    };
    const task = deps.tasks.of(payload.sessionId);
    if (signal?.aborted) return { ok: false, error: 'approval cancelled' };
    const promise = deps.approvals.register(scope, request, payload.sessionId);
    let cardMessageId: string | undefined;
    const cancel = (): void => { deps.approvals.cancel(scope, id); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      if (signal?.aborted) return { ok: false, error: 'approval cancelled' };
      const options = destination.threadId && destination.messageId
        ? { threadId: destination.threadId, replyTo: destination.messageId }
        : undefined;
      cardMessageId = await deps.channel.sendCard(
        destination.chatId,
        renderApprovalCard({
          ...request,
          task,
          actionScope: scope,
        }),
        options,
      );
      const cancelReminder = deps.onApprovalWaiting?.(scope, payload.toolName, task);
      let outcome: ApprovalOutcome;
      try {
        outcome = await promise;
      } finally {
        cancelReminder?.();
      }
      await settleCard(deps.channel, cardMessageId, approvalSettledText(payload.toolName, request.toolInput, outcome));
      if (outcome === 'cancelled') {
        return { ok: false, error: 'approval cancelled' };
      }
      return {
        ok: true,
        outcome,
        ...(outcome === 'rejected'
          ? { denial: toolApprovalDenial(payload.toolName) }
          : {}),
      };
    } catch (error) {
      log.fail('approval-card', error, { scope, sessionId: payload.sessionId });
      cancel();
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}
