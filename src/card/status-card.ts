import { randomUUID } from 'node:crypto';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import { PERMISSION_NAMES } from './console-card.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, text } from './kit.js';

export interface StatusCardInput {
  /** Where the refresh button reports back to; not shown. */
  scope: string;
  isolation: string;
  /** Working directory, with the home directory written as `~`. */
  directory: string;
  branch?: string;
  provider?: string;
  model: string;
  running: number;
  queued: number;
  pending: { approvals: number; questions: number; plans: number };
  /** Share of the context window in use, 0–100; absent until the first answer. */
  contextPercent?: number;
  permission: PermissionPolicy;
  role?: string;
}

function headline({ pending, running }: StatusCardInput, zh: boolean): string {
  const count = (value: number, unit: string, one: string): string[] =>
    value > 0 ? [zh ? `${value} 个${unit}` : `${value} ${one}${value === 1 ? '' : 's'}`] : [];
  const waiting = [
    ...count(pending.approvals, '审批', 'approval'),
    ...count(pending.questions, '提问', 'question'),
    ...count(pending.plans, '计划', 'plan'),
  ];
  if (waiting.length > 0) return zh ? `👉 等你处理：${waiting.join('、')}` : `👉 Waiting for you: ${waiting.join(', ')}`;
  if (running > 0) return zh ? `⏳ ${running} 个任务进行中` : `⏳ ${running} task${running === 1 ? '' : 's'} running`;
  return zh ? '💤 空闲' : '💤 Idle';
}

/** Like `pwd` after logging in: where am I, with which model. Identifiers and settings belong to `/doctor` and the console. */
function lines(input: StatusCardInput, zh: boolean): string {
  return [
    `📁 ${input.directory}${input.branch ? (zh ? `（${input.branch}）` : ` (${input.branch})`) : ''}`,
    `🤖 ${input.provider ? `${input.provider} · ` : ''}${input.model}`,
    ...(input.contextPercent !== undefined
      ? [zh ? `🧠 上下文已用 ${input.contextPercent}%` : `🧠 ${input.contextPercent}% of context used`]
      : []),
    ...(input.queued > 0 ? [zh ? `📨 ${input.queued} 条消息在排队` : `📨 ${input.queued} queued`] : []),
    ...(input.permission !== 'ask'
      ? [zh ? `🛡️ 权限：${PERMISSION_NAMES[input.permission].zh}` : `🛡️ Permissions: ${PERMISSION_NAMES[input.permission].en}`]
      : []),
    ...(input.role ? [zh ? `🎭 角色：${input.role}` : `🎭 Role: ${input.role}`] : []),
  ].join('\n');
}

export function renderStatusCard(input: StatusCardInput): object {
  // Without it the Feishu SDK takes a second refresh for a redelivered first one.
  const version = randomUUID().slice(0, 8);
  const { approvals, questions, plans } = input.pending;
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    return {
      summary: zh ? '状态' : 'Status',
      header: header(headline(input, zh), approvals + questions + plans > 0 ? 'orange' : 'blue'),
      body: body(
        text(lines(input, zh)),
        button(zh ? '刷新' : 'Refresh', {
          cmd: 'status-refresh', version, scope: input.scope, isolation: input.isolation,
        }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
