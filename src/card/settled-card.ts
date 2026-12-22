import type { ApprovalOutcome } from '../adapters/types.js';
import type { PlanDecision } from '../bot/plan-approvals.js';
import { log } from '../core/logger.js';
import { bilingualMarkdown } from './i18n.js';
import { summarizeToolInput } from './process-card.js';

export interface CardUpdater {
  updateCard?(messageId: string, card: object): Promise<void>;
}

/** Replace a decided card with its outcome: a record for the chat that nobody can press again. */
export async function settleCard(
  channel: CardUpdater,
  messageId: string | undefined,
  markdown: string,
): Promise<void> {
  if (messageId === undefined) return;
  try {
    await channel.updateCard?.(messageId, {
      schema: '2.0',
      body: { elements: [{ tag: 'markdown', content: markdown }] },
    });
  } catch (error) {
    log.warn('card', 'settle-failed', { messageId, error });
  }
}

export function approvalSettledText(toolName: string, toolInput: unknown, outcome: ApprovalOutcome): string {
  const summary = summarizeToolInput(toolInput).replaceAll('`', "'").replaceAll(/\s+/gu, ' ');
  const call = `**${toolName}**${summary ? ` \`${summary}\`` : ''}`;
  if (outcome === 'allowed-once') return bilingualMarkdown(`✅ 已允许 ${call}`, `✅ Allowed ${call}`);
  if (outcome === 'rejected') return bilingualMarkdown(`⛔ 已拒绝 ${call}`, `⛔ Rejected ${call}`);
  return bilingualMarkdown(`⏹ 审批已取消 ${call}`, `⏹ Approval cancelled ${call}`);
}

export function planSettledText(decision: PlanDecision | undefined): string {
  if (!decision) return bilingualMarkdown('⏹ 计划确认已取消', '⏹ Plan approval cancelled');
  const feedback = decision.feedback ? `：${decision.feedback}` : '';
  if (decision.decision === 'revise') {
    return bilingualMarkdown(`📝 要求继续修改计划${feedback}`, `📝 Changes requested${feedback}`);
  }
  return decision.wholeTurn
    ? bilingualMarkdown(`✅ 计划已批准，本轮不再询问${feedback}`, `✅ Plan approved for this whole turn${feedback}`)
    : bilingualMarkdown(`✅ 计划已批准${feedback}`, `✅ Plan approved${feedback}`);
}

export function questionSettledText(question: string, answer: string | string[] | undefined): string {
  if (answer === undefined) return bilingualMarkdown(`⏹ 提问已取消：${question}`, `⏹ Question cancelled: ${question}`);
  const text = Array.isArray(answer) ? answer.join('、') : answer;
  return `❓ ${question}\n\n✅ **${text}**`;
}
