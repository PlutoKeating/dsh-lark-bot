import type { ExecutionMode } from '../bot/execution-mode-store.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header } from './kit.js';

export interface ExecutionModeCardInput {
  scope: string;
  actorId: string;
  current: ExecutionMode;
}

export const EXECUTION_MODE_NAMES: Record<ExecutionMode, { zh: string; en: string }> = {
  quick: { zh: '快速', en: 'Quick' },
  balanced: { zh: '均衡', en: 'Balanced' },
  deep: { zh: '深入', en: 'Deep' },
};

const PURPOSE: Record<ExecutionMode, { zh: string; en: string }> = {
  quick: { zh: '简单问题', en: 'simple questions' },
  balanced: { zh: '大多数任务', en: 'most tasks' },
  deep: { zh: '复杂任务', en: 'complex work' },
};

export function renderExecutionModeCard(input: ExecutionModeCardInput): object {
  const variant = (locale: CardLocale) => {
    const key = locale === 'zh_cn' ? 'zh' : 'en';
    const title = key === 'zh' ? '任务强度' : 'Effort';
    return {
      summary: title,
      header: header(title, 'blue'),
      body: body(...(Object.keys(EXECUTION_MODE_NAMES) as ExecutionMode[]).map((mode) => button(
        `${mode === input.current ? '✓ ' : ''}${EXECUTION_MODE_NAMES[mode][key]} · ${PURPOSE[mode][key]}`,
        { cmd: 'execution-mode', mode, scope: input.scope, actorId: input.actorId },
        mode === input.current ? { type: 'primary' } : {},
      ))),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
