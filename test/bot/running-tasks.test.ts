import { describe, expect, it } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { renderRestartCard } from '../../src/card/restart-card.js';
import { SessionStore } from '../../src/session/store.js';

describe('RunningTasks', () => {
  it('keeps what the agent said about one run for its later cards, and out of the other runs', () => {
    const activeRuns = new ActiveRuns();
    const sessions = new SessionStore(':memory:');
    for (const id of ['a', 'b']) {
      sessions.set('chat', id, `/work/${id}`);
      activeRuns.set('chat', { runId: id, workspaceCwd: `/work/${id}`, request: `ask ${id}`, sessionId: () => id, stop: async () => {} });
    }
    const tasks = new RunningTasks(activeRuns, sessions);
    tasks.describe('a', '修好登录页');
    expect(tasks.of('a')).toEqual({ cwd: '/work/a', request: 'ask a', doing: '修好登录页' });
    expect(tasks.of('b')).toEqual({ cwd: '/work/b', request: 'ask b' });
  });
});

describe('renderRestartCard', () => {
  it('names the tasks a restart would stop', () => {
    const running = [
      { cwd: '/work/shop', doing: '修好登录页' },
      ...Array.from({ length: 6 }, (_, index) => ({ cwd: `/work/p${index}`, request: 'x' })),
    ];
    const content = JSON.stringify(renderRestartCard({ scope: 'c', actorId: 'o', offerId: 'f', running, elsewhere: 3 }));
    for (const shown of ['shop', '修好登录页', '还有 2 个', '其他会话里的 3 个任务']) expect(content).toContain(shown);
  });
});
