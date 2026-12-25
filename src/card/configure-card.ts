import type { AgentCommand } from '../commands/catalog.js';
import { redactSecrets } from '../config/security.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, clip, header, inlineCode, md } from './kit.js';
import { projectName, reminderLine, type TaskContext } from './task-context.js';

export interface ConfigureCardInput {
  id: string;
  scope: string;
  task: TaskContext;
  /** What the change is for, in the agent's words. */
  description: string;
  commands: readonly AgentCommand[];
}

const BYPASS = /^\/permission bypass\b/iu;

/** The setting in plain words, then the exact command that will run. */
export function commandLine({ title, line }: AgentCommand, locale: CardLocale): string {
  return `**${locale === 'zh_cn' ? title.zh : title.en}** ${inlineCode(redactSecrets(line))}`;
}

/** The agent asks to change the bot's own settings: why, what exactly, then yes or no. */
export function renderConfigureCard(input: ConfigureCardInput): object {
  const decide = (outcome: 'allow' | 'reject') =>
    ({ cmd: 'approve', id: input.id, outcome, scope: input.scope });
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const description = clip(redactSecrets(input.description), 500);
    return {
      summary: `${projectName(input.task)} · ${t('Agent 想改设置', 'The agent wants to change settings')} · ${clip(description, 60)}`,
      header: header(t('Agent 想改设置', 'Change these settings?'), 'orange', projectName(input.task)),
      body: body(
        ...reminderLine(input.task, locale),
        md([description, ...input.commands.map((command) => commandLine(command, locale))].join('\n')),
        ...(input.commands.some(({ line }) => BYPASS.test(line))
          ? [md(t(
              '⚠️ 全部放行后，所有命令直接执行，不再审批，也不受文件沙箱限制。',
              '⚠️ With everything bypassed, every command runs without approval and without the file sandbox.',
            ))]
          : []),
        button(t('同意', 'Approve'), decide('allow'), { type: 'primary' }),
        button(t('不同意', 'Decline'), decide('reject')),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
