import type { SinkMessage } from './types.js';

/**
 * Render a plain-text (markdown-free) notification body shared by the
 * stateless, push-only sinks (Telegram Bot API, WeCom group robot webhook).
 * There is no per-viewer language on these channels, so we keep the bilingual
 * pair, stripping feishu markdown noise (backticks,
 * bold/italic markers) that would otherwise render as raw symbols.
 */
export function renderSinkText(message: SinkMessage): string {
  return `${stripMarkdown(message.title.zh)}\n\n${stripMarkdown(message.title.en)}`;
}

/** True when the destination requires HTML escapable text (Telegram `parse_mode=HTML`). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Strip the feishu/telegram markdown symbols used in notification titles. */
export function stripMarkdown(value: string): string {
  return value
    .replaceAll('`', '')
    .replaceAll('**', '')
    .replaceAll('*', '');
}
