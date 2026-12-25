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
      path: join(root, 'overview.json'), delayMs: 0,
      state: () => world.state, render: vi.fn(async () => ({ state: world.state })), update: vi.fn(async () => {}),
      recall: vi.fn(async () => {}), waitingChats: () => world.waiting, raise: vi.fn(async () => {}),
    };
    return { world, deps, overview: new ProjectOverview(deps) };
  }
  const settle = async (overview: ProjectOverview) => {
    overview.changed();
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await overview.stop();
  };

  it('keeps one card per private chat, updated only when something changed and nobody uses it for settings', async () => {
    const { deps, overview, world } = setup();
    await overview.opened('oc_dm', 'ou_me', 'om_1');
    await overview.opened('oc_dm', 'ou_me', 'om_2');
    expect(deps.recall).toHaveBeenCalledWith('om_1');
    await settle(overview);
    expect(deps.update).not.toHaveBeenCalled();
    world.state = 'busy';
    overview.showing('om_2', false);
    await settle(overview);
    expect(deps.update).not.toHaveBeenCalled();
    overview.showing('om_2', true);
    await settle(overview);
    expect(deps.update.mock.calls).toEqual([['om_2', { state: 'busy' }]]);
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
