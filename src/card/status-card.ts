import { randomUUID } from 'node:crypto';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import type { SessionMetrics } from '../session/store.js';
import type { NotificationPreference } from '../bot/notification-preference-store.js';
import type { ReplyPolicy } from '../bot/reply-policy-store.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, fold, header, md, note, shortPath } from './kit.js';
import type { ExecutionMode } from '../bot/execution-mode-store.js';

export interface StatusCardInput {
  scope: string;
  cwd: string;
  model: string;
  sessionId: string | undefined;
  activeRunIds: string[];
  version: string;
  isolation: string;
  executionMode?: ExecutionMode;
  permissionPolicy?: PermissionPolicy;
  notificationPreference?: NotificationPreference;
  /** Enabled outbound notification channel ids (issue #113). */
  notificationChannels?: string[];
  replyPolicy?: ReplyPolicy;
  replyPolicyConfigured?: boolean;
  role: string | undefined;
  metrics: SessionMetrics | undefined;
  pending: {
    approvals: number;
    questions: number;
    plans: number;
  };
  jobs?: {
    queued: number;
    running: number;
    completed: number;
    failed: number;
    interrupted: number;
  };
}

function amount(value: number | undefined, locale: CardLocale): string {
  return value === undefined ? (locale === 'zh_cn' ? '暂无' : 'Unavailable') : value.toLocaleString('en-US');
}

function contextLine(metrics: SessionMetrics | undefined, locale: CardLocale): string {
  const used = metrics?.contextUsedTokens;
  const limit = metrics?.contextWindow;
  const percent = used !== undefined && limit !== undefined && limit > 0
    ? `${((used / limit) * 100).toFixed(1)}%`
    : locale === 'zh_cn' ? '暂无' : 'Unavailable';
  return locale === 'zh_cn'
    ? `🧠 **上下文**：${amount(used, locale)} / ${amount(limit, locale)}（${percent}）`
    : `🧠 **Context**: ${amount(used, locale)} / ${amount(limit, locale)} (${percent})`;
}

function tokenLine(metrics: SessionMetrics | undefined, locale: CardLocale): string {
  return [
    `input \`${amount(metrics?.inputTokens, locale)}\``,
    `output \`${amount(metrics?.outputTokens, locale)}\``,
    `cache read \`${amount(metrics?.cacheReadTokens, locale)}\``,
    `cache write \`${amount(metrics?.cacheWriteTokens, locale)}\``,
  ].join(' · ');
}

function details(input: StatusCardInput, locale: CardLocale): string {
  const zh = locale === 'zh_cn';
  const runs = input.activeRunIds.length > 0
    ? input.activeRunIds.map((runId) => `\`${runId}\``).join(' ')
    : zh ? '无（空闲）' : 'None (idle)';
  return [
    `🧭 **scope**：\`${input.scope}\``,
    `📁 **cwd**：\`${input.cwd}\``,
    `🤖 **model**：\`${input.model}\``,
    `🔗 **session**：\`${input.sessionId ?? (zh ? '暂无' : 'Unavailable')}\``,
    zh ? `🏃 **运行状态**：${runs}` : `🏃 **Runs**: ${runs}`,
    `🔒 **isolation**：\`${input.isolation}\``,
    zh ? `🎚️ **执行模式**：\`${input.executionMode ?? 'balanced'}\`` : `🎚️ **Execution mode**: \`${input.executionMode ?? 'balanced'}\``,
    zh ? `🛡️ **工具权限**：\`${input.permissionPolicy ?? 'ask'}\`` : `🛡️ **Tool permission**: \`${input.permissionPolicy ?? 'ask'}\``,
    ...(input.notificationPreference
      ? [zh
          ? `🔔 **主动提醒**：\`${input.notificationPreference.events.join(',')}\` → \`${input.notificationPreference.target ?? 'current'}\`（审批 ${String(input.notificationPreference.approvalReminderMs / 60_000)} 分钟）`
          : `🔔 **Notifications**: \`${input.notificationPreference.events.join(',')}\` → \`${input.notificationPreference.target ?? 'current'}\` (approval ${String(input.notificationPreference.approvalReminderMs / 60_000)} min)`]
      : [zh ? '🔕 **主动提醒**：关闭' : '🔕 **Notifications**: off']),
    ...(input.notificationChannels && input.notificationChannels.length > 0
      ? [zh
          ? `📤 **出站渠道**：\`${input.notificationChannels.join(',')}\``
          : `📤 **Outbound channels**: \`${input.notificationChannels.join(',')}\``]
      : []),
    ...(input.replyPolicy
      ? [zh
          ? `📨 **回复策略**：${input.replyPolicyConfigured ? '自定义' : '默认'} · 合并 ${String(input.replyPolicy.mergeWindowMs / 1_000)} 秒 · 每批 ${String(input.replyPolicy.maxBatchSize)} · 间隔 ${String(input.replyPolicy.minIntervalMs / 1_000)} 秒 · 去重 ${String(input.replyPolicy.dedupeWindowMs / 1_000)} 秒`
          : `📨 **Reply policy**: ${input.replyPolicyConfigured ? 'custom' : 'default'} · merge ${String(input.replyPolicy.mergeWindowMs / 1_000)}s · batch ${String(input.replyPolicy.maxBatchSize)} · interval ${String(input.replyPolicy.minIntervalMs / 1_000)}s · dedupe ${String(input.replyPolicy.dedupeWindowMs / 1_000)}s`]
      : []),
    ...(input.role ? [`🎭 **role**：${input.role}`] : []),
    `🔖 **version**：\`${input.version}\``,
    '',
    contextLine(input.metrics, locale),
    zh ? `📈 **累计 token**：${tokenLine(input.metrics, locale)}` : `📈 **Cumulative tokens**: ${tokenLine(input.metrics, locale)}`,
    zh
      ? `⏳ **待处理**：审批 \`${String(input.pending.approvals)}\` · 提问 \`${String(input.pending.questions)}\` · 计划 \`${String(input.pending.plans)}\``
      : `⏳ **Pending**: approvals \`${String(input.pending.approvals)}\` · questions \`${String(input.pending.questions)}\` · plans \`${String(input.pending.plans)}\``,
    ...(input.jobs
      ? [zh
          ? `🧾 **任务账本**：排队 \`${input.jobs.queued}\` · 运行 \`${input.jobs.running}\` · 中断 \`${input.jobs.interrupted}\` · 失败 \`${input.jobs.failed}\``
          : `🧾 **Job ledger**: queued \`${input.jobs.queued}\` · running \`${input.jobs.running}\` · interrupted \`${input.jobs.interrupted}\` · failed \`${input.jobs.failed}\``]
      : []),
  ].join('\n');
}

export function statusCardMarkdown(input: StatusCardInput): string {
  return `**📊 会话状态**\n\n${details(input, 'zh_cn')}`;
}

export function statusCardMarkdownEnglish(input: StatusCardInput): string {
  return `**📊 Session status**\n\n${details(input, 'en_us')}`;
}

/** What someone away from the desk wants to know; the rest is folded. */
function glance(input: StatusCardInput, locale: CardLocale): string {
  const zh = locale === 'zh_cn';
  const running = input.activeRunIds.length;
  const { approvals, questions, plans } = input.pending;
  const waiting = [
    ...(approvals > 0 ? [zh ? `${approvals} 个审批` : `${approvals} approval${approvals === 1 ? '' : 's'}`] : []),
    ...(questions > 0 ? [zh ? `${questions} 个提问` : `${questions} question${questions === 1 ? '' : 's'}`] : []),
    ...(plans > 0 ? [zh ? `${plans} 个计划` : `${plans} plan${plans === 1 ? '' : 's'}`] : []),
  ];
  const used = input.metrics?.contextUsedTokens;
  const limit = input.metrics?.contextWindow;
  return [
    ...(waiting.length > 0
      ? [zh ? `👉 **等你处理：${waiting.join('、')}**` : `👉 **Waiting for you: ${waiting.join(', ')}**`]
      : []),
    running > 0
      ? zh ? `⏳ ${running} 个任务进行中` : `⏳ ${running} running`
      : zh ? '💤 空闲' : '💤 Idle',
    ...(used !== undefined && limit !== undefined && limit > 0
      ? [zh ? `🧠 上下文已用 ${Math.round((used / limit) * 100)}%` : `🧠 ${Math.round((used / limit) * 100)}% of context used`]
      : []),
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
      header: header(shortPath(input.cwd), approvals + questions + plans > 0 ? 'orange' : 'blue', shortPath(input.model)),
      body: body(
        md(glance(input, locale)),
        fold(zh ? '详情' : 'Details', note(details(input, locale))),
        button(zh ? '刷新' : 'Refresh', {
          cmd: 'status-refresh', version, scope: input.scope, isolation: input.isolation,
        }),
        button(zh ? '控制台' : 'Console', { cmd: 'console', version, line: '/menu', scope: input.scope }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
