import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { bilingualMarkdown } from '../card/i18n.js';
import { inlineCode, shortPath } from '../card/kit.js';
import { renderProjectChoiceCard, renderProjectOpenedCard } from '../card/project-card.js';
import type { KnownProject, Project } from '../workspace/store.js';
import { handleMenu } from './console.js';
import type { CommandContext } from './index.js';

/**
 * What someone means by a project: a name used before, a path, or a folder
 * next to the projects already known.
 */
export async function findProjects(
  query: string,
  known: readonly KnownProject[],
  home = homedir(),
): Promise<KnownProject[]> {
  const path = query.replace(/^～/u, '~');
  const absolute = path === '~' ? home : /^~[\\/]/u.test(path) ? join(home, path.slice(2)) : path;
  if (isAbsolute(absolute)) return directories([resolve(absolute)], known);
  const named = known.filter(({ name, cwd }) =>
    [name, shortPath(cwd)].some((candidate) => candidate.toLowerCase() === query.toLowerCase()));
  const existing = await directories(named.map(({ cwd }) => cwd), known);
  if (existing.length > 0) return existing;
  const parents = new Set([...known.map(({ cwd }) => dirname(cwd)), home]);
  return directories([...parents].map((parent) => join(parent, path)), known);
}

async function directories(paths: readonly string[], known: readonly KnownProject[]): Promise<KnownProject[]> {
  const found = new Map<string, KnownProject>();
  const real = (path: string): Promise<string | undefined> => realpath(path).catch(() => undefined);
  const targets = await Promise.all(known.map(async (project) => ({ project, target: await real(project.cwd) })));
  for (const path of paths) {
    if (!(await stat(path).catch(() => undefined))?.isDirectory()) continue;
    // One directory is one project, however someone gets there.
    const cwd = await realpath(path);
    if (found.has(cwd)) continue;
    found.set(cwd, targets.find(({ target }) => target === cwd)?.project ?? { name: shortPath(cwd), cwd });
  }
  return [...found.values()];
}

type OpenedProject =
  | { project: Project; url: string }
  | { choices: KnownProject[] }
  | { problem: { zh: string; en: string } };

/** With an allowlist of groups, the bot is silent everywhere else. */
export function worksIn(chatId: string, ctx: CommandContext): boolean {
  const { allowedChats } = ctx.accessManager.snapshot();
  return allowedChats.length === 0 || allowedChats.includes(chatId);
}

/** Find a project and its group, creating the group the first time. */
export async function openProject(query: string, ctx: CommandContext): Promise<OpenedProject> {
  const found = await findProjects(query, ctx.workspaces.knownProjects());
  if (found.length === 0) {
    return { problem: {
      zh: `电脑上没找到 ${inlineCode(query)}。请发完整路径，例如 \`/open ~/projects/app\`。`,
      en: `${inlineCode(query)} was not found on the computer. Send the full path, for example \`/open ~/projects/app\`.`,
    } };
  }
  if (found.length > 1) return { choices: found };
  const { cwd } = found[0]!;
  if (!ctx.senderId || !ctx.projects) {
    return { problem: {
      zh: '认不出是谁要打开项目，请在飞书里直接发一次。',
      en: 'Nobody to invite: send this command from a chat yourself.',
    } };
  }
  const restricted = ctx.accessManager.snapshot().allowedChats.length > 0;
  const opened = await ctx.projects.open(cwd, ctx.senderId, !restricted || ctx.accessManager.isAdmin(ctx.senderId));
  if (!opened) {
    return { problem: {
      zh: '机器人只在指定的群里工作，新项目要请管理员来打开。',
      en: 'The bot only works in approved groups, so an administrator has to open a new project.',
    } };
  }
  const { project, created } = opened;
  if (restricted && created) await ctx.accessManager.addChat(project.chatId);
  return { project, url: ctx.projects.linkTo(project.chatId) };
}

/** `/open <name or path>`: the way into the group of a project. */
export async function handleOpen(args: string, ctx: CommandContext): Promise<void> {
  const query = args.trim();
  if (!query) return handleMenu('projects', ctx);
  const say = ({ zh, en }: { zh: string; en: string }): Promise<void> =>
    ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en), { replyTo: ctx.messageId });
  const opened = await openProject(query, ctx);
  if ('problem' in opened) return say(opened.problem);
  if ('choices' in opened) {
    await ctx.channel.sendCard(ctx.chatId, renderProjectChoiceCard(query, opened.choices, ctx.scope), { replyTo: ctx.messageId });
    return;
  }
  if (!worksIn(opened.project.chatId, ctx)) {
    if (!ctx.accessManager.isAdmin(ctx.senderId)) {
      return say({
        zh: '机器人目前不在这个项目的群里工作，请管理员来打开。',
        en: 'The bot does not work in the group of this project at the moment. Ask an administrator to open it.',
      });
    }
    await ctx.accessManager.addChat(opened.project.chatId);
  }
  if (opened.project.chatId === ctx.chatId) {
    return ctx.projects!.welcome(opened.project);
  }
  await ctx.channel.sendCard(
    ctx.chatId,
    renderProjectOpenedCard(opened.project, opened.url, ctx.senderId ?? ''),
    { replyTo: ctx.messageId },
  );
}
