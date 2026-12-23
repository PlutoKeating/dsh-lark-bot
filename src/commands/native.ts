import type { NativeCommandResult } from '../adapters/types.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { CommandContext } from './index.js';

type Text = readonly [zh: string, en: string];

async function say(ctx: CommandContext, [zh, en]: Text): Promise<void> {
  await ctx.channel.sendMarkdown(
    ctx.chatId,
    bilingualMarkdown(zh, en, ctx.languagePolicies?.get().plain),
    { replyTo: ctx.messageId },
  );
}

/** Summarize the older part of the conversation so that it takes less of the context window. */
export async function handleCompact(_args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  if (ctx.activeRuns.countWorkspace(ctx.scope, cwd) > 0) {
    return say(ctx, ['任务还在进行，结束后再发 `/compact`。', 'A task is running. Send `/compact` when it has ended.']);
  }
  if (ctx.sessions.resumeFor(ctx.scope, cwd) === undefined) return say(ctx, NOTHING_TO_COMPACT);
  await say(ctx, ['正在压缩上下文，好了告诉你。', 'Compacting the context; you will hear back when it is done.']);
  const result = await ctx.nativeCommand?.('/compact', { create: false });
  if (result) await say(ctx, compactText(result));
}

const NOTHING_TO_COMPACT: Text = ['对话还不长，没有可以压缩的内容。', 'The conversation is still short; there is nothing to compact.'];

function compactText({ kind, text }: NativeCommandResult): Text {
  const tokens = /~(\d+) tokens/u.exec(text)?.[1];
  if (kind === 'success') {
    return tokens === undefined
      ? NOTHING_TO_COMPACT
      : [`✅ 已压缩上下文：约 ${tokens} tokens 的旧对话换成了摘要。`, `✅ Context compacted: about ${tokens} tokens of older conversation became a summary.`];
  }
  return [`⚠️ 没能压缩：${text}`, `⚠️ Could not compact: ${text}`];
}

const GOAL_USAGE: Text = [
  '用法：`/goal <目标>`，agent 会一轮接一轮做到完成；`/goal` 查看进度，`/goal pause|resume|clear` 暂停、继续、清除，`/goal edit <目标>` 修改。',
  'Usage: `/goal <objective>` makes the agent work turn after turn until it is done. `/goal` shows progress; `/goal pause|resume|clear` and `/goal edit <objective>` change it.',
];

/** dsh's long-running goals: the agent continues by itself until the objective is reached. */
export async function handleGoal(args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const input = args.trim();
  const creates = input !== '' && !/^(?:(?:clear|pause|resume)$|edit(?:\s|$))/iu.test(input);
  if (!creates && ctx.sessions.resumeFor(ctx.scope, cwd) === undefined) return say(ctx, GOAL_USAGE);
  const result = await ctx.nativeCommand?.(`/goal ${input}`.trim(), { create: creates });
  if (result) await say(ctx, goalText(result));
}

const PHASES: Readonly<Record<string, Text>> = {
  active: ['进行中', 'active'],
  paused: ['已暂停', 'paused'],
  blocked: ['受阻', 'blocked'],
  complete: ['已完成', 'complete'],
};

/** dsh answers in English prose; the layout below is its goal summary. */
const GOAL_VIEW = /\nStatus: (\w+)\n(?:Blocker: ([^\n]*)\n)?Objective: ([\s\S]*)\nRounds: (\d+)\/(\d+)\nActivation: (\w+)/u;

function goalText({ kind, text }: NativeCommandResult): Text {
  const view = GOAL_VIEW.exec(text);
  if (view) {
    const [, phase = '', blocker, objective = '', done = '', limit = '', activation] = view;
    const [zh, en] = PHASES[phase] ?? [phase, phase];
    const idle = phase !== 'complete' && activation !== 'armed';
    return [
      [`🎯 ${objective}`, `${zh} · 第 ${done}/${limit} 轮`, ...(blocker ? [blocker] : []), ...(idle ? ['发 `/goal resume` 继续。'] : [])].join('\n'),
      [`🎯 ${objective}`, `${en} · round ${done}/${limit}`, ...(blocker ? [blocker] : []), ...(idle ? ['Send `/goal resume` to continue.'] : [])].join('\n'),
    ];
  }
  if (text === 'Goal cleared.') return ['已清除目标。', 'Goal cleared.'];
  if (text.startsWith('A goal is already')) {
    return ['已经有一个目标了。用 `/goal edit <目标>` 修改，或先 `/goal clear`。', 'There is already a goal. Change it with `/goal edit <objective>` or send `/goal clear` first.'];
  }
  if (/^No goal/u.test(text)) return [`还没有目标。${GOAL_USAGE[0]}`, `No goal is set. ${GOAL_USAGE[1]}`];
  return kind === 'success' ? [text, text] : [`⚠️ ${text}`, `⚠️ ${text}`];
}
