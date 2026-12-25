import { redactSecrets } from '../config/security.js';
import { oneLine } from './task-context.js';
import type { ApprovalOutcome } from '../adapters/types.js';
import type { PlanDecision } from '../bot/plan-approvals.js';
import { log } from '../core/logger.js';
import type { AgentCommand } from '../commands/catalog.js';
import { commandLine } from './configure-card.js';
import { localizedCard } from './i18n.js';
import { body, inlineCode, md } from './kit.js';
import { summarizeToolInput, toolPurpose, toolVerb } from './tool-text.js';

/** The same text for Chinese and English readers; Feishu shows each person their own. */
export interface LocalizedText {
  zh: string;
  en: string;
}

export interface CardUpdater {
  updateCard(messageId: string, card: object): Promise<void>;
}

/** Replace a decided card with its outcome: a record for the chat that nobody can press again. False when it was not shown. */
export async function settleCard(
  channel: CardUpdater,
  messageId: string | undefined,
  text: LocalizedText,
): Promise<boolean> {
  if (messageId === undefined) return false;
  try {
    await channel.updateCard(messageId, localizedCard({
      zhCn: { summary: text.zh, body: body(md(text.zh)) },
      enUs: { summary: text.en, body: body(md(text.en)) },
    }));
    return true;
  } catch (error) {
    log.warn('card', 'settle-failed', { messageId, error });
    return false;
  }
}

export function approvalSettledText(toolName: string, toolInput: unknown, outcome: ApprovalOutcome): LocalizedText {
  const summary = summarizeToolInput(toolInput);
  const call = (locale: 'zh_cn' | 'en_us'): string =>
    `**${toolPurpose(toolInput) ?? toolVerb(toolName, locale)}**${summary ? ` ${inlineCode(summary)}` : ''}`;
  const [zh, en] = outcome === 'allowed-once'
    ? ['✅ 已允许', '✅ Allowed']
    : outcome === 'rejected' ? ['⛔ 已拒绝', '⛔ Rejected'] : ['⏹ 审批已取消', '⏹ Approval cancelled'];
  return { zh: `${zh} ${call('zh_cn')}`, en: `${en} ${call('en_us')}` };
}

export function configureSettledText(commands: readonly AgentCommand[], outcome: ApprovalOutcome): LocalizedText {
  const [zh, en] = outcome === 'allowed-once'
    ? ['✅ 已同意', '✅ Approved']
    : outcome === 'rejected' ? ['⛔ 没同意', '⛔ Declined'] : ['⏹ 请求已取消', '⏹ Request cancelled'];
  return {
    zh: [zh, ...commands.map((command) => commandLine(command, 'zh_cn'))].join('\n'),
    en: [en, ...commands.map((command) => commandLine(command, 'en_us'))].join('\n'),
  };
}

export function planSettledText(decision: PlanDecision | undefined, task: string): LocalizedText {
  const subject = oneLine(task);
  if (!decision) return { zh: `⏹ 计划确认已取消：${subject}`, en: `⏹ Plan approval cancelled: ${subject}` };
  const [zh, en] = decision.decision === 'revise'
    ? ['📝 按意见改计划', '📝 Changes requested']
    : decision.wholeTurn
      ? ['✅ 按计划开始，这轮不再问', '✅ Started; no more questions this turn']
      : ['✅ 按计划开始', '✅ Started'];
  const { feedback } = decision;
  return {
    zh: [`${zh}：${subject}`, feedback].filter(Boolean).join('\n'),
    en: [`${en}: ${subject}`, feedback].filter(Boolean).join('\n'),
  };
}

export function questionSettledText(asked: string, answer: string | string[] | undefined): LocalizedText {
  const question = redactSecrets(asked);
  if (answer === undefined) return { zh: `⏹ 提问已取消：${question}`, en: `⏹ Question cancelled: ${question}` };
  const text = `${question}\n✅ **${Array.isArray(answer) ? answer.join('、') : answer}**`;
  return { zh: text, en: text };
}
