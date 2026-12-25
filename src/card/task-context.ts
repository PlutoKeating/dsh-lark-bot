import { redactSecrets } from '../config/security.js';
import type { CardLocale } from './i18n.js';
import { clip, md, shortPath } from './kit.js';

/**
 * Where a message comes from, for someone who follows many conversations and
 * has forgotten this one. Each card shows the part its reader is missing.
 */
export interface TaskContext {
  /** Directory of the project. */
  cwd: string;
  /** Its name, when it has a group; the last part of the directory otherwise. */
  project?: string;
  /** What the agent says it is working on. */
  doing?: string;
  /** What a person asked for, in their own words. */
  request?: string;
  /** What a person last added while the work was going on. */
  addition?: string;
  /** The agent's latest message, which usually says why it does the next thing. */
  lastSaid?: string;
}

const MAX_LINE = 80;
const MAX_REMARK = 160;

/** Attachments become a symbol, and mentions plain text that notifies nobody. */
function withoutMarkup(value: string): string {
  return value
    .replaceAll(/!\[.*?\]\([^)]*\)/gu, '🖼')
    .replaceAll(/<(file|audio|video|image|media|sticker|folder)\b[^>]*>/giu, '📎')
    .replaceAll(/<(?=\/?at\b)/giu, '＜');
}

/** What the agent wrote for a card; its formatting stays. */
export function agentText(value: string): string {
  return redactSecrets(withoutMarkup(value));
}

/**
 * Somebody's text as one line to quote inside Markdown. It must not mention
 * people, open a code block or refer to an attachment by its internal key.
 */
export function oneLine(value: string, max = MAX_LINE): string {
  // Formatting goes first: it can stand between a password's name and its value.
  const plain = withoutMarkup(value)
    .replaceAll(/\]\(/gu, '] (')
    .replaceAll(/\*\*|~~|`/gu, '')
    .replaceAll('*', '＊')
    .replaceAll('<', '＜')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return clip(redactSecrets(plain), max);
}

/** How the agent's latest message ends: the part that leads to what it does next. */
export function lastRemark(task: TaskContext): string | undefined {
  const paragraph = task.lastSaid?.trim().split(/\n\s*\n/u).at(-1);
  return paragraph ? oneLine(paragraph, MAX_REMARK) : undefined;
}

export function projectName(task: TaskContext): string {
  return task.project ?? shortPath(task.cwd);
}

/** The agent's own description, else the person's words; undefined when neither is known. */
export function taskReminder(task: TaskContext, locale: CardLocale): string | undefined {
  const zh = locale === 'zh_cn';
  if (task.doing?.trim()) return zh ? `正在做：${oneLine(task.doing)}` : `Working on: ${oneLine(task.doing)}`;
  if (!task.request?.trim()) return undefined;
  const request = oneLine(task.request);
  const addition = task.addition?.trim() ? oneLine(task.addition) : undefined;
  return zh
    ? `要求是：“${request}”${addition ? `，后来补充：“${addition}”` : ''}`
    : `The request: “${request}”${addition ? `, then: “${addition}”` : ''}`;
}

export function reminderLine(task: TaskContext, locale: CardLocale): object[] {
  const reminder = taskReminder(task, locale);
  return reminder === undefined ? [] : [md(reminder)];
}
