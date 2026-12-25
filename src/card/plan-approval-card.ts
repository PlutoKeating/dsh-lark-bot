import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md } from './kit.js';
import { agentText, projectName, reminderLine, type TaskContext } from './task-context.js';

export interface PlanApprovalCardInput {
  id: string;
  task: TaskContext;
  summary: string;
  actionScope: string;
}

/** Decision card shown right below the complete plan. */
export function renderPlanApprovalCard(input: PlanApprovalCardInput): object {
  const decide = (decision: 'approved' | 'revise', wholeTurn = false) => ({
    cmd: 'plan-submit',
    id: input.id,
    decision,
    ...(wholeTurn ? { wholeTurn } : {}),
    scope: input.actionScope,
  });
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    return {
      summary: `${projectName(input.task)} · ${zh ? '等你确认计划' : 'Plan needs approval'}`,
      header: header(zh ? '按这个计划做？' : 'Go with this plan?', 'orange', projectName(input.task)),
      body: body(...reminderLine(input.task, locale), md(agentText(input.summary)), form(
        `form-${input.id}`,
        button(zh ? '开始做' : 'Start', decide('approved'), { type: 'primary', submitAs: `approve-${input.id}` }),
        button(zh ? '开始做，这轮不再问' : 'Start, and don’t ask again this turn', decide('approved', true), {
          submitAs: `approve-turn-${input.id}`,
        }),
        textInput('feedback', zh ? '想改哪里？' : 'What should change?'),
        button(zh ? '按意见改计划' : 'Revise the plan', decide('revise'), { submitAs: `revise-${input.id}` }),
      )),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
