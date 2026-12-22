import { randomUUID } from 'node:crypto';
import type { DshProviderSummary } from '../config/dsh-config.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, note, select } from './kit.js';

export interface ConfigHubInput {
  providers: DshProviderSummary[];
  defaultSelection: { provider: string; model: string } | undefined;
  currentModel: string;
  currentSelection: string;
}

export interface WizardOption {
  label: string;
  value: string;
}

export interface WizardOptionsStepCard {
  flow: string;
  step: number;
  question: string;
  options: WizardOption[];
  hint?: string;
  /** Why the previous answer was refused. */
  problem?: string;
}

export interface WizardTextStepCard {
  flow: string;
  step: number;
  question: string;
  placeholder?: string;
  hint?: string;
  /** Why the previous answer was refused. */
  problem?: string;
  /** Block empty submissions client-side; omit for optional fields. */
  required?: boolean;
}

export interface WizardConfirmStepCard {
  flow: string;
  step: number;
  summary: string;
}

/**
 * The Feishu SDK drops a repeated identical action on one message, comparing
 * the first 128 characters. Cards here are replaced in place, so every version
 * needs values of its own.
 */
function cardVersion(): string {
  return randomUUID().slice(0, 8);
}

/** More options than this scroll off a phone screen as buttons. */
const MAX_OPTION_BUTTONS = 6;

function providersWithDefault(input: ConfigHubInput): DshProviderSummary[] {
  if (!input.defaultSelection) return input.providers;
  const existing = input.providers.find(
    (provider) => provider.id === input.defaultSelection?.provider,
  );
  if (existing?.models.some((model) => model.id === input.defaultSelection?.model)) {
    return input.providers;
  }
  const defaultModel = {
    id: input.defaultSelection.model,
    name: undefined,
    contextWindow: undefined,
    maxTokens: undefined,
  };
  if (existing) {
    return input.providers.map((provider) => provider.id === existing.id
      ? { ...provider, models: [...provider.models, defaultModel] }
      : provider);
  }
  return [...input.providers, {
    id: input.defaultSelection.provider,
    displayName: input.defaultSelection.provider,
    namespace: 'agent-default-model',
    configured: true,
    credentialRef: undefined,
    credentialReady: false,
    models: [defaultModel],
    managed: false,
  }];
}

/** Pick a model with one tap; everything rarer is in the second dropdown. */
export function renderConfigHubCard(input: ConfigHubInput): object {
  const version = cardVersion();
  const providers = providersWithDefault(input);
  const defaultModel = input.defaultSelection && `${input.defaultSelection.provider}/${input.defaultSelection.model}`;
  const models = providers.flatMap((provider) => provider.models.map(({ id }) => ({ provider, id })));
  const missing = providers.filter((provider) => provider.credentialRef !== undefined && !provider.credentialReady);

  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? '切换模型' : 'Switch model';
    return {
      summary: title,
      header: header(title, 'blue', input.currentModel),
      body: body(
        ...(missing.length > 0
          ? [md(zh
              ? `⚠️ 缺少密钥：${missing.map(({ displayName }) => displayName).join('、')}`
              : `⚠️ Missing key: ${missing.map(({ displayName }) => displayName).join(', ')}`)]
          : []),
        ...(models.length > 0
          ? [select({
              placeholder: zh ? '选择模型' : 'Choose a model',
              current: input.currentSelection,
              value: { cmd: 'cfg', version, action: 'model-use-direct' },
              options: models.map(({ provider, id }) => {
                const selection = `${provider.id}/${id}`;
                return [selection, [
                  id,
                  ...(models.filter((model) => model.id === id).length > 1 ? [provider.displayName] : []),
                  ...(selection === defaultModel ? [zh ? '默认' : 'default'] : []),
                ].join(' · ')] as const;
              }),
            })]
          : []),
        button(zh ? '用默认模型' : 'Use the default', { cmd: 'cfg', version, action: 'model-reset' }),
        select({
          placeholder: zh ? '管理模型和密钥' : 'Manage models and keys',
          value: { cmd: 'cfg', version, action: 'manage' },
          options: [
            ['key-set', zh ? '设置密钥' : 'Set a key'],
            ['model-default', zh ? '设默认模型' : 'Set the default model'],
            ['model-add', zh ? '添加模型' : 'Add a model'],
            ['provider-add', zh ? '添加服务商' : 'Add a provider'],
            ['provider-update', zh ? '修改服务商' : 'Edit a provider'],
            ['model-remove', zh ? '删除模型' : 'Remove a model'],
            ['provider-remove', zh ? '删除服务商' : 'Remove a provider'],
            ['key-remove', zh ? '删除密钥' : 'Remove a key'],
          ],
        }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

interface WizardFrame {
  flow: string;
  step: number;
  hint?: string;
  problem?: string;
}

/** Every wizard step looks the same: the question on top, cancel at the bottom. */
function renderWizardCard(
  frame: WizardFrame,
  question: string,
  controls: (locale: CardLocale, value: (extra: Record<string, unknown>) => object) => object[],
): object {
  const version = cardVersion();
  const value = (extra: Record<string, unknown>) =>
    ({ cmd: 'wizard', flow: frame.flow, step: frame.step, version, ...extra });
  const variant = (locale: CardLocale) => {
    const say = (copy: string): string => locale === 'zh_cn' ? copy : configEnglish(copy);
    return {
      summary: say(question),
      header: header(say(question), 'blue'),
      body: body(
        ...(frame.problem ? [md(`⚠️ ${say(frame.problem)}`)] : []),
        ...controls(locale, value),
        button(say('取消'), value({ cancel: true }), { type: 'text' }),
        ...(frame.hint ? [note(say(frame.hint))] : []),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function renderWizardOptionsCard(input: WizardOptionsStepCard): object {
  return renderWizardCard(input, input.question, (locale, value) => {
    const labels = input.options.map(({ label }) => locale === 'zh_cn' ? label : configEnglish(label));
    return labels.length <= MAX_OPTION_BUTTONS
      ? labels.map((label, index) => button(label, value({ choose: index })))
      : [select({
          placeholder: locale === 'zh_cn' ? '请选择' : 'Choose',
          value: value({ choose: 'option' }),
          options: labels.map((label, index) => [String(index), label] as const),
        })];
  });
}

/** Schema 2.0 returns input values only when the input lives inside a form. */
export function renderWizardTextStepCard(input: WizardTextStepCard): object {
  return renderWizardCard(input, input.question, (locale, value) => [form(
    `form-${input.flow}-${input.step}`,
    textInput(
      'answer',
      input.placeholder ?? (locale === 'zh_cn' ? '请输入' : 'Enter a value'),
      input.required === true ? { required: true } : {},
    ),
    button(locale === 'zh_cn' ? '下一步' : 'Next', value({ submit: true }), {
      type: 'primary', submitAs: `btn-submit-${input.flow}-${input.step}`,
    }),
  )]);
}

/** Final review card before a write is applied. */
export function renderWizardConfirmStepCard(input: WizardConfirmStepCard): object {
  return renderWizardCard(input, '确认这样改？', (locale, value) => [
    md(locale === 'zh_cn' ? input.summary : configEnglish(input.summary)),
    button(locale === 'zh_cn' ? '确认' : 'Confirm', value({ confirm: true }), { type: 'primary' }),
  ]);
}

const CONFIG_COPY: ReadonlyArray<readonly [string, string]> = [
  ['选择 API 协议（OpenAI 兼容网关一般选第一个）', 'Choose an API protocol (the first option usually fits OpenAI-compatible gateways)'],
  ['给这个 Provider 起个 ID', 'Choose an ID for this provider'],
  ['显示名称（可选）', 'Display name (optional)'],
  ['模型 ID（多个用逗号分隔）', 'Model IDs (comma-separated)'],
  ['API Key 引用名（可选）', 'API key reference (optional)'],
  ['现在就设置密钥值吗？', 'Set the credential value now?'],
  ['🔑 现在设置', '🔑 Set now'],
  ['稍后 /key set', 'Later with /key set'],
  ['粘贴 API Key 值', 'Paste the API key value'],
  ['选择要修改的 Provider', 'Choose a provider to edit'],
  ['修改哪个字段？', 'Which field should be changed?'],
  ['显示名称', 'Display name'],
  ['API 协议', 'API protocol'],
  ['模型列表', 'Model list'],
  ['API Key 引用名', 'API key reference'],
  ['输入新值', 'Enter the new value'],
  ['选择要删除的 Provider（删除后不可恢复）', 'Choose a provider to remove (this cannot be undone)'],
  ['把模型加到哪个 Provider？', 'Which provider should receive the model?'],
  ['显示名称（可选，留空用 ID）', 'Display name (optional; leave blank to use the ID)'],
  ['从哪个 Provider 删除？', 'Remove from which provider?'],
  ['选择要删除的模型', 'Choose a model to remove'],
  ['选择当前会话要使用的模型', 'Choose the model for this session'],
  ['选择 dsh 默认模型（agent-default-model）', 'Choose the dsh default model (agent-default-model)'],
  ['凭据引用名', 'Credential reference'],
  ['粘贴密钥值', 'Paste the credential value'],
  ['选择要删除的凭据引用', 'Choose a credential reference to remove'],
  ['确认这样改？', 'Apply this change?'],
  ['取消', 'Cancel'],
  ['👇 在下面的卡片里填写密钥', '👇 Enter the key in the card below'],
  ['✅ 确认', '✅ Confirm'],
  ['小写字母开头，仅含 a-z 0-9 . _ -', 'Start with a lowercase letter; use only a-z, 0-9, ., _, or -'],
  ['环境变量名：字母/数字/下划线，字母开头', 'Environment variable name: letters, digits, and underscores; start with a letter'],
  ['⚠️ 群聊中输入的密钥对群成员可见，建议私聊操作；回复中不会回显', '⚠️ Credentials entered in a group are visible to group members. Prefer a direct chat; replies never echo the value.'],
  ['⚠️ 未知的向导流程，已取消。', '⚠️ Unknown wizard flow; cancelled.'],
  ['仅管理员可执行该操作，向导已取消。', 'Only admins can perform this operation; the wizard was cancelled.'],
  ['仅管理员可执行该操作。', 'Only admins can perform this operation.'],
  ['当前环境不支持交互卡片，请用文字命令完成该操作', 'Interactive cards are unavailable here; use the text command instead'],
  ['管理卡片刷新失败', 'Management card refresh failed'],
  ['操作失败', 'Operation failed'],
  ['该项不能为空', 'This field cannot be empty'],
  ['【确认】', '**Confirm**'],
  ['该向导已失效或已过期（30 分钟无操作自动取消），请重新发起。', 'This wizard is invalid or expired (it cancels after 30 minutes of inactivity). Start it again.'],
  ['已取消。', 'Cancelled.'],
  ['选项已失效，请重新选择。', 'The option is no longer valid. Choose again.'],
  ['Provider / 模型 / 凭据管理', 'Provider / model / credential management'],
  ['凭据就绪', 'credential ready'],
  ['凭据缺失', 'credential missing'],
  ['当前环境不支持交互卡片，请用 `/provider` `/model` `/key` 文字命令。', 'Interactive cards are unavailable here; use the `/provider`, `/model`, or `/key` text command.'],
  ['该模型已不可用，请刷新后重试。', 'This model is no longer available. Refresh and try again.'],
  ['已恢复默认模型', 'Restored the default model'],
  ['下一轮消息生效，上下文保留', 'takes effect on the next message; context is preserved'],
  ['未知操作。', 'Unknown operation.'],
  ['已添加 provider', 'Added provider'],
  ['已更新 provider', 'Updated provider'],
  ['已删除 provider', 'Removed provider'],
  ['未找到 provider', 'Provider not found'],
  ['已添加模型', 'Added model'],
  ['已删除模型', 'Removed model'],
  ['未找到模型', 'Model not found'],
  ['已写入 dsh 默认模型', 'Set the dsh default model'],
  ['已写入凭据', 'Stored credential'],
  ['已删除凭据', 'Removed credential'],
  ['未找到凭据', 'Credential not found'],
  ['值已隐藏', 'value hidden'],
  ['下一请求生效', 'takes effect on the next request'],
  ['无需重启 bot', 'no bot restart is needed'],
  ['新会话生效', 'takes effect for new sessions'],
  ['密钥不会显示在聊天中。', 'Secrets are never shown in chat.'],
];

export function configEnglish(text: string): string {
  return text.split('\n').map(translateConfigLine).join('\n');
}

const CONFIG_PREFIX_COPY: ReadonlyArray<readonly [string, string]> = [
  ['Provider：', 'Provider: '],
  ['字段：', 'Field: '],
  ['新值：', 'New value: '],
  ['协议：', 'Protocol: '],
  ['ID：', 'ID: '],
  ['显示名称：', 'Display name: '],
  ['模型：', 'Models: '],
  ['名称：', 'Name: '],
  ['凭据引用：', 'Credential reference: '],
  ['值：**（已隐藏）**', 'Value: **(hidden)**'],
  ['将写入 dsh 默认模型：', 'Set dsh default model: '],
  ['将删除凭据引用：', 'Remove credential reference: '],
  ['将删除 provider：', 'Remove provider: '],
  ['⚠️ 操作失败：', '⚠️ Operation failed: '],
  ['（管理卡片刷新失败：', '(Management card refresh failed: '],
];

const CONFIG_SUFFIX_COPY: ReadonlyArray<readonly [string, string]> = [
  ['（本次写入值）', ' (value will be stored now)'],
  ['（未写入值）', ' (value not stored)'],
];

function translateConfigLine(line: string): string {
  const exact = CONFIG_COPY.find(([zh]) => line === zh);
  if (exact) return exact[1];

  const titled = /^【([^】]+)】(.*)$/u.exec(line);
  if (titled) {
    const title = translateConfigLine(titled[1] ?? '');
    const content = translateConfigLine(titled[2] ?? '');
    return `【${title}】${content}`;
  }

  const switched = /^已切换到 (`.+`)，下一条消息生效，上下文保留。$/u.exec(line);
  if (switched) return `Switched to ${switched[1]} from the next message; context is kept.`;
  const restored = /^已恢复默认模型 (`.+`)，下一条消息生效。$/u.exec(line);
  if (restored) return `Back to the default model ${restored[1]} from the next message.`;

  let translated = line;
  const prefix = CONFIG_PREFIX_COPY.find(([zh]) => translated.startsWith(zh));
  if (prefix) translated = `${prefix[1]}${translated.slice(prefix[0].length)}`;
  const suffix = CONFIG_SUFFIX_COPY.find(([zh]) => translated.endsWith(zh));
  if (suffix) translated = `${translated.slice(0, -suffix[0].length)}${suffix[1]}`;
  return translated;
}
