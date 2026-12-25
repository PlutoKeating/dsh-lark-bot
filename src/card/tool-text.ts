import { redactSecrets } from '../config/security.js';
import type { CardLocale } from './i18n.js';
import { clip, shortPath } from './kit.js';

const MAX_SUMMARY = 160;
const MAX_LABEL = 60;

/** Plain words for the tools dsh ships; other tools keep their own name. */
const TOOL_VERBS: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  bash: ['运行', 'Run'],
  pwsh: ['运行', 'Run'],
  read: ['读取', 'Read'],
  write: ['写入', 'Write'],
  edit: ['修改', 'Edit'],
  str_replace_editor: ['修改', 'Edit'],
  grep: ['搜索', 'Search'],
  glob: ['查找', 'Find'],
  web_search: ['搜索网页', 'Search the web'],
  web_fetch: ['打开网页', 'Open'],
  lark_settings: ['查看机器人设置', 'Read bot settings'],
  lark_start_task: ['另开一件事', 'Start a separate task'],
  lark_configure: ['改机器人设置', 'Change bot settings'],
};

const PATH_KEYS = new Set(['file_path', 'filePath', 'path']);
const SUMMARY_KEYS = [
  'command', 'cmd', 'file_path', 'filePath', 'path', 'pattern', 'query', 'url',
  'question', 'plan', 'description', 'prompt', 'title', 'name', 'message',
];

function record(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' ? input as Record<string, unknown> : undefined;
}

function summaryEntry(input: Record<string, unknown>): [key: string, value: string] | undefined {
  const key = SUMMARY_KEYS.find((candidate) =>
    typeof input[candidate] === 'string' && input[candidate].trim() !== '');
  return key === undefined ? undefined : [key, input[key] as string];
}

/** The one argument that tells a reader what a tool call is about. */
export function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return clip(redactSecrets(input), MAX_SUMMARY);
  const fields = record(input);
  if (!fields) return '';
  const value = summaryEntry(fields)?.[1] ?? JSON.stringify(fields);
  return value === '{}' ? '' : clip(redactSecrets(value), MAX_SUMMARY);
}

export function toolVerb(name: string, locale: CardLocale): string {
  const verb = Object.hasOwn(TOOL_VERBS, name) ? TOOL_VERBS[name] : undefined;
  return verb ? verb[locale === 'zh_cn' ? 0 : 1] : clip(name, MAX_LABEL);
}

/** What the agent itself says a call is for, such as the description of a dsh `bash` call. */
export function toolPurpose(input: unknown): string | undefined {
  const purpose = record(input)?.description;
  return typeof purpose === 'string' && purpose.trim()
    ? clip(redactSecrets(purpose).replaceAll(/\s+/gu, ' ').trim(), MAX_LABEL)
    : undefined;
}

/** One short line for a glance: the purpose when the agent gave one, else verb and target. */
export function toolGlance(name: string, input: unknown, locale: CardLocale): string {
  const purpose = toolPurpose(input);
  if (purpose) return purpose;
  const fields = record(input);
  const entry = fields && summaryEntry(fields);
  const target = entry
    ? PATH_KEYS.has(entry[0]) ? shortPath(entry[1]) : entry[1]
    : typeof input === 'string' ? input : '';
  const line = `${toolVerb(name, locale)} ${redactSecrets(target).replaceAll(/\s+/gu, ' ')}`;
  return clip(line.trim(), MAX_LABEL);
}
