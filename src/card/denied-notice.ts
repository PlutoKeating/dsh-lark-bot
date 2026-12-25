import { bilingualMarkdown } from './i18n.js';
import { inlineCode } from './kit.js';
import { projectName, type TaskContext } from './task-context.js';
import { summarizeToolInput, toolVerb } from './tool-text.js';

/** Tells the person what the agent wanted to do, that it did not happen, and how to allow it. */
export function deniedNotice(task: TaskContext, toolName: string, toolInput: unknown): string {
  const target = summarizeToolInput(toolInput);
  const call = (locale: 'zh_cn' | 'en_us'): string =>
    `${toolVerb(toolName, locale)}${target ? ` ${inlineCode(target)}` : ''}`;
  const project = projectName(task);
  return bilingualMarkdown(
    `⛔ **${project}** 有一步没有执行：${call('zh_cn')}\n这个会话的权限是「一律拒绝」。要改成每次问你，管理员发 \`/permission ask\`。`,
    `⛔ **${project}** could not do this step: ${call('en_us')}\nThis conversation is set to “Always deny”. To be asked each time instead, an admin can send \`/permission ask\`.`,
  );
}
