import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONSOLE_PAGES, renderConsoleCard } from '../../src/card/console-card.js';
import { renderApprovalCard } from '../../src/card/approval-card.js';
import {
  renderConfigHubCard, renderWizardConfirmStepCard, renderWizardOptionsCard, renderWizardTextStepCard,
} from '../../src/card/config-cards.js';
import { renderConfigureCard } from '../../src/card/configure-card.js';
import { agentCommand } from '../../src/commands/catalog.js';
import { renderExecutionModeCard } from '../../src/card/execution-mode-card.js';
import { renderPlanApprovalCard } from '../../src/card/plan-approval-card.js';
import { renderProcessCard } from '../../src/card/process-card.js';
import { renderQuestionCard } from '../../src/card/question-card.js';
import { renderSecretCard } from '../../src/card/secret-card.js';
import { renderProjectChoiceCard, renderProjectOpenedCard, renderProjectWelcomeCard } from '../../src/card/project-card.js';
import { renderStatusCard } from '../../src/card/status-card.js';
import { renderUpdateCard } from '../../src/card/update-card.js';

type Node = Record<string, any>;

const provider = (id: string, models: number) => ({
  id, displayName: id, namespace: id, configured: true, credentialRef: 'KEY', credentialReady: false, managed: false,
  models: Array.from({ length: models }, (_, index) => ({
    id: `model-${index}`, name: undefined, contextWindow: undefined, maxTokens: undefined,
  })),
});
const options = (count: number) => Array.from({ length: count }, (_, index) => ({ label: `o${index}`, value: `o${index}` }));

const task = { cwd: '/work/shop', doing: 'd', request: 'r', lastSaid: 's' };
const project = { chatId: 'oc_project', name: 'shop', cwd: '/work/shop', members: ['ou_owner'], lastOpened: 1 };
const cards: Record<string, object> = {
  'project opened': renderProjectOpenedCard(project, 'https://example.test', 'ou_other'),
  'project opened, bot kept out': renderProjectOpenedCard(project, 'https://example.test', 'ou_admin', 'oc_scope'),
  'project welcome': renderProjectWelcomeCard(project, { noAt: false, complete: false, url: 'https://example.test' }),
  'project choice': renderProjectChoiceCard('shop', [project, { name: 'shop', cwd: '/old/shop' }], 'oc'),
  ...Object.fromEntries(CONSOLE_PAGES.flatMap((page) => [0, 2].map((running) => [`console ${page} ${running}`, renderConsoleCard({
    page, scope: 'oc', group: true, cwd: '/home/me/app', model: 'p/m', running,
    permission: { current: 'allow', inherits: false, global: 'ask' }, busyMode: 'steer', executionMode: 'balanced',
    density: 'standard', notifications: 'off', language: 'zh', isolation: 'topic', concurrency: 6, timeoutMinutes: 5,
    projects: [{ name: 'web', cwd: '/web' }], roles: [{ id: 'r', name: 'R' }], role: 'R',
  })]))),
  process: renderProcessCard({
    steps: [{ id: '1', name: 'bash', input: { command: 'pnpm test' }, status: 'running' }],
    phase: 'tool', outcome: 'running', startedAtMs: 0, lastActivityMs: 0, preview: 'text', scope: 's', runId: 'r',
  }, { density: 'standard', now: 90_000 }),
  approval: renderApprovalCard({
    task, id: 'a', toolName: 'bash', reason: undefined, toolInput: { command: 'ls', run_in_background: true }, actionScope: 'oc',
    options: [{ optionId: 'y', name: 'y', kind: 'allow_once' }, { optionId: 'n', name: 'n', kind: 'reject_once' }],
  }),
  ...Object.fromEntries((['single', 'multi', 'text'] as const).flatMap((kind) => [2, 9].map((count) => [
    `question ${kind} ${count}`,
    renderQuestionCard({ task, id: 'q', kind, question: 'Which?', options: options(count).map(({ label }) => label) }),
  ]))),
  configure: renderConfigureCard({
    task, id: 'c', scope: 'oc', description: 'why', commands: [agentCommand('/permission bypass')!, agentCommand('/mode deep')!],
  }),
  plan: renderPlanApprovalCard({ task, summary: 's', id: 'p', actionScope: 'oc' }),
  mode: renderExecutionModeCard({ scope: 'oc', actorId: 'ou', current: 'deep' }),
  update: renderUpdateCard({ scope: 'oc', actorId: 'ou', offerId: 'o', current: '1.0.0', latest: '1.1.0' }),
  secret: renderSecretCard({ id: 's', scope: 'oc', ownerId: 'ou', target: 'dsh-credential', reference: 'K', purpose: 'p', createdAt: 1 }, task),
  hub: renderConfigHubCard({ providers: [provider('a', 9), provider('b', 1)], defaultSelection: undefined, currentModel: 'm', currentSelection: 'a/model-1' }),
  ...Object.fromEntries([3, 9].map((count) => [`wizard ${count}`, renderWizardOptionsCard({ flow: 'f', step: 0, question: '?', options: options(count) })])),
  'wizard text': renderWizardTextStepCard({ flow: 'f', step: 1, question: '?', hint: 'h', problem: 'bad' }),
  'wizard confirm': renderWizardConfirmStepCard({ flow: 'f', step: 2, summary: 's' }),
  status: renderStatusCard({
    scope: 'oc', isolation: 'p2p', directory: '/app', model: 'm', running: 0, queued: 0,
    pending: { approvals: 1, questions: 0, plans: 0 }, permission: 'allow',
  }),
};

const CONTROLS = new Set(['button', 'select_static', 'multi_select_static', 'input']);

function find(value: unknown, match: (node: Node) => boolean): Node[] {
  if (Array.isArray(value)) return value.flatMap((item) => find(item, match));
  if (!value || typeof value !== 'object') return [];
  const node = value as Node;
  return [...(match(node) ? [node] : []), ...Object.values(node).flatMap((child) => find(child, match))];
}

describe('every card on a phone', () => {
  it.each(Object.entries(cards))('%s gives each control a full-width row', (_name, card) => {
    for (const row of find(card, ({ tag }) => tag === 'column_set')) {
      expect(find(row, ({ tag }) => tag === 'button')).toHaveLength(0);
      expect(find(row, ({ tag }) => CONTROLS.has(tag)).length).toBeLessThanOrEqual(1);
    }
    const controls = find(card, ({ tag }) => CONTROLS.has(tag));
    for (const control of controls) expect(control.width).toBe('fill');
    expect(controls.length).toBeLessThanOrEqual(7);
  });

  it.each(Object.entries(cards))('%s names every control inside a form, uniquely', (_name, card) => {
    const names = find(card, ({ tag }) => tag === 'form')
      .flatMap((form) => find(form.elements, ({ tag }) => CONTROLS.has(tag)).map(({ name }) => name as string));
    expect(names.every(Boolean)).toBe(true);
    // The workspace page has two forms whose inputs share the callback field `value`.
    const inputs = names.filter((name) => name !== 'value');
    expect(new Set(inputs).size).toBe(inputs.length);
  });

  it('has one place that builds buttons and columns', () => {
    const directory = new URL('../../src/card/', import.meta.url);
    const builders = readdirSync(directory).filter((file) =>
      /tag: '(?:button|column_set|select_static)'/u.test(readFileSync(new URL(file, directory), 'utf8')));
    expect(builders).toEqual(['kit.ts']);
  });
});
