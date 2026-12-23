import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, md } from './kit.js';

export interface RestartCardInput {
  scope: string;
  actorId: string;
  offerId: string;
  /** Tasks running anywhere in this bot. */
  running: number;
}

export function renderRestartCard(input: RestartCardInput): object {
  const decide = (decision: 'confirm' | 'cancel') => ({
    cmd: 'restart', decision, offerId: input.offerId, scope: input.scope, actorId: input.actorId,
  });
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('重启机器人？', 'Restart the bot?');
    return {
      summary: title,
      header: header(title, 'orange'),
      body: body(
        md(input.running > 0
          ? t(`进行中的 ${String(input.running)} 个任务会中断，会话和设置都保留。`, `${String(input.running)} running task(s) will stop. Sessions and settings stay.`)
          : t('会话和设置都保留，好了会告诉你。', 'Sessions and settings stay. You will hear back when it is done.')),
        button(t('重启', 'Restart'), decide('confirm'), { type: 'primary' }),
        button(t('暂不', 'Not now'), decide('cancel')),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
