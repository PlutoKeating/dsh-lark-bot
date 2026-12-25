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

/**
 * Feishu refuses a card above 30 KB, and every option is in it twice, once per
 * language. The model in use and its provider come first.
 */
export const MAX_LISTED_MODELS = 60;

function clock(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Pick a model with one tap; everything rarer is in the second dropdown. */
export function renderConfigHubCard(input: ConfigHubInput): object {
  const version = cardVersion();
  const { providers } = input;
  const defaultModel = input.defaultSelection && `${input.defaultSelection.provider}/${input.defaultSelection.model}`;
  const current = input.currentSelection.split('/')[0];
  const all = [...providers]
    .sort((a, b) => Number(b.id === current) - Number(a.id === current))
    .flatMap((provider) => provider.models.map(({ id }) => ({ provider, id })));
  const inUse = ({ provider, id }: (typeof all)[number]) => `${provider.id}/${id}` === input.currentSelection;
  const models = [...all.filter(inUse), ...all.filter((model) => !inUse(model))].slice(0, MAX_LISTED_MODELS);
  const stale = providers.filter((provider) => provider.stale !== undefined);
  // Only the provider in use matters here; another one that is not set up is not a problem.
  const unusable = providers.length > 0
    && !providers.some(({ id, models: offered, stale: failed }) => id === current && (offered.length > 0 || failed));

  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? '切换模型' : 'Switch model';
    return {
      summary: title,
      header: header(title, 'blue', input.currentModel),
      body: body(
        ...(unusable
          ? [md(zh ? '⚠️ 当前模型用不了，请换一个，或给它的服务商填密钥' : '⚠️ The current model cannot be used; pick another or set its provider’s key')]
          : []),
        ...stale.map(({ displayName, stale: failed }) => note(failed!.since === undefined
          ? (zh ? `${displayName} 的模型列表没有拉取到` : `Could not read the models of ${displayName}`)
          : (zh ? `${displayName} 没有刷新成功，这是 ${clock(failed!.since)} 的列表` : `${displayName} was not refreshed; this list is from ${clock(failed!.since)}`))),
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
        ...(all.length > models.length
          ? [button(zh ? `查找模型（共 ${String(all.length)} 个）` : `Find a model (${String(all.length)})`, { cmd: 'cfg', version, action: 'model-find' })]
          : []),
        button(zh ? '用默认模型' : 'Use the default', { cmd: 'cfg', version, action: 'model-reset' }),
        select({
          placeholder: zh ? '管理模型和密钥' : 'Manage models and keys',
          value: { cmd: 'cfg', version, action: 'manage' },
          options: [
            ['provider-add', zh ? '添加服务商' : 'Add a provider'],
            ['key-set', zh ? '更换密钥' : 'Replace a key'],
            ['model-default', zh ? '设默认模型' : 'Set the default model'],
            ['provider-update', zh ? '修改服务商' : 'Edit a provider'],
            ['provider-remove', zh ? '删除服务商' : 'Remove a provider'],
            ['model-add', zh ? '手动添加模型' : 'Add a model by hand'],
            ['model-remove', zh ? '删除手动添加的模型' : 'Remove a model added by hand'],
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
    const options = input.options.map((option) =>
      [option.value, locale === 'zh_cn' ? option.label : configEnglish(option.label)] as const);
    return options.length <= MAX_OPTION_BUTTONS
      ? options.map(([option, label]) => button(label, value({ choose: option })))
      : [select({
          placeholder: locale === 'zh_cn' ? '请选择' : 'Choose',
          value: value({ select: true }),
          options,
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
  ['用哪家的模型？', 'Whose models do you want to use?'],
  ['其他（填接口地址）', 'Another one (enter its address)'],
  ['接口地址', 'API address'],
  ['接口协议', 'API protocol'],
  ['模型 ID（多个用逗号分隔）', 'Model IDs (comma-separated)'],
  ['要改哪个服务商？', 'Which provider do you want to edit?'],
  ['改什么？', 'What should be changed?'],
  ['显示名称', 'Display name'],
  ['输入新值', 'Enter the new value'],
  ['要删除哪个服务商？', 'Which provider do you want to remove?'],
  ['加到哪个服务商？', 'Which provider should receive the model?'],
  ['能看图吗？', 'Can it read images?'],
  ['自动判断', 'Find out automatically'],
  ['能看图', 'Yes'],
  ['从哪个服务商删除？', 'Remove from which provider?'],
  ['选择要删除的模型', 'Choose a model to remove'],
  ['模型名称里的几个字母', 'A few letters of the model name'],
  ['没有匹配的模型，换几个字母试试', 'No model matches; try other letters'],
  ['选择模型', 'Choose a model'],
  ['换哪个服务商的密钥？', 'Whose key do you want to replace?'],
  ['选择要删除的密钥', 'Choose a key to remove'],
  ['确认这样改？', 'Apply this change?'],
  ['取消', 'Cancel'],
  ['这个密钥用不了', 'This key does not work'],
  ['模型列表是空的', 'The model list is empty'],
  ['当前渠道无法打开安全表单', 'A secure form cannot be opened here'],
  ['没有保存过密钥', 'No key is stored'],
  ['密钥或地址不对，请重新添加；地址本来就不提供列表，在下面继续', 'If the key or address is wrong, add it again; if the address never lists its models, go on below'],
  ['👇 在下面的卡片里填写密钥', '👇 Enter the key in the card below'],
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
  ['当前环境不支持交互卡片，请用 `/provider` `/model` `/key` 文字命令。', 'Interactive cards are unavailable here; use the `/provider`, `/model`, or `/key` text command.'],
  ['该模型已不可用，请刷新后重试。', 'This model is no longer available. Refresh and try again.'],
  ['已恢复默认模型', 'Restored the default model'],
  ['下一轮消息生效，上下文保留', 'takes effect on the next message; context is preserved'],
  ['未知操作。', 'Unknown operation.'],
  ['已更新 provider', 'Updated provider'],
  ['已删除 provider', 'Removed provider'],
  ['未找到 provider', 'Provider not found'],
  ['已删除模型', 'Removed model'],
  ['未找到模型', 'Model not found'],
  ['已写入 dsh 默认模型', 'Set the dsh default model'],
  ['已删除凭据', 'Removed credential'],
  ['未找到凭据', 'Credential not found'],
  ['下一请求生效', 'takes effect on the next request'],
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
  ['（管理卡片刷新失败：', '(Management card refresh failed: '],
];

const CONFIG_SUFFIX_COPY: ReadonlyArray<readonly [string, string]> = [
  ['（本次写入值）', ' (value will be stored now)'],
  ['（未写入值）', ' (value not stored)'],
];

const CONFIG_SENTENCES: ReadonlyArray<readonly [RegExp, (first: string, second: string) => string]> = [
  [/^已切换到 (`.+`)，下一条消息生效，上下文保留。$/u, (model) => `Switched to ${model} from the next message; context is kept.`],
  [/^已恢复默认模型 (`.+`)，下一条消息生效。$/u, (model) => `Back to the default model ${model} from the next message.`],
  [/^✅ 默认模型已设为 (`.+`)$/u, (model) => `✅ The default model is now ${model}`],
  [/^✅ 已添加 (\d+) 个模型$/u, (count) => `✅ Added ${count} model(s)`],
  [/^✅ (.+) 可以用了，共 (\d+) 个模型$/u, (name, count) => `✅ ${name} is ready with ${count} model(s)`],
  [/^⚠️ 已保存 (.+)，但没有拉取到最新模型：(.+)$/u, (name, reason) => `⚠️ Saved ${name}, but could not read its latest models: ${reason}`],
  [/^⚠️ 没有拉取到模型列表：(.+)$/u, (reason) => `⚠️ Could not read the model list: ${reason}`],
  [/^⚠️ 操作失败：(.+)$/u, (reason) => `⚠️ Operation failed: ${reason}`],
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

  for (const [pattern, english] of CONFIG_SENTENCES) {
    const found = pattern.exec(line);
    if (found) return english(...found.slice(1).map(translateConfigLine) as [string, string]);
  }

  let translated = line;
  const prefix = CONFIG_PREFIX_COPY.find(([zh]) => translated.startsWith(zh));
  if (prefix) translated = `${prefix[1]}${translated.slice(prefix[0].length)}`;
  const suffix = CONFIG_SUFFIX_COPY.find(([zh]) => translated.endsWith(zh));
  if (suffix) translated = `${translated.slice(0, -suffix[0].length)}${suffix[1]}`;
  return translated;
}
