import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, md } from './kit.js';
import { projectName, taskReminder, type TaskContext } from './task-context.js';

/** More than this reads as a wall on a phone. */
const MAX_LISTED = 5;

export interface RestartCardInput {
  scope: string;
  actorId: string;
  offerId: string;
  /** Running tasks the reader of this chat may see. */
  running: readonly TaskContext[];
  /** Tasks of other conversations, which this chat only learns the number of. */
  elsewhere: number;
}

export function renderRestartCard(input: RestartCardInput): object {
  const decide = (decision: 'confirm' | 'cancel') => ({
    cmd: 'restart', decision, offerId: input.offerId, scope: input.scope, actorId: input.actorId,
  });
  const more = Math.max(0, input.running.length - MAX_LISTED);
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('重启机器人？', 'Restart the bot?');
    return {
      summary: title,
      header: header(title, 'orange'),
      body: body(
        md(input.running.length + input.elsewhere > 0
          ? [
              t('这些任务会中断，会话和设置都保留：', 'These tasks will stop. Sessions and settings stay:'),
              ...input.running.slice(0, MAX_LISTED).map((task) =>
                `- **${projectName(task)}** ${taskReminder(task, locale) ?? ''}`.trimEnd()),
              ...(more > 0
                ? [t(`- 还有 ${more} 个`, `- ${more} more`)]
                : []),
              ...(input.elsewhere > 0
                ? [t(`- 其他会话里的 ${input.elsewhere} 个任务`, `- ${input.elsewhere} task(s) in other conversations`)]
                : []),
            ].join('\n')
          : t('会话和设置都保留，好了会告诉你。', 'Sessions and settings stay. You will hear back when it is done.')),
        button(t('重启', 'Restart'), decide('confirm'), { type: 'primary' }),
        button(t('暂不', 'Not now'), decide('cancel')),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
