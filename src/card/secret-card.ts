import type { SecretRequestView } from '../secret/registry.js';
import { redactSecrets } from '../config/security.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, note } from './kit.js';
import { projectName, reminderLine, type TaskContext } from './task-context.js';

/** `task` is left out when the person opened the form themselves. */
export function renderSecretCard(input: SecretRequestView, task?: TaskContext): object {
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? '填写密钥' : 'Enter a secret';
    return {
      summary: `${task ? `${projectName(task)} · ` : ''}${title} · ${input.reference}`,
      header: header(title, 'orange', task && projectName(task)),
      body: body(
        ...(task ? reminderLine(task, locale) : []),
        md([`**${input.reference}**`, redactSecrets(input.purpose)].join('\n')),
        form(
          `form-${input.id}`,
          textInput('secret', zh ? '粘贴到这里' : 'Paste it here', { input_type: 'password' }),
          button(zh ? '保存' : 'Save', { cmd: 'secret-submit', id: input.id, scope: input.scope }, {
            type: 'primary', submitAs: `submit-${input.id}`,
          }),
        ),
        button(zh ? '取消' : 'Cancel', { cmd: 'secret-cancel', id: input.id, scope: input.scope }),
        note(zh ? '只保存在你的电脑，不会发给 agent' : 'Stays on your computer; never sent to the agent'),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
