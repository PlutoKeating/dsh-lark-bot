import { redactSecrets } from '../config/security.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, clip, form, header, input as textInput, md, note, select } from './kit.js';
import { projectName, reminderLine, type TaskContext } from './task-context.js';

export type QuestionKind = 'single' | 'multi' | 'text';

export interface QuestionCardInput {
  id: string;
  kind: QuestionKind;
  task: TaskContext;
  /** What came up that makes the question necessary. */
  background?: string;
  question: string;
  options?: string[];
  placeholder?: string;
  actionScope?: string;
}

/** More choices than this scroll off a phone screen as buttons. */
const MAX_CHOICE_BUTTONS = 6;
/** Half-width characters that fit on one line of a full-width phone button. */
const CHOICE_WIDTH = 32;

function displayWidth(value: string): number {
  return [...value].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e7f ? 2 : 1), 0);
}

/**
 * Question card. A short single choice is answered with one tap; everything
 * else is a form, because schema 2.0 returns entered values only from a form.
 */
export function renderQuestionCard(input: QuestionCardInput): object {
  const options = (input.options ?? []).map((option) => option.replaceAll(/\s+/gu, ' ').trim());
  const scope = input.actionScope ? { scope: input.actionScope } : {};
  // Labels too long for a button or a dropdown row are spelled out above it.
  const spellOut = input.kind !== 'text' && options.some((option) => displayWidth(option) > CHOICE_WIDTH);
  const labels = options.map((option, index) => spellOut ? `${index + 1}. ${clip(option, 24)}` : option);
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const [ask = '', ...details] = redactSecrets(input.question).split('\n');
    const question = [
      input.background && !ask.includes('**') ? `**${ask}**` : ask,
      ...details,
      ...(spellOut ? ['', ...options.map((option, index) => `${index + 1}. ${option}`)] : []),
    ].join('\n');
    const tapToAnswer = input.kind === 'single' && options.length <= MAX_CHOICE_BUTTONS;
    const answer = input.kind === 'text'
      ? textInput('answer', input.placeholder ?? (zh ? '输入回答' : 'Your answer'))
      : select({
          name: 'answer',
          multiple: input.kind === 'multi',
          placeholder: input.kind === 'multi' ? zh ? '可多选' : 'Choose one or more' : zh ? '请选择' : 'Choose',
          options: labels.map((label, index) => [`option-${index}`, label] as const),
        });
    return {
      summary: clip(`${projectName(input.task)} · ${zh ? '等你回答' : 'Needs an answer'} · ${redactSecrets(input.question).replaceAll(/\s+/gu, ' ')}`, 80),
      header: header(
        input.kind === 'text'
          ? zh ? '请你回答' : 'Your answer?'
          : zh ? '请你选择' : 'Your choice?',
        'orange',
        projectName(input.task),
      ),
      body: body(
        ...reminderLine(input.task, locale),
        ...(input.background ? [md(redactSecrets(input.background))] : []),
        md(question),
        ...(tapToAnswer
          ? labels.map((label, index) =>
              button(label, { cmd: 'question-submit', answer: `option-${index}`, id: input.id, ...scope }))
          : [form(
              `form-${input.id}`,
              answer,
              button(zh ? '提交' : 'Submit', { cmd: 'question-submit', id: input.id, ...scope }, {
                type: 'primary', submitAs: `btn-submit-${input.id}`,
              }),
            )]),
        ...(input.kind === 'text'
          ? []
          : [note(zh ? '都不合适？回复这张卡片说明' : 'None of these? Reply to this card')]),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

/**
 * Normalize a card action value into an answer for the question kind.
 * `answer` shapes: string (text / single select) or string[] (multi select).
 */
export function extractQuestionAnswer(
  kind: QuestionKind,
  value: unknown,
  options?: string[],
): string | string[] | undefined {
  const answer = value;
  if (kind === 'text') {
    return typeof answer === 'string' && answer.trim() ? answer.trim() : undefined;
  }
  const selected = Array.isArray(answer)
    ? answer.map((item) => String(item))
    : typeof answer === 'string' && answer
      ? [answer]
      : [];
  if (selected.length === 0) return undefined;
  const labels = options ?? [];
  const resolved = selected.map((item) => {
    const match = /^option-(\d+)$/.exec(item);
    if (match) {
      const index = Number(match[1]);
      return labels[index] ?? item;
    }
    return item;
  });
  return kind === 'single' ? resolved[0] : resolved;
}
