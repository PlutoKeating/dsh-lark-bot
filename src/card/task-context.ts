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
  /** What the agent says it is working on. */
  doing?: string;
  /** What a person asked for, in their own words. */
  request?: string;
  /** The agent's latest message, which usually says why it does the next thing. */
  lastSaid?: string;
}

const MAX_LINE = 80;
const MAX_REMARK = 160;

function oneLine(value: string, max = MAX_LINE): string {
  return clip(redactSecrets(value).replaceAll(/\s+/gu, ' ').trim(), max);
}

/** How the agent's latest message ends: the part that leads to what it does next. */
export function lastRemark(task: TaskContext): string | undefined {
  const paragraph = task.lastSaid?.trim().split(/\n\s*\n/u).at(-1);
  return paragraph ? oneLine(paragraph, MAX_REMARK) : undefined;
}

export function projectName(task: TaskContext): string {
  return shortPath(task.cwd);
}

/** The agent's own description, else the person's words; undefined when neither is known. */
export function taskReminder(task: TaskContext, locale: CardLocale): string | undefined {
  const zh = locale === 'zh_cn';
  if (task.doing?.trim()) return zh ? `正在做：${oneLine(task.doing)}` : `Working on: ${oneLine(task.doing)}`;
  if (task.request?.trim()) return zh ? `要求是：“${oneLine(task.request)}”` : `The request: “${oneLine(task.request)}”`;
  return undefined;
}

export function reminderLine(task: TaskContext, locale: CardLocale): object[] {
  const reminder = taskReminder(task, locale);
  return reminder === undefined ? [] : [md(reminder)];
}
