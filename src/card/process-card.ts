import { redactSecrets } from '../config/security.js';
import type { CardDensity } from './density.js';
import { localizedCard, type CardLocale } from './i18n.js';

/** Feishu rejects cards above 30 KB; a full card continues in the next one. */
const CARD_BYTES = 22_000;
const MAX_STEPS = 40;
const MAX_NAME = 80;
const MAX_SUMMARY = 160;
const MAX_OUTPUT = 400;
const MAX_PREVIEW = 500;

export interface ProcessStep {
  id: string;
  name: string;
  input: unknown;
  status: 'running' | 'done' | 'error';
  output?: string;
}

export type ProcessPhase = 'thinking' | 'tool' | 'responding';
export type ProcessOutcome = 'running' | 'done' | 'interrupted' | 'error' | 'idle_timeout';

/** One folded stretch of agent work between two messages. */
export interface ProcessCardState {
  steps: ProcessStep[];
  phase: ProcessPhase;
  outcome: ProcessOutcome;
  startedAtMs: number;
  endedAtMs?: number;
  lastActivityMs: number;
  /** Tail of the message being written; it is sent as a bubble once complete. */
  preview?: string;
  retrying?: boolean;
  /** Visible owner marker for member-isolated group runs. */
  owner?: string;
  scope: string;
  runId: string;
}

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function note(content: string): object {
  return { tag: 'markdown', content, text_size: 'notation' };
}

function plain(content: string): object {
  return { tag: 'div', text: { tag: 'plain_text', content, text_size: 'notation', text_color: 'grey' } };
}

/** Keep arbitrary tool text inside one inline code span. */
function inlineCode(value: string): string {
  return `\`${value.replaceAll('`', "'").replaceAll(/\s+/gu, ' ').trim()}\``;
}

const SUMMARY_KEYS = [
  'command', 'cmd', 'file_path', 'filePath', 'path', 'pattern', 'query', 'url',
  'question', 'plan', 'description', 'prompt', 'title', 'name', 'message',
];

/** The one argument that tells a reader what a tool call is about. */
export function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return clip(redactSecrets(input), MAX_SUMMARY);
  if (!input || typeof input !== 'object') return '';
  const record = input as Record<string, unknown>;
  const key = SUMMARY_KEYS.find((candidate) =>
    typeof record[candidate] === 'string' && record[candidate].trim() !== '');
  const value = key === undefined ? JSON.stringify(record) : record[key] as string;
  return value === '{}' ? '' : clip(redactSecrets(value), MAX_SUMMARY);
}

const STEP_ICONS = { running: '⏳', done: '✅', error: '⚠️' } as const;

function stepLine(step: ProcessStep, density: CardDensity, halted = false): string {
  const icon = halted && step.status === 'running' ? '⏹' : STEP_ICONS[step.status];
  const head = `${icon} **${clip(step.name, MAX_NAME)}**`;
  if (density === 'compact') return head;
  const summary = summarizeToolInput(step.input);
  const line = summary ? `${head} ${inlineCode(summary)}` : head;
  const showOutput = step.output?.trim() && (density === 'detailed' || step.status === 'error');
  return showOutput
    ? `${line}\n${inlineCode(clip(redactSecrets(step.output!.trim()), MAX_OUTPUT))}`
    : line;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

function title(state: ProcessCardState, now: number, locale: CardLocale): string {
  const zh = locale === 'zh_cn';
  const elapsed = formatDuration((state.endedAtMs ?? now) - state.startedAtMs);
  const failed = state.steps.filter((step) => step.status === 'error').length;
  const count = state.steps.length;
  const steps = count === 0 ? '' : zh ? `${count} 步 · ` : `${count} ${count === 1 ? 'step' : 'steps'} · `;
  const errors = failed === 0 ? '' : zh ? ` · ${failed} 步报错` : ` · ${failed} failed`;
  const label = {
    running: zh ? '⚙️ 进行中' : '⚙️ Working',
    done: count === 0 ? zh ? '💭 已思考' : '💭 Thought' : '✅',
    interrupted: zh ? '⏹ 已停止' : '⏹ Stopped',
    error: zh ? '⚠️ 运行失败' : '⚠️ Failed',
    idle_timeout: zh ? '⏱ 长时间无响应，已停止' : '⏱ Stopped after no response',
  }[state.outcome];
  const separator = state.outcome === 'done' ? ' ' : ' · ';
  return `${label}${separator}${steps}${elapsed}${errors}`;
}

function activity(state: ProcessCardState, now: number, density: CardDensity, locale: CardLocale): object {
  const zh = locale === 'zh_cn';
  const running = state.steps.filter((step) => step.status === 'running').at(-1);
  let text = state.phase === 'responding'
    ? zh ? '✍️ 正在写回复' : '✍️ Writing a reply'
    : running
      ? stepLine(running, density)
      : zh ? '🧠 正在思考' : '🧠 Thinking';
  if (state.retrying) text += zh ? ' · 模型请求失败，正在重试' : ' · Model request failed, retrying';
  const idle = now - state.lastActivityMs;
  if (idle >= 60_000) {
    text += zh ? ` · ${formatDuration(idle)}没有新动静` : ` · quiet for ${formatDuration(idle)}`;
  }
  return note(text);
}

function stepsText(state: ProcessCardState, density: CardDensity): string {
  const halted = state.outcome !== 'running' && state.outcome !== 'done';
  return state.steps.map((step) => stepLine(step, density, halted)).join('\n');
}

function body(
  state: ProcessCardState,
  density: CardDensity,
  now: number,
  locale: CardLocale,
  collapsible: boolean,
): Record<string, unknown> {
  const heading = title(state, now, locale);
  const elements: object[] = [];
  if (state.owner) elements.push(note(`👤 ${clip(state.owner, MAX_NAME)}`));
  if (state.steps.length === 0) {
    elements.push(note(heading));
  } else if (collapsible) {
    elements.push({
      tag: 'collapsible_panel',
      element_id: 'steps',
      expanded: false,
      header: {
        title: { tag: 'plain_text', content: heading },
        icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined' },
        icon_position: 'right',
        icon_expanded_angle: -180,
      },
      border: { color: 'grey', corner_radius: '6px' },
      elements: [note(stepsText(state, density))],
    });
  } else {
    elements.push(note(heading), note(stepsText(state, density)));
  }
  if (state.outcome === 'running') {
    elements.push(activity(state, now, density, locale));
    if (state.preview?.trim()) {
      const tail = state.preview.trim();
      elements.push(plain(tail.length > MAX_PREVIEW ? `…${tail.slice(-MAX_PREVIEW)}` : tail));
    }
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: locale === 'zh_cn' ? '⏹ 停止' : '⏹ Stop' },
      type: 'danger',
      size: 'small',
      value: { cmd: 'stop', scope: state.scope, runId: state.runId },
    });
  }
  return { elements };
}

export interface ProcessCardOptions {
  density: CardDensity;
  now: number;
  /** False for tenants whose API rejects the folding component. */
  collapsible?: boolean;
}

export function renderProcessCard(state: ProcessCardState, options: ProcessCardOptions): object {
  const variant = (locale: CardLocale) => ({
    summary: title(state, options.now, locale),
    body: body(state, options.density, options.now, locale, options.collapsible !== false),
  });
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

/** Whether another step still fits, so long work continues in a new card instead of dropping steps. */
export function hasRoomForStep(state: ProcessCardState, density: CardDensity): boolean {
  return state.steps.length < MAX_STEPS &&
    Buffer.byteLength(stepsText(state, density), 'utf8') < CARD_BYTES;
}
