import { BUSY_MODES, type BusyMode, type ReplyPolicy } from '../bot/reply-policy-store.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { CommandContext } from './index.js';

const BUSY_TEXT: Record<BusyMode, { zh: string; en: string }> = {
  steer: { zh: '插进当前任务，下一步就能看到', en: 'join the running task before its next step' },
  queue: { zh: '排队，当前任务结束后处理', en: 'wait until the running task finishes' },
  interrupt: { zh: '打断当前任务，马上处理新消息', en: 'interrupt the running task and start the new message' },
};

export async function handleReplies(args: string, ctx: CommandContext): Promise<void> {
  const store = ctx.replyPolicies;
  if (!store) return reply(ctx, '当前运行环境未启用回复策略。', 'Reply policies are unavailable in this runtime.');
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens[0] === 'show') return reply(ctx, describe(store.get(ctx.scope), store.isConfigured(ctx.scope), true), describe(store.get(ctx.scope), store.isConfigured(ctx.scope), false));
  if (!(await canManageReplies(ctx))) return reply(ctx, '仅 profile 管理员或当前群的群主/群管理员可修改回复策略。', 'Only profile admins or the current group owner/managers can change reply policies.');
  if (tokens[0] === 'default') {
    await store.set(ctx.scope, undefined);
    return reply(ctx, '已恢复默认即时回复与仅 messageId 去重。', 'Restored immediate replies and message-ID-only deduplication.');
  }
  if (tokens[0] === 'busy') {
    const mode = BUSY_MODES.find((candidate) => candidate === tokens[1]);
    if (!mode || tokens.length > 2) return usage(ctx);
    await store.set(ctx.scope, { ...store.get(ctx.scope), whileBusy: mode });
    return reply(ctx, `任务进行中收到消息时：${BUSY_TEXT[mode].zh}。`, `Messages during a task: ${BUSY_TEXT[mode].en}.`);
  }
  if (tokens[0] !== 'set') return usage(ctx);
  const policy = { ...store.get(ctx.scope) };
  for (const token of tokens.slice(1)) {
    const [key, raw, extra] = token.split('=');
    if (!raw || extra !== undefined) return usage(ctx);
    const seconds = Number(raw);
    if (!Number.isInteger(seconds)) return usage(ctx);
    if (key === 'merge' && seconds >= 0 && seconds <= 300) policy.mergeWindowMs = seconds * 1_000;
    else if (key === 'batch' && seconds >= 1 && seconds <= 20) policy.maxBatchSize = seconds;
    else if (key === 'interval' && seconds >= 0 && seconds <= 3_600) policy.minIntervalMs = seconds * 1_000;
    else if (key === 'dedupe' && seconds >= 0 && seconds <= 3_600) policy.dedupeWindowMs = seconds * 1_000;
    else return usage(ctx);
  }
  if (tokens.length === 1) return usage(ctx);
  await store.set(ctx.scope, policy);
  await reply(ctx, `已设置。${describe(policy, true, true)}`, `Updated. ${describe(policy, true, false)}`);
}

async function canManageReplies(ctx: CommandContext): Promise<boolean> {
  if (ctx.accessManager.isAdmin(ctx.senderId)) return true;
  if (ctx.chatMode === 'p2p' || !ctx.senderId || !ctx.isChatAdministrator) return false;
  try {
    return await ctx.isChatAdministrator(ctx.chatId, ctx.senderId);
  } catch {
    return false;
  }
}

function describe(policy: ReplyPolicy, configured: boolean, zh: boolean): string {
  return zh
    ? `回复策略：**${configured ? '自定义' : '默认'}** · 任务进行中发消息：${BUSY_TEXT[policy.whileBusy].zh} · 合并 ${String(policy.mergeWindowMs / 1_000)} 秒 · 每批 ${String(policy.maxBatchSize)} 个任务 · 间隔 ${String(policy.minIntervalMs / 1_000)} 秒 · 近似去重 ${String(policy.dedupeWindowMs / 1_000)} 秒。`
    : `Reply policy: **${configured ? 'custom' : 'default'}** · messages during a task ${BUSY_TEXT[policy.whileBusy].en} · merge ${String(policy.mergeWindowMs / 1_000)}s · ${String(policy.maxBatchSize)} tasks/batch · interval ${String(policy.minIntervalMs / 1_000)}s · near-dedupe ${String(policy.dedupeWindowMs / 1_000)}s.`;
}

async function usage(ctx: CommandContext): Promise<void> {
  await reply(ctx, '用法：`/replies [show|default|busy steer|queue|interrupt|set merge=秒 batch=数量 interval=秒 dedupe=秒]`', 'Usage: `/replies [show|default|busy steer|queue|interrupt|set merge=seconds batch=count interval=seconds dedupe=seconds]`');
}

async function reply(ctx: CommandContext, zh: string, en: string): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en), { replyTo: ctx.messageId });
}
