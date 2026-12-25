import { describe, expect, it } from 'vitest';
import {
  extractQuestionAnswer,
  renderQuestionCard,
} from '../../src/card/question-card.js';

describe('question cards', () => {
  const task = { cwd: '/work/shop', doing: '修好登录页' };

  it('can be answered from the card alone', () => {
    const content = JSON.stringify(renderQuestionCard({
      task, id: 'q', kind: 'text', background: '旧接口还有三个调用方', question: '现在就删掉旧接口吗？',
    }));
    for (const shown of ['shop', '修好登录页', '旧接口还有三个调用方', '现在就删掉旧接口吗？']) expect(content).toContain(shown);
  });

  it('answers a short single choice with one tap and everything else with a form', () => {
    const single = JSON.stringify(renderQuestionCard({ task, id: 'q-1', kind: 'single', question: 'Pick', options: ['a', 'b'] }));
    expect(single).toContain('"cmd":"question-submit","answer":"option-1","id":"q-1"');
    expect(single).not.toContain('"tag":"form"');
    const many = Array.from({ length: 9 }, (_, index) => `o${index}`);
    for (const card of [
      renderQuestionCard({ task, id: 'q-1', kind: 'multi', question: 'Pick', options: ['a', 'b'] }),
      renderQuestionCard({ task, id: 'q-1', kind: 'single', question: 'Pick', options: many }),
    ]) expect(JSON.stringify(card)).toContain('"tag":"form"');
  });

  it('emphasizes only the question itself and hides secrets', () => {
    const content = JSON.stringify(renderQuestionCard({
      task, id: 'q', kind: 'text', background: '<at id=all></at> 现在用的是 sk-abcdefghijkl1234', question: '选哪个？\n- **A**：快',
    }));
    expect(content).toContain('**选哪个？**\\n- **A**：快');
    expect(content).not.toContain('sk-abcdefghijkl1234');
    expect(content).not.toContain('<at');
  });

  it('spells out options that do not fit on a button', () => {
    const long = '先把旧接口保留一个版本，同时在日志里提醒调用方尽快迁移';
    const content = JSON.stringify(renderQuestionCard({ task, id: 'q', kind: 'single', question: 'How?', options: [long, 'No'] }));
    expect(content).toContain(`1. ${long}`);
  });

  it('wraps the input and submit button in a form for schema 2.0', () => {
    const card = renderQuestionCard({
      task, id: 'q-2',
      kind: 'text',
      question: 'Why?',
      actionScope: 'chat:member:u1',
    });
    const content = JSON.stringify(card);
    expect(content).toContain('"tag":"form"');
    expect(content).toContain('"form_action_type":"submit"');
    expect(content).toContain('"cmd":"question-submit","id":"q-2"');
    expect(content).toContain('"scope":"chat:member:u1"');
    expect(content).not.toContain('"tag":"action"');
  });

  it('tells users that replying to the card accepts free-form answers', () => {
    const card = renderQuestionCard({
      task, id: 'q-reply',
      kind: 'single',
      question: 'Choose',
      options: ['A', 'B'],
    });
    const content = JSON.stringify(card);
    expect(content).toContain('回复这张卡片');
  });

  it('extracts single-choice answers back to labels', () => {
    expect(extractQuestionAnswer('single', 'option-1', ['red', 'blue'])).toBe('blue');
    expect(extractQuestionAnswer('multi', ['option-0', 'option-1'], ['red', 'blue'])).toEqual([
      'red',
      'blue',
    ]);
    expect(extractQuestionAnswer('text', '  hello  ')).toBe('hello');
    expect(extractQuestionAnswer('text', '   ')).toBeUndefined();
    expect(extractQuestionAnswer('single', undefined, ['red'])).toBeUndefined();
  });
});
