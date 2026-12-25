import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';
import { ProjectActivities } from '../../src/bot/project-activity.js';
import { QuestionRegistry } from '../../src/bot/questions.js';
import { ProjectOverview } from '../../src/bridge/project-overview.js';
import { WorkspaceStore } from '../../src/workspace/store.js';

function activities() {
  const workspaces = new WorkspaceStore(':memory:');
  for (const name of ['shop', 'web', 'api']) {
    workspaces.bindProject({ chatId: `oc_${name}`, name, cwd: `/work/${name}`, members: ['ou_me'], lastOpened: 1 });
  }
  const activeRuns = new ActiveRuns();
  const approvals = new ApprovalRegistry();
  const questions = new QuestionRegistry();
  const plans = new PlanApprovalRegistry();
  const onChange = vi.fn();
  const clock = { now: 0 };
  const all = new ProjectActivities({ workspaces, activeRuns, approvals, questions, plans }, onChange, () => clock.now);
  const start = (scope: string, runId: string) => {
    const run = { runId, workspaceCwd: '/w', request: runId, stop: async () => {} };
    activeRuns.set(scope, run);
    return run as typeof run & { outcome?: 'completed' | 'failed' };
  };
  const states = (person = 'ou_me') => all.of(person).map(({ project, state, waitingFor, running }) =>
    [project.name, waitingFor ?? state, running]);
  return { all, activeRuns, approvals, questions, plans, onChange, clock, start, states, workspaces };
}

describe('ProjectActivities', () => {
  it('puts what waits for a person first and leaves idle projects out', async () => {
    const { activeRuns, all, onChange, plans, questions, start, states, workspaces } = activities();
    const done = start('oc_api', 'a');
    done.outcome = 'completed';
    activeRuns.delete('oc_api', 'a');
    start('oc_web', 'b');
    start('oc_web:omt_1', 'c');
    start('oc_shop:omt_1', 'd');
    const plan = plans.register('oc_shop:omt_1', 'session');
    expect(states()).toEqual([['shop', 'plan', 1], ['web', 'running', 2], ['api', 'completed', 0]]);
    expect(all.of('ou_me')[0]!.task?.request).toBe('d');
    expect(all.waitingChats()).toEqual(['oc_shop']);

    onChange.mockClear();
    plans.resolve('oc_shop:omt_1', plan.id, { decision: 'approved' });
    expect(onChange).toHaveBeenCalled();
    questions.register('oc_web', { kind: 'text', question: '?' });
    expect(states()).toEqual([['web', 'question', 2], ['shop', 'running', 1], ['api', 'completed', 0]]);

    expect(states('ou_other')).toEqual([]);
    workspaces.joinProject('oc_web', 'ou_other');
    expect(states('ou_other')).toEqual([['web', 'question', 2]]);
  });

  it('does not let a success elsewhere in the project hide a failure', () => {
    const { activeRuns, clock, start, states } = activities();
    start('oc_shop:omt_1', 'a').outcome = 'failed';
    start('oc_shop:omt_2', 'b').outcome = 'completed';
    activeRuns.delete('oc_shop:omt_1', 'a');
    clock.now = 1;
    activeRuns.delete('oc_shop:omt_2', 'b');
    expect(states()).toEqual([['shop', 'failed', 0]]);
    start('oc_shop:omt_1', 'c').outcome = 'completed';
    activeRuns.delete('oc_shop:omt_1', 'c');
    expect(states()).toEqual([['shop', 'completed', 0]]);
  });

  it('forgets a result when the project starts again, was stopped, or after a while', async () => {
    const { activeRuns, clock, start, states } = activities();
    start('oc_shop', 'a').outcome = 'failed';
    activeRuns.delete('oc_shop', 'a');
    expect(states()).toEqual([['shop', 'failed', 0]]);
    clock.now = 13 * 60 * 60_000;
    expect(states()).toEqual([]);
    clock.now = 0;
    start('oc_shop', 'b');
    await activeRuns.interrupt('oc_shop');
    expect(states()).toEqual([]);
  });
});

describe('ProjectOverview', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-lark-overview-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  function setup() {
    const world = { state: 'idle', waiting: [] as string[] };
    const deps = {
      path: join(root, 'overview.json'), delayMs: 0, retryMs: 0, allowed: vi.fn((_chatId: string, _person: string) => true),
      state: () => world.state, render: vi.fn(async () => ({ state: world.state })), update: vi.fn(async (_messageId: string, _card: object) => true),
      recall: vi.fn(async (_messageId: string) => {}), waitingChats: () => world.waiting, raise: vi.fn(async (_chatId: string, _raised: boolean) => {}),
    };
    return { world, deps, overview: new ProjectOverview(deps) };
  }
  const settle = async (overview: ProjectOverview) => {
    overview.changed();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  };

  it('keeps one card per private chat, updated only when something changed and nobody uses it for settings', async () => {
    const { deps, overview, world } = setup();
    await overview.open('oc_dm', 'ou_me', async () => 'om_1');
    await overview.open('oc_dm', 'ou_me', async () => 'om_2');
    expect(deps.recall.mock.calls).toEqual([['om_1']]);
    await settle(overview);
    expect(deps.update).not.toHaveBeenCalled();
    world.state = 'busy';
    overview.leave('om_2');
    await settle(overview);
    expect(deps.update).not.toHaveBeenCalled();
    await overview.open('oc_dm', 'ou_me', async () => 'om_2');
    world.state = 'done';
    await settle(overview);
    expect(deps.update.mock.calls).toEqual([['om_2', { state: 'done' }]]);
    expect(deps.recall).toHaveBeenCalledTimes(1);
  });

  it('catches a change that happens while the card is being sent', async () => {
    const { deps, overview, world } = setup();
    await overview.open('oc_dm', 'ou_me', async () => { world.state = 'busy'; return 'om_1'; });
    await settle(overview);
    expect(deps.update.mock.calls).toEqual([['om_1', { state: 'busy' }]]);
  });

  it('withdraws the card of someone who may no longer use the bot, and forgets a removed one', async () => {
    const { deps, overview, world } = setup();
    await overview.open('oc_a', 'ou_a', async () => 'om_a');
    await overview.open('oc_b', 'ou_b', async () => 'om_b');
    deps.allowed.mockImplementation((_chatId, person) => person !== 'ou_a');
    deps.recall.mockRejectedValueOnce(new Error('offline'));
    deps.update.mockResolvedValue(false);
    world.state = 'busy';
    await settle(overview);
    world.state = 'done';
    await settle(overview);
    expect(deps.recall.mock.calls).toEqual([['om_a'], ['om_a']]);
    expect(deps.update.mock.calls).toEqual([['om_b', { state: 'busy' }]]);
  });

  it('tries again by itself after a failure, but not for ever and not once stopped', async () => {
    const { deps, overview, world } = setup();
    world.waiting = ['oc_shop'];
    await settle(overview);
    world.waiting = [];
    deps.raise.mockClear();
    deps.raise.mockRejectedValueOnce(new Error('busy'));
    overview.changed();
    await vi.waitFor(() => expect(deps.raise).toHaveBeenCalledTimes(2));
    await settle(overview);
    expect(deps.raise).toHaveBeenCalledTimes(2);

    world.waiting = ['oc_shop'];
    deps.raise.mockClear();
    deps.raise.mockRejectedValue(new Error('no permission'));
    overview.changed();
    await vi.waitFor(() => expect(deps.raise).toHaveBeenCalledTimes(6));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(deps.raise).toHaveBeenCalledTimes(6);
    await overview.stop();
    overview.changed();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(deps.raise).toHaveBeenCalledTimes(6);
  });

  it('raises a waiting group once and lowers it again, even after a restart', async () => {
    const { deps, overview, world } = setup();
    world.waiting = ['oc_shop'];
    await settle(overview);
    await settle(overview);
    expect(deps.raise.mock.calls).toEqual([['oc_shop', true]]);
    const restarted = setup();
    await restarted.overview.load();
    await settle(restarted.overview);
    expect(restarted.deps.raise.mock.calls).toEqual([['oc_shop', false]]);
  });
});
