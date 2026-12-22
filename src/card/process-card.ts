import { redactSecrets } from '../config/security.js';
import type { CardDensity } from './density.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, clip, fold, inlineCode, note, text } from './kit.js';
import { summarizeToolInput, toolGlance, toolPurpose, toolVerb } from './tool-text.js';

/** Feishu rejects cards above 30 KB; a full card continues in the next one. */
const CARD_BYTES = 22_000;
const MAX_STEPS = 40;
const MAX_NAME = 80;
const MAX_OUTPUT = 400;
const MAX_PREVIEW = 200;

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

const STEP_ICONS = { running: '⏳', done: '✅', error: '⚠️' } as const;

function stepLine(step: ProcessStep, density: CardDensity, locale: CardLocale, halted = false): string {
  const icon = halted && step.status === 'running' ? '⏹' : STEP_ICONS[step.status];
  const head = `${icon} **${toolPurpose(step.input) ?? toolVerb(step.name, locale)}**`;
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

/** The one line people read: what is happening now, or how the work ended. */
function title(state: ProcessCardState, now: number, locale: CardLocale): string {
  const zh = locale === 'zh_cn';
  const elapsed = formatDuration((state.endedAtMs ?? now) - state.startedAtMs);
  const count = state.steps.length;
  const steps = zh ? `${count} 步` : `${count} ${count === 1 ? 'step' : 'steps'}`;
  const parts = {
    running: [activity(state, locale)],
    done: count === 0 ? [zh ? '💭 已思考' : '💭 Thought'] : [`✅ ${steps}`],
    interrupted: [zh ? '⏹ 已停止' : '⏹ Stopped'],
    error: [zh ? '⚠️ 运行失败' : '⚠️ Failed'],
    idle_timeout: [zh ? '⏱ 长时间无响应，已停止' : '⏱ Stopped after no response'],
  }[state.outcome];
  return [...parts, elapsed].join(' · ');
}

function activity(state: ProcessCardState, locale: CardLocale): string {
  const zh = locale === 'zh_cn';
  if (state.phase === 'responding') return zh ? '✍️ 正在回复' : '✍️ Replying';
  const running = state.steps.filter((step) => step.status === 'running').at(-1);
  return running
    ? `⏳ ${toolGlance(running.name, running.input, locale)}`
    : zh ? '🧠 正在思考' : '🧠 Thinking';
}

/** Shown only when the work is not moving as expected. */
function trouble(state: ProcessCardState, now: number, locale: CardLocale): string | undefined {
  const zh = locale === 'zh_cn';
  if (state.retrying) return zh ? '模型请求失败，正在重试' : 'The model request failed; retrying';
  const idle = now - state.lastActivityMs;
  if (idle < 60_000) return undefined;
  return zh ? `${formatDuration(idle)}没有新动静` : `Quiet for ${formatDuration(idle)}`;
}

function stepsText(state: ProcessCardState, density: CardDensity, locale: CardLocale): string {
  const halted = state.outcome !== 'running' && state.outcome !== 'done';
  return state.steps.map((step) => stepLine(step, density, locale, halted)).join('\n');
}

function content(
  state: ProcessCardState,
  density: CardDensity,
  now: number,
  locale: CardLocale,
  collapsible: boolean,
): Record<string, unknown> {
  const zh = locale === 'zh_cn';
  const heading = title(state, now, locale);
  const elements: object[] = [];
  if (state.owner) elements.push(note(`👤 ${clip(state.owner, MAX_NAME)}`));
  if (state.steps.length === 0) {
    elements.push(state.outcome === 'running' ? text(heading) : note(heading));
  } else if (collapsible) {
    elements.push({ ...fold(heading, note(stepsText(state, density, locale))), element_id: 'steps' });
  } else {
    elements.push(text(heading), note(stepsText(state, density, locale)));
  }
  if (state.outcome === 'running') {
    const problem = trouble(state, now, locale);
    if (problem) elements.push(note(problem));
    const tail = state.preview?.trim();
    if (tail) elements.push(text(tail.length > MAX_PREVIEW ? `…${tail.slice(-MAX_PREVIEW)}` : tail));
    elements.push(button(zh ? '停止' : 'Stop', { cmd: 'stop', scope: state.scope, runId: state.runId }, { size: 'medium' }));
  }
  return body(...elements);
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
    body: content(state, options.density, options.now, locale, options.collapsible !== false),
  });
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

/** Whether another step still fits, so long work continues in a new card instead of dropping steps. */
export function hasRoomForStep(state: ProcessCardState, density: CardDensity): boolean {
  return state.steps.length < MAX_STEPS &&
    Buffer.byteLength(stepsText(state, density, 'zh_cn'), 'utf8') < CARD_BYTES;
}
