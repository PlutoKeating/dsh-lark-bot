import { describe, expect, it } from 'vitest';
import { renderApprovalCard } from '../../src/card/approval-card.js';

describe('renderApprovalCard', () => {
  const options = [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' as const },
  ];

  it('shows purpose, command and directory, with allow and reject bound to the request', () => {
    const content = JSON.stringify(renderApprovalCard({
      id: 'call-1', toolName: 'bash', reason: 'run tests', options, actionScope: 'chat:member:u1',
      toolInput: { command: 'pnpm test', description: 'Run the suite', workdir: '/workspace' },
    }));
    for (const outcome of ['allow', 'reject']) {
      expect(content).toContain(JSON.stringify({ cmd: 'approve', id: 'call-1', outcome, scope: 'chat:member:u1' }));
    }
    for (const shown of ['pnpm test', 'run tests', 'Run the suite', '/workspace']) expect(content).toContain(shown);
    expect(content).not.toContain('collapsible_panel');
  });

  it('never cuts a long command silently', () => {
    const command = `echo ${'a'.repeat(900)} && rm -rf /important`;
    const content = JSON.stringify(renderApprovalCard({ id: 'c', toolName: 'bash', reason: undefined, options, toolInput: { command } }));
    expect(content).toContain('内容较长，展开看全部');
    expect(content).toContain('rm -rf /important');
  });

  it('shows arguments it does not understand in full', () => {
    const content = JSON.stringify(renderApprovalCard({ id: 'c', toolName: 'deploy', reason: undefined, options, toolInput: { target: 'prod' } }));
    expect(content).toContain('prod');
    expect(content).not.toContain('collapsible_panel');
  });

  it('has no buttons when there is nothing to decide', () => {
    expect(JSON.stringify(renderApprovalCard({ id: 'c', toolName: 'bash', reason: undefined, options: [] })))
      .not.toContain('"tag":"button"');
  });

  it('redacts secrets and truncates multibyte card text by UTF-8 bytes', () => {
    const card = renderApprovalCard({
      id: 'approval-safe', toolName: 'bash',
      reason: `Use Bearer abcdefghijklmnop ${'理由'.repeat(1200)}`,
      toolInput: { command: `curl -H 'Authorization: Bearer secret-token-12345' ${'你'.repeat(2000)}` },
      options: [],
    });
    const serialized = JSON.stringify(card);
    expect(serialized).not.toContain('abcdefghijklmnop');
    expect(serialized).not.toContain('secret-token-12345');
    expect(serialized).toContain('[redacted]');
    expect(serialized).toContain('已截断');
    expect(serialized).not.toContain('\ud800');
  });
});
