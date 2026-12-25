import { describe, expect, it } from 'vitest';
import { renderPlanApprovalCard } from '../../src/card/plan-approval-card.js';

describe('renderPlanApprovalCard', () => {
  it('renders feedback plus approve and revise submit actions bound to scope', () => {
    const card = renderPlanApprovalCard({
      id: 'plan-1', task: { cwd: '/work/shop', doing: '修好登录页' }, summary: '改两个文件，会让大家重新登录一次', actionScope: 'chat:member:u1' });
    const content = JSON.stringify(card);
    for (const shown of ['shop', '修好登录页', '改两个文件，会让大家重新登录一次']) expect(content).toContain(shown);
    expect(content).toContain('开始做');
    expect(content).toContain('按意见改计划');
    expect(content).toContain('"name":"feedback"');
    expect(content).toContain('"decision":"approved","scope":"chat:member:u1"');
    expect(content).toContain('"decision":"revise","scope":"chat:member:u1"');
    expect(content).toContain('"form_action_type":"submit"');
    expect(content).toContain('"behaviors":[{"type":"callback","value":{"cmd":"plan-submit"');
  });
});
