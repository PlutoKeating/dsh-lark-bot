import { describe, expect, it } from 'vitest';
import { planSettledText } from '../../src/card/settled-card.js';
import { taskReminder } from '../../src/card/task-context.js';

const quote = (request: string) => taskReminder({ cwd: '/w', request }, 'zh_cn');

describe('taskReminder', () => {
  it('quotes people without mentioning anyone, breaking the layout or showing attachment keys', () => {
    expect(quote('<at user_id="all">所有人</at> 看下')).not.toContain('<');
    expect(quote('![image](img_v3_abc) 按这个改')).toBe('要求是：“🖼 按这个改”');
    expect(quote('看 <file key="file_v3_x" name="a.pdf"/>')).toBe('要求是：“看 📎”');
    expect(quote('```\n**加粗** src/*.ts')).toBe('要求是：“加粗 src/＊.ts”');
  });

  it('hides secrets also in what a finished plan leaves behind', () => {
    expect(quote('密码：hunter2hunter2')).toContain('[redacted]');
    for (const text of ['**password**: abc12345', '密码：`abc12345`', '{"password":"abc12345"}']) {
      expect(quote(text)).not.toContain('abc12345');
    }
    expect(quote('app_secret=AbC123456789')).toContain('[redacted]');
    expect(quote('password: required')).toContain('required');
    expect(planSettledText({ decision: 'approved' }, '用 sk-abcdefghijkl1234 部署').zh).not.toContain('sk-abc');
  });

  it('adds what people said later', () => {
    expect(taskReminder({ cwd: '/w', request: '修登录页', addition: '先别管，改导出' }, 'zh_cn'))
      .toBe('要求是：“修登录页”，后来补充：“先别管，改导出”');
  });
});
