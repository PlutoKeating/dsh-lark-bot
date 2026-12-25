import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { PermissionControl } from '../../src/bot/permission-control.js';
import { PermissionPolicyStore } from '../../src/bot/permission-policy-store.js';
import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';

function setup() {
  const activeRuns = new ActiveRuns();
  activeRuns.set('a', { runId: 'r', workspaceCwd: '/w', sessionId: () => 'session-a', stop: async () => {} });
  const approvals = new ApprovalRegistry();
  const plans = new PlanApprovalRegistry();
  const refreshPermissions = vi.fn().mockResolvedValue(undefined);
  const control = new PermissionControl({
    store: new PermissionPolicyStore(':memory:'), activeRuns, approvals, plans, adapter: { refreshPermissions },
  });
  const approval = approvals.register('a', {
    id: 'x', sessionId: 'session-a', toolName: 'bash', reason: undefined, options: [],
  }, 'session-a');
  const plan = plans.register('a', 'session-a').promise;
  return { control, approval, plan, approvals, plans, refreshPermissions };
}

describe('PermissionControl', () => {
  it('releases everything a running task waits for when all permissions are bypassed', async () => {
    const t = setup();
    await t.control.setGlobal('bypass');
    await expect(t.approval).resolves.toBe('allowed-once');
    await expect(t.plan).resolves.toMatchObject({ decision: 'approved' });
    expect(await t.plan).not.toHaveProperty('wholeTurn');
    expect(t.refreshPermissions).toHaveBeenCalledTimes(1);
    await t.control.setGlobal('ask');
    expect(t.refreshPermissions).toHaveBeenCalledTimes(2);
  });

  it('releases tools but keeps the plan gate for allow', async () => {
    const t = setup();
    await t.control.set('a', 'allow');
    await expect(t.approval).resolves.toBe('allowed-once');
    expect(t.plans.pendingCount('a', 'session-a')).toBe(1);
  });

  it('does not touch a conversation with its own policy when the global one changes', async () => {
    const t = setup();
    await t.control.set('a', 'ask');
    await t.control.setGlobal('bypass');
    expect(t.approvals.pendingCount('a', 'session-a')).toBe(1);
  });
});
