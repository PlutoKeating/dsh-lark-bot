import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, md } from './kit.js';
import type { LocalizedText } from './settled-card.js';

export interface UpdateCardInput {
  scope: string;
  actorId: string;
  offerId: string;
  current: string;
  latest: string;
}

export function renderUpdateCard(input: UpdateCardInput): object {
  const decide = (decision: 'confirm' | 'cancel') => ({
    cmd: 'channel-upgrade',
    decision,
    offerId: input.offerId,
    scope: input.scope,
    actorId: input.actorId,
  });
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? `更新到 ${input.latest}？` : `Update to ${input.latest}?`;
    return {
      summary: title,
      header: header(title, 'blue', zh ? `当前 ${input.current}` : `Now ${input.current}`),
      body: body(
        md(zh ? '进行中的任务会中断，会话和设置都保留。' : 'Running tasks will stop. Sessions and settings stay.'),
        button(zh ? '更新' : 'Update', decide('confirm'), { type: 'primary' }),
        button(zh ? '暂不' : 'Not now', decide('cancel')),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function updateProgressText(targetVersion: string, startedAt: string, now = Date.now()): LocalizedText {
  const minutes = Math.floor((now - Date.parse(startedAt)) / 60_000);
  return minutes < 1
    ? {
        zh: `⬆️ 正在更新到 ${targetVersion}，完成后会告诉你`,
        en: `⬆️ Updating to ${targetVersion}; you will hear back when it is done`,
      }
    : {
        zh: `⬆️ 正在更新到 ${targetVersion}，已进行 ${minutes} 分钟，完成后会告诉你`,
        en: `⬆️ Updating to ${targetVersion} for ${minutes} min; you will hear back when it is done`,
      };
}
