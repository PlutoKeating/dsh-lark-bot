import { CONSOLE_PAGES, renderConsoleCard, type ConsoleCardInput, type ConsolePage } from '../card/console-card.js';
import { log } from '../core/logger.js';
import { isCommand, tryHandleCommand, type CommandContext } from './index.js';

/** Plain words that open the console, so nobody has to know a command. */
const CONSOLE_WORDS = new Set(['菜单', '控制台', '设置', 'menu', 'console', 'settings']);

export function isConsoleRequest(text: string): boolean {
  return CONSOLE_WORDS.has(text.trim().toLowerCase());
}

/** Every setting in force in one conversation. */
export async function consoleSettings(ctx: CommandContext): Promise<Omit<ConsoleCardInput, 'page'>> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const timeoutMs = ctx.runPolicies.get(ctx.scope) ?? ctx.defaultRunTimeoutMs;
  const role = ctx.roleStore.roleForScope(ctx.scope);
  const { activities, projects, senderId: person } = ctx;
  const overview = async (): Promise<ConsoleCardInput['overview']> => {
    if (ctx.chatMode !== 'p2p' || !person || !activities || !projects) return undefined;
    await projects.checkMembers(activities.of(person).map(({ project }) => project.chatId));
    return activities.of(person).map((entry) => ({ ...entry, url: projects.linkTo(entry.project.chatId) }));
  };
  const entries = await overview();
  return {
    scope: ctx.scope,
    group: ctx.chatMode !== 'p2p',
    cwd,
    model: ctx.models.get(ctx.scope) ?? await ctx.resolveDefaultModel?.() ?? ctx.defaultModel,
    running: ctx.activeRuns.count(ctx.scope),
    permission: {
      current: ctx.permissions?.get(ctx.scope) ?? 'ask',
      inherits: ctx.permissions?.inherits(ctx.scope) ?? true,
      global: ctx.permissions?.global() ?? 'ask',
    },
    busyMode: ctx.replyPolicies?.get(ctx.scope).whileBusy ?? 'steer',
    executionMode: ctx.executionModes?.get(ctx.scope) ?? 'balanced',
    density: ctx.densityStore?.get(ctx.scope) ?? 'standard',
    notifications: ctx.notificationPreferences?.resolve(ctx.scope, ctx.defaultNotificationPreference) ? 'on' : 'off',
    language: ctx.languagePolicies?.get().plain ?? 'bilingual',
    isolation: ctx.isolationStore?.get(ctx.chatId) ?? 'topic',
    concurrency: ctx.concurrencyStore.get(ctx.scope) ?? ctx.defaultScopeConcurrency,
    timeoutMinutes: Math.round(timeoutMs / 60_000),
    projects: ctx.workspaces.knownProjects(),
    roles: ctx.roleStore.list().map(({ id, name }) => ({ id, name })),
    ...(role ? { role: role.name } : {}),
    ...(entries ? { overview: entries } : {}),
  };
}

export async function consoleCard(ctx: CommandContext, page: ConsolePage = 'home'): Promise<object> {
  return renderConsoleCard({ page, ...await consoleSettings(ctx) });
}

export async function handleMenu(args: string, ctx: CommandContext): Promise<void> {
  const page = CONSOLE_PAGES.find((candidate) => candidate === args.trim()) ?? 'home';
  await showPage(ctx, page, async (card) => ctx.channel.sendCard(ctx.chatId, card, { replyTo: ctx.messageId }));
}

/** The first page in a private chat is the overview, which stays true after it was shown. */
async function showPage(
  ctx: CommandContext,
  page: ConsolePage,
  show: (card: object) => Promise<string | undefined>,
): Promise<void> {
  const draw = async (): Promise<string | undefined> => show(await consoleCard(ctx, page));
  if (page === 'home' && ctx.chatMode === 'p2p' && ctx.senderId && ctx.overview) {
    await ctx.overview.open(ctx.chatId, ctx.senderId, draw);
  } else {
    await draw();
  }
}

/** Feishu reports a card action as failed after three seconds. */
const ACTION_REPLY_MS = 2_000;

export interface ConsoleActionResult {
  toast?: { type: 'info' | 'error'; content: string; i18n?: Record<string, string> };
}

/** Run a console control. The command itself checks who may use it. */
export async function handleConsoleAction(
  action: { line?: unknown; page?: unknown; quiet?: unknown; menu?: unknown },
  /** Choice from a dropdown or text from the form next to the button. */
  argument: string | undefined,
  ctx: CommandContext,
): Promise<ConsoleActionResult> {
  // The "More" dropdown lists pages by name and commands by their slash.
  if (action.menu === true) {
    return handleConsoleAction(
      argument?.startsWith('/') ? { line: argument, page: action.page } : { page: argument },
      undefined,
      ctx,
    );
  }
  const page = CONSOLE_PAGES.find((candidate) => candidate === action.page);
  if (typeof action.line === 'string' ? !isCommand(action.line) : page === undefined) {
    const zh = '这张卡片是旧版的，请重新发「菜单」';
    return { toast: { type: 'info', content: zh, i18n: { zh_cn: zh, en_us: 'This card is from an older version. Send “menu” for a new one.' } } };
  }
  const refresh = async (): Promise<void> => {
    if (page === undefined) return;
    if (page !== 'home') ctx.overview?.leave(ctx.messageId);
    await showPage(ctx, page, async (card) => {
      await ctx.channel.updateCard(ctx.messageId, card);
      return ctx.messageId;
    });
  };
  if (typeof action.line === 'string') {
    const line = [action.line, argument?.replaceAll(/\s+/gu, ' ').trim()].filter(Boolean).join(' ');
    if (action.quiet === true) {
      const replies: string[] = [];
      const work = tryHandleCommand(line, {
        ...ctx,
        channel: { ...ctx.channel, sendMarkdown: async (_chatId, markdown) => { replies.push(markdown); } },
      }).then(refresh);
      const slow = new Promise<'slow'>((resolve) => { setTimeout(resolve, ACTION_REPLY_MS, 'slow').unref(); });
      if (await Promise.race([work, slow]) === 'slow') {
        void work.catch((error: unknown) => log.fail('console', error, { scope: ctx.scope, line }));
        return { toast: { type: 'info', content: '正在处理，完成后卡片会更新', i18n: { zh_cn: '正在处理，完成后卡片会更新', en_us: 'Working on it; the card updates when done' } } };
      }
      return replies.length > 0 ? { toast: { type: 'info', content: toastText(replies.join(' ')) } } : {};
    }
    // The reply to these commands is a message, so the click need not wait for it.
    void tryHandleCommand(line, ctx).then(refresh).catch(async (error: unknown) => {
      log.fail('console', error, { scope: ctx.scope, line: action.line });
      await ctx.channel.sendMarkdown(ctx.chatId, `⚠️ ${error instanceof Error ? error.message : String(error)}`);
    }).catch((error: unknown) => log.fail('console', error, { scope: ctx.scope }));
    return {};
  }
  await refresh();
  return {};
}

function toastText(markdown: string): string {
  const text = markdown.split('\n\n---\n\n')[0]!.replaceAll(/[*`]/gu, '').replaceAll(/\s+/gu, ' ').trim();
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}
