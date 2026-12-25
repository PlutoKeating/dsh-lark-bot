import type { ApprovalOption } from '../adapters/types.js';
import { redactSecrets, truncateUtf8Safe } from '../config/security.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, fold, header, inlineCode, md } from './kit.js';
import { lastRemark, projectName, reminderLine, type TaskContext } from './task-context.js';
import { toolGlance, toolPurpose, toolVerb } from './tool-text.js';

export interface ApprovalCardInput {
  id: string;
  task: TaskContext;
  toolName: string;
  reason?: string | undefined;
  toolInput?: unknown;
  options: readonly ApprovalOption[];
  actionScope?: string;
}

/** Longer commands continue in the fold, and the card says so. */
const VISIBLE_BYTES = 800;
/** Arguments that decide what a call does, in the order a reader needs them. */
const TARGET_KEYS = ['command', 'cmd', 'file_path', 'filePath', 'path', 'url'];
const DIRECTORY_KEYS = ['workdir', 'cwd'];

/** Approval card: what is about to happen, then allow or reject. */
export function renderApprovalCard(input: ApprovalCardInput): object {
  const allow = input.options.some(({ kind }) => kind === 'allow_once' || kind === 'allow_always');
  const reject = input.options.some(({ kind }) => kind === 'reject_once' || kind === 'reject_always');
  const decide = (outcome: 'allow' | 'reject') => ({
    cmd: 'approve',
    id: input.id,
    outcome,
    ...(input.actionScope ? { scope: input.actionScope } : {}),
  });

  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const verb = toolVerb(input.toolName, locale);
    const known = verb !== input.toolName;
    return {
      summary: `${projectName(input.task)} · ${zh ? '等你确认' : 'Needs approval'} · ${toolGlance(input.toolName, input.toolInput, locale)}`,
      header: header(
        zh
          ? known ? `允许${verb}？` : `允许使用 ${verb}？`
          : known ? `Allow “${verb}”?` : `Allow ${verb}?`,
        'orange',
        projectName(input.task),
      ),
      body: body(
        ...reminderLine(input.task, locale),
        ...details(input, locale),
        ...(allow ? [button(zh ? '允许' : 'Allow', decide('allow'), { type: 'primary' })] : []),
        ...(reject ? [button(zh ? '拒绝' : 'Reject', decide('reject'))] : []),
        ...(input.actionScope
          ? [button(
              zh ? '这个会话以后都不问' : 'Never ask again here',
              { cmd: 'console', scope: input.actionScope, line: '/permission bypass', quiet: true },
              {
                type: 'text',
                confirm: {
                  title: zh ? '全部放行？' : 'Bypass all permissions?',
                  text: zh
                    ? '这个会话的所有命令会直接执行，不再审批，也不受文件沙箱限制。需要管理员操作。'
                    : 'Every command in this conversation will run without approval and without the file sandbox. Admins only.',
                },
              },
            )]
          : []),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

function details(input: ApprovalCardInput, locale: CardLocale): object[] {
  const zh = locale === 'zh_cn';
  const purpose = toolPurpose(input.toolInput);
  const lines = [purpose ?? lastRemark(input.task), input.reason ? safeText(input.reason, 2048, locale) : undefined]
    .filter((line): line is string => Boolean(line));
  if (input.toolInput === undefined) {
    return [md([...lines, zh ? '具体内容见上面的进度卡。' : 'See the progress card above for details.'].join('\n'))];
  }
  const fields = input.toolInput && typeof input.toolInput === 'object' && !Array.isArray(input.toolInput)
    ? input.toolInput as Record<string, unknown>
    : undefined;
  const targetKey = fields && TARGET_KEYS.find((key) => typeof fields[key] === 'string' && fields[key]);
  if (!fields || !targetKey) return [md([...lines, code(input.toolInput, 4000, locale)].join('\n'))];

  const target = fields[targetKey] as string;
  const directoryKey = DIRECTORY_KEYS.find((key) => typeof fields[key] === 'string' && fields[key]);
  if (directoryKey) lines.push(`📁 ${inlineCode(redactSecrets(fields[directoryKey] as string))}`);
  const shown = new Set([targetKey, directoryKey, 'description', 'timeout']);
  const cut = Buffer.byteLength(redactSecrets(target), 'utf8') > VISIBLE_BYTES;
  const more = cut || Object.keys(fields).some((key) => !shown.has(key));
  return [
    md([...lines, code(target, VISIBLE_BYTES, locale)].join('\n')),
    ...(more
      ? [fold(
          cut ? zh ? '⚠️ 内容较长，展开看全部' : '⚠️ Long content: open to read all of it' : zh ? '其他参数' : 'Other arguments',
          md(code(input.toolInput, 4000, locale)),
        )]
      : []),
  ];
}

function code(value: unknown, maxBytes: number, locale: CardLocale): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return ['```', safeText(text, maxBytes, locale).replaceAll('```', '``\u200b`'), '```'].join('\n');
}

function safeText(text: string, maxBytes: number, locale: CardLocale): string {
  const redacted = redactSecrets(text);
  const truncated = truncateUtf8Safe(redacted, maxBytes);
  return Buffer.byteLength(redacted, 'utf8') > maxBytes
    ? `${truncated}\n${locale === 'zh_cn' ? '…（已截断）' : '… (truncated)'}`
    : truncated;
}
