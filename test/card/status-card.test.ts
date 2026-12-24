import { describe, expect, it } from 'vitest';
import { renderStatusCard, type StatusCardInput } from '../../src/card/status-card.js';

const base: StatusCardInput = {
  scope: 'oc_chat:member:ou_user', isolation: 'member',
  directory: '~/projects/app', branch: 'main', provider: 'DeepSeek', model: 'deepseek-v4-flash',
  running: 0, queued: 0, pending: { approvals: 0, questions: 0, plans: 0 }, contextPercent: 32, permission: 'ask',
};

/** Everything a person reads on the card, per language. */
function shown(input: Partial<StatusCardInput> = {}) {
  const card = renderStatusCard({ ...base, ...input }) as Record<string, any>;
  const [info, ...controls] = card.body.elements;
  return {
    title: card.header.title.i18n_content, color: card.header.template,
    zh: info.text.i18n_content.zh_cn.split('\n'), en: info.text.i18n_content.en_us.split('\n'), controls,
  };
}

describe('renderStatusCard', () => {
  it('says where you are, with which model and how full the context is, and nothing else', () => {
    const card = shown();
    expect(card.title).toEqual({ zh_cn: '💤 空闲', en_us: '💤 Idle' });
    expect(card.zh).toEqual(['📁 ~/projects/app（main）', '🤖 DeepSeek · deepseek-v4-flash', '🧠 上下文已用 32%']);
    expect(card.en).toEqual(['📁 ~/projects/app (main)', '🤖 DeepSeek · deepseek-v4-flash', '🧠 32% of context used']);
    expect(card.controls).toHaveLength(1);
    expect(card.controls[0].behaviors[0].value).toEqual({
      cmd: 'status-refresh', version: expect.stringMatching(/^[0-9a-f]{8}$/u), scope: base.scope, isolation: 'member',
    });
  });

  it('leaves out what is not known', () => {
    const { branch: _branch, provider: _provider, contextPercent: _context, ...rest } = base;
    const card = renderStatusCard(rest) as Record<string, any>;
    expect(card.body.elements[0].text.content).toBe('📁 ~/projects/app\n🤖 deepseek-v4-flash');
  });

  it('puts what is going on in the title, and what waits for the person first', () => {
    expect(shown({ running: 2 })).toMatchObject({ title: { zh_cn: '⏳ 2 个任务进行中', en_us: '⏳ 2 tasks running' }, color: 'blue' });
    expect(shown({ running: 1, pending: { approvals: 2, questions: 1, plans: 0 } })).toMatchObject({
      title: { zh_cn: '👉 等你处理：2 个审批、1 个提问', en_us: '👉 Waiting for you: 2 approvals, 1 question' }, color: 'orange',
    });
  });

  it('mentions the queue, permissions and role only when they are out of the ordinary', () => {
    expect(shown({ queued: 3, permission: 'bypass', role: '审查员' }).zh.slice(3)).toEqual([
      '📨 3 条消息在排队', '🛡️ 权限：⚠️ 全部放行', '🎭 角色：审查员',
    ]);
  });
});
