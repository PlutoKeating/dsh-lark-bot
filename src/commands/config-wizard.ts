import type { CommandChannel } from './index.js';
import type { AccessManager } from '../config/access-manager.js';
import {
  DEEPSEEK_PROVIDER,
  SUPPORTED_PI_AI_PROTOCOLS,
  credentialNameFor,
  normalizeDeepseekBaseUrl,
  normalizeBaseUrl,
  type DshProviderDraft,
  type DshProviderManager,
  type DshProviderSummary,
} from '../config/dsh-config.js';
import type { ModelStore } from '../bot/model-store.js';
import type { WizardData, WizardState, WizardStore } from '../bot/wizard-store.js';
import { log } from '../core/logger.js';
import {
  MAX_LISTED_MODELS,
  renderConfigHubCard,
  renderWizardConfirmStepCard,
  renderWizardOptionsCard,
  renderWizardTextStepCard,
  configEnglish,
  type WizardOption,
} from '../card/config-cards.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { settleCard } from '../card/settled-card.js';

export type ConfigWizardFlowId =
  | 'provider-add'
  | 'provider-update'
  | 'provider-remove'
  | 'model-add'
  | 'model-remove'
  | 'model-find'
  | 'model-default'
  | 'key-set'
  | 'key-remove';

export interface ConfigWizardContext {
  scope: string;
  chatId: string;
  /** The topic, and a message in it to reply to. */
  thread?: { threadId: string; replyTo: string };
  senderId: string;
  channel: CommandChannel;
  dshConfig: DshProviderManager;
  accessManager: AccessManager;
  models: ModelStore;
  wizards: WizardStore;
  /** Bot fallback model (profile preference / env default). */
  defaultModel: string;
  /** Effective default after role/profile/dsh/env precedence, excluding scope override. */
  resolveDefaultModel?: () => Promise<string | undefined>;
  /** Persist the admin default into the bridge profile preferences. */
  setDefaultModelPreference?: (model: string) => Promise<void>;
  /** Ask for a key on a card of its own; `saved` settles once it is stored, or not going to be. */
  requestSecret?: (reference: string) => Promise<{ saved: Promise<boolean> }>;
  /** The card that was tapped: it turns into the next one instead of leaving a trail of cards. */
  cardMessageId?: string;
}

type StepAnswer = string | string[] | undefined;

/** A dialog started in a topic stays there; its state belongs to that topic. */
function inThread({ thread }: ConfigWizardContext): { threadId?: string; replyTo?: string } {
  return thread ?? {};
}

async function sendWizardMarkdown(ctx: ConfigWizardContext, markdown: string): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(markdown, configEnglish(markdown)), inThread(ctx));
}

/** Show a card in place of the tapped one, or below when there is none. False when neither worked. */
async function presentCard(ctx: ConfigWizardContext, card: object): Promise<boolean> {
  if (ctx.cardMessageId) {
    try {
      await ctx.channel.updateCard(ctx.cardMessageId, card);
      return true;
    } catch (error) {
      // The tapped card may have been recalled meanwhile.
      log.warn('wizard', 'card-update-failed', { scope: ctx.scope, error });
    }
  }
  try {
    await ctx.channel.sendCard(ctx.chatId, card, inThread(ctx));
    return true;
  } catch (error) {
    log.warn('wizard', 'card-send-failed', { scope: ctx.scope, error });
    return false;
  }
}

/** End the conversation with its result on the tapped card, or in a message when there is no card to use. */
async function conclude(ctx: ConfigWizardContext, markdown: string): Promise<void> {
  const shown = await settleCard(ctx.channel, ctx.cardMessageId, { zh: markdown, en: configEnglish(markdown) });
  if (!shown) await sendWizardMarkdown(ctx, markdown);
}

export interface WizardFlowStep {
  key: string;
  kind: 'options' | 'text';
  question: string;
  options?:
    | WizardOption[]
    | ((ctx: ConfigWizardContext, data: WizardData) => WizardOption[] | Promise<WizardOption[]>);
  placeholder?: string;
  hint?: string;
  optional?: boolean;
  /** Hide from the final confirm summary. */
  hidden?: boolean;
  /** Skip this step unless the predicate passes. */
  if?: (data: WizardData) => boolean;
  /** Validate / normalize the raw answer; throw Error to re-ask with a message. */
  parse?: (raw: string | string[], data: WizardData) => StepAnswer;
}

export interface WizardFlow {
  id: ConfigWizardFlowId;
  title: string;
  requireAdmin?: boolean;
  confirm?: boolean;
  steps: (ctx: ConfigWizardContext) => Promise<WizardFlowStep[]>;
  summary?: (ctx: ConfigWizardContext, data: WizardData) => Promise<string>;
  execute: (ctx: ConfigWizardContext, data: WizardData) => Promise<string>;
}

/** Stands for an address of one's own among the providers dsh ships. */
const OTHER = 'other';

function asString(value: StepAnswer): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asStringList(value: StepAnswer): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

/** Non-empty string field, or undefined. */
function stringField(data: WizardData, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function splitCsv(raw: string): string[] {
  const items = raw
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) throw new Error('至少需要填写一个模型 ID');
  return items;
}

async function providerOptions(ctx: ConfigWizardContext, accepts: (provider: DshProviderSummary) => boolean = () => true): Promise<WizardOption[]> {
  return (await ctx.dshConfig.listProviders())
    .filter((provider) => provider.managed && accepts(provider))
    .map(({ displayName, id }) => ({ label: displayName, value: id }));
}

/** A list too long for one card is narrowed down with a few letters first. */
async function modelSteps(ctx: ConfigWizardContext): Promise<WizardFlowStep[]> {
  const options = (await ctx.dshConfig.listProviders()).flatMap(({ id: provider, displayName, models }) =>
    models.map(({ id }) => ({ label: `${id} · ${displayName}`, value: `${provider}/${id}` })));
  const matching = (letters: string) =>
    options.filter(({ value }) => value.toLowerCase().includes(letters.toLowerCase())).slice(0, MAX_LISTED_MODELS);
  return [
    ...(options.length > MAX_LISTED_MODELS
      ? [{
          key: 'find', kind: 'text' as const, question: '模型名称里的几个字母', placeholder: 'flash',
          parse: (raw: string | string[]) => {
            const letters = asString(raw)?.trim() ?? '';
            if (matching(letters).length === 0) throw new Error('没有匹配的模型，换几个字母试试');
            return letters;
          },
        }]
      : []),
    { key: 'model', kind: 'options', question: '选择模型', options: (_ctx, data) => matching(asString(data.find) ?? '') },
  ];
}

async function credentialRefOptions(ctx: ConfigWizardContext): Promise<WizardOption[]> {
  const refs = await ctx.dshConfig.listCredentialRefs();
  if (refs.length === 0) {
    throw new Error('没有保存过密钥');
  }
  return refs.map((ref) => ({ label: ref, value: ref }));
}

function flowSummary(
  ctx: ConfigWizardContext,
  flow: WizardFlow,
  data: WizardData,
): Promise<string> {
  if (flow.summary) return flow.summary(ctx, data);
  return Promise.resolve(
    Object.entries(data)
      .filter(([_key, value]) => value !== undefined)
      .map(([key, value]) => `- **${key}**：${Array.isArray(value) ? value.join('、') : String(value)}`)
      .join('\n'),
  );
}

const FLOWS: Record<ConfigWizardFlowId, WizardFlow> = {
  'provider-add': {
    id: 'provider-add',
    title: '添加服务商',
    requireAdmin: true,
    steps: async (ctx) => [
      {
        key: 'provider',
        kind: 'options',
        question: '用哪家的模型？',
        options: async () => [
          { label: '其他（填接口地址）', value: OTHER },
          ...(await ctx.dshConfig.availableProviders()).map(({ id, name }) => ({ label: name, value: id })),
        ],
      },
      {
        key: 'base-url',
        kind: 'text',
        if: (data) => data.provider === OTHER,
        question: '接口地址',
        placeholder: 'https://gateway.example/v1',
        parse: (raw) => normalizeBaseUrl(asString(raw)?.trim() ?? ''),
      },
      // Asked only after the address turned out not to list its models.
      {
        key: 'api',
        kind: 'options',
        if: (data) => data.manual !== undefined,
        question: '接口协议',
        options: SUPPORTED_PI_AI_PROTOCOLS.map((protocol) => ({ label: protocol, value: protocol })),
      },
      {
        key: 'models',
        kind: 'text',
        if: (data) => data.manual !== undefined,
        question: '模型 ID（多个用逗号分隔）',
        placeholder: 'model-a, model-b',
        parse: (raw) => splitCsv(asString(raw) ?? ''),
      },
    ],
    execute: async (ctx, data) => {
      const baseURL = stringField(data, 'base-url');
      const api = stringField(data, 'api');
      const draft: DshProviderDraft = {
        id: baseURL === undefined ? asString(data.provider)! : ctx.dshConfig.newProviderId(baseURL),
        ...(baseURL === undefined ? {} : { baseURL }),
        ...(api === undefined ? {} : { api, models: asStringList(data.models) }),
      };
      const reference = credentialNameFor(draft.id!);
      // The key of a second attempt is stored already.
      if (data.manual !== undefined) return connect(ctx, draft, reference);
      await askForKey(ctx, reference, () => connectBelow(ctx, draft, reference));
      return KEY_BELOW;
    },
  },

  'provider-update': {
    id: 'provider-update',
    title: '修改 Provider',
    requireAdmin: true,
    confirm: true,
    steps: async (ctx) => [
      {
        key: 'provider',
        kind: 'options',
        question: '要改哪个服务商？',
        options: await providerOptions(ctx),
      },
      {
        key: 'field',
        kind: 'options',
        question: '改什么？',
        options: (_ctx, data) => [
          { label: '接口地址', value: 'base-url' },
          ...(asString(data.provider) === DEEPSEEK_PROVIDER
            ? []
            : [{ label: '显示名称', value: 'display-name' }, { label: '接口协议', value: 'api' }]),
        ],
      },
      {
        key: 'value',
        kind: 'text',
        if: (data) => Boolean(data.field),
        question: '输入新值',
        placeholder: '…',
        parse: (raw, data) => {
          const field = asString(data.field);
          if (field === 'base-url') {
            const url = asString(raw)?.trim() ?? '';
            if (!url) throw new Error('Base URL 不能为空');
            // The llm-deepseek adapter expects the official root base URL
            // (it appends its own API paths); only pi-ai gateways get the
            // bare-origin -> /v1 normalization.
            if (asString(data.provider) === DEEPSEEK_PROVIDER) {
              return normalizeDeepseekBaseUrl(url);
            }
            return normalizeBaseUrl(url);
          }
          if (field === 'api') {
            const protocol = asString(raw)?.trim();
            if (!protocol || !(SUPPORTED_PI_AI_PROTOCOLS as readonly string[]).includes(protocol)) {
              throw new Error(`协议必须是 ${SUPPORTED_PI_AI_PROTOCOLS.join(' / ')}`);
            }
            return protocol;
          }
          const text = asString(raw)?.trim();
          if (!text) throw new Error('不能为空');
          return text;
        },
      },
    ],
    summary: (_ctx, data) =>
      Promise.resolve(
        `Provider：\`${asString(data.provider)}\`\n字段：\`${asString(data.field)}\`\n新值：\`${asString(data.value)}\``,
      ),
    execute: async (ctx, data) => {
      const providerId = asString(data.provider)!;
      const field = asString(data.field)!;
      const value = asString(data.value)!;
      if (providerId === DEEPSEEK_PROVIDER) await ctx.dshConfig.upsertDeepseekProvider({ baseURL: value });
      else await ctx.dshConfig.upsertPiAiProvider({
        id: providerId,
        ...(field === 'display-name' ? { displayName: value } : {}),
        ...(field === 'api' ? { api: value } : {}),
        ...(field === 'base-url' ? { baseURL: value } : {}),
      });
      return `已更新 provider \`${providerId}\`，下一条消息生效`;
    },
  },

  'provider-remove': {
    id: 'provider-remove',
    title: '删除 Provider',
    requireAdmin: true,
    confirm: true,
    steps: async (ctx) => [
      {
        key: 'provider',
        kind: 'options',
        question: '要删除哪个服务商？',
        options: await providerOptions(ctx),
      },
    ],
    summary: (_ctx, data) =>
      Promise.resolve(`将删除 provider：\`${asString(data.provider)}\`\n\n⚠️ 该操作会立即修改 dsh 配置${asString(data.provider) === DEEPSEEK_PROVIDER ? '，并移除对应凭据' : ''}，请确认。`),
    execute: async (ctx, data) => {
      const id = asString(data.provider)!;
      if (id === DEEPSEEK_PROVIDER) {
        await ctx.dshConfig.removeDeepseekProvider();
        return `已删除 provider：\`${id}\`（含 llm-deepseek 段及对应凭据）。`;
      }
      const removed = await ctx.dshConfig.removePiAiProvider(id);
      return removed
        ? `已删除 provider：\`${id}\`（dsh 配置已更新，下一请求生效）。`
        : `未找到 provider：\`${id}\`。`;
    },
  },

  'model-add': {
    id: 'model-add',
    title: '添加模型',
    requireAdmin: true,
    confirm: true,
    steps: async (ctx) => [
      {
        key: 'provider',
        kind: 'options',
        question: '加到哪个服务商？',
        options: await providerOptions(ctx),
      },
      {
        key: 'models',
        kind: 'text',
        question: '模型 ID（多个用逗号分隔）',
        placeholder: 'doubao-seed-2-0-lite-260428',
        parse: (raw) => splitCsv(asString(raw) ?? ''),
      },
      {
        key: 'images',
        kind: 'options',
        question: '能看图吗？',
        options: [{ label: '自动判断', value: 'auto' }, { label: '能看图', value: 'yes' }],
      },
    ],
    summary: (_ctx, data) =>
      Promise.resolve(`Provider：\`${asString(data.provider)}\`\n模型：${asStringList(data.models).map((id) => `\`${id}\``).join('、')}`),
    execute: async (ctx, data) => {
      const providerId = asString(data.provider)!;
      const models = asStringList(data.models);
      for (const id of models) {
        const entry = { id, ...(data.images === 'yes' ? { inputModalities: ['text' as const, 'image' as const] } : {}) };
        if (providerId === DEEPSEEK_PROVIDER) await ctx.dshConfig.addDeepseekModel(entry);
        else await ctx.dshConfig.addPiAiModel(providerId, entry);
      }
      return `✅ 已添加 ${String(models.length)} 个模型`;
    },
  },

  'model-remove': {
    id: 'model-remove',
    title: '删除模型',
    requireAdmin: true,
    confirm: true,
    steps: async (ctx) => {
      const written = await ctx.dshConfig.writtenModels();
      return [
        {
          key: 'provider',
          kind: 'options',
          question: '从哪个服务商删除？',
          options: await providerOptions(ctx, ({ id }) => written.has(id)),
        },
        {
          key: 'model',
          kind: 'options',
          question: '选择要删除的模型',
          options: (_ctx, data) => (written.get(asString(data.provider)!) ?? []).slice(0, MAX_LISTED_MODELS)
            .map((id) => ({ label: id, value: id })),
        },
      ];
    },
    summary: (_ctx, data) =>
      Promise.resolve(
        `Provider：\`${asString(data.provider)}\`\n模型：\`${asString(data.model)}\``,
      ),
    execute: async (ctx, data) => {
      const providerId = asString(data.provider)!;
      const modelId = asString(data.model)!;
      const removed =
        providerId === DEEPSEEK_PROVIDER
          ? await ctx.dshConfig.removeDeepseekModel(modelId)
          : await ctx.dshConfig.removePiAiModel(providerId, modelId);
      return removed
        ? `已删除模型：\`${providerId}\` → \`${modelId}\`。`
        : `未找到模型：\`${modelId}\`（provider \`${providerId}\`）。`;
    },
  },

  'model-find': {
    id: 'model-find',
    title: '查找模型',
    steps: modelSteps,
    execute: async (ctx, data) => switchModel(ctx, asString(data.model)!),
  },

  'model-default': {
    id: 'model-default',
    title: '设默认模型',
    requireAdmin: true,
    steps: modelSteps,
    execute: async (ctx, data) => {
      const { provider, model } = await ctx.dshConfig.setDefaultModel(asString(data.model)!);
      await ctx.setDefaultModelPreference?.(`${provider}/${model}`);
      return `✅ 默认模型已设为 \`${provider}/${model}\``;
    },
  },

  'key-set': {
    id: 'key-set',
    title: '更换密钥',
    requireAdmin: true,
    steps: async (ctx) => [
      {
        key: 'provider',
        kind: 'options',
        question: '换哪个服务商的密钥？',
        options: await providerOptions(ctx),
      },
    ],
    execute: async (ctx, data) => {
      const id = asString(data.provider)!;
      const provider = (await ctx.dshConfig.listProviders()).find((candidate) => candidate.id === id);
      const reference = provider?.credentialRef ?? credentialNameFor(id);
      await askForKey(ctx, reference, () => connectBelow(ctx, { id }, reference));
      return KEY_BELOW;
    },
  },

  'key-remove': {
    id: 'key-remove',
    title: '删除凭据',
    requireAdmin: true,
    confirm: true,
    steps: async (ctx) => [
      {
        key: 'ref',
        kind: 'options',
        question: '选择要删除的密钥',
        options: await credentialRefOptions(ctx).catch(() => []),
      },
    ],
    summary: (_ctx, data) => Promise.resolve(`将删除凭据引用：\`${asString(data.ref)}\``),
    execute: async (ctx, data) => {
      const ref = asString(data.ref)!;
      const removed = await ctx.dshConfig.removeCredential(ref);
      return removed ? `已删除凭据 \`${ref}\`。` : `未找到凭据 \`${ref}\`。`;
    },
  },
};

const KEY_BELOW = '👇 在下面的卡片里填写密钥';

async function askForKey(ctx: ConfigWizardContext, reference: string, stored: () => Promise<void>): Promise<void> {
  if (!ctx.requestSecret) throw new Error('当前渠道无法打开安全表单');
  const { saved } = await ctx.requestSecret(reference);
  void saved.then((done) => done ? stored() : undefined).catch((error: unknown) => {
    log.warn('wizard', 'connect-failed', { scope: ctx.scope, error });
  });
}

/** Read the provider's models with the key just stored, which also shows whether the key works. */
async function connect(ctx: ConfigWizardContext, draft: DshProviderDraft, reference: string): Promise<string> {
  const { displayName, models, problem } = await ctx.dshConfig.connectProvider(draft, reference);
  if (models.length === 0) throw new Error(problem ?? '这个密钥用不了');
  return problem === undefined || draft.models
    ? `✅ 已添加 ${displayName}，共 ${String(models.length)} 个模型`
    : `⚠️ 已保存 ${displayName}，但没有拉取到最新模型：${problem}`;
}

/** Connect once the key arrives, and go on in a card of its own. */
async function connectBelow(ctx: ConfigWizardContext, draft: DshProviderDraft, reference: string): Promise<void> {
  // The tapped card already says where the key goes; what follows is a card of its own.
  const { cardMessageId: _tapped, ...below } = ctx;
  try {
    await sendWizardMarkdown(below, await connect(below, draft, reference));
    await showConfigHub(below);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (draft.baseURL === undefined) {
      await sendWizardMarkdown(below, `⚠️ 操作失败：${reason}`);
      return;
    }
    await sendWizardMarkdown(below, `⚠️ 没有拉取到模型列表：${reason}\n密钥或地址不对，请重新添加；地址本来就不提供列表，在下面继续`);
    await beginWizard(below, 'provider-add', { provider: OTHER, 'base-url': draft.baseURL, manual: 'yes' });
  }
}

async function switchModel(ctx: ConfigWizardContext, selection: string): Promise<string> {
  let route;
  try {
    route = await ctx.dshConfig.useModel(selection, ctx.accessManager.isAdmin(ctx.senderId));
  } catch (error) {
    return `⚠️ 操作失败：${error instanceof Error ? error.message : String(error)}`;
  }
  if (!route) return '⚠️ 该模型已不可用，请刷新后重试。';
  const chosen = `${route.provider}/${route.model}`;
  ctx.models.set(ctx.scope, chosen);
  return `已切换到 \`${chosen}\`，下一条消息生效，上下文保留。`;
}

async function stepOptions(
  step: WizardFlowStep | undefined,
  ctx: ConfigWizardContext,
  data: WizardData,
): Promise<WizardOption[] | undefined> {
  if (!step) return undefined;
  if (typeof step.options === 'function') {
    return step.options(ctx, data);
  }
  return step.options;
}

async function nextPendingStep(
  steps: WizardFlowStep[],
  data: WizardData,
  from: number,
): Promise<number> {
  let index = from;
  while (index < steps.length) {
    const step = steps[index];
    if (!step?.if || step.if(data)) return index;
    index += 1;
  }
  return steps.length;
}

async function renderCurrentStep(ctx: ConfigWizardContext, state: WizardState, problem?: string): Promise<void> {
  const flow = FLOWS[state.flow as ConfigWizardFlowId];
  if (!flow) {
    ctx.wizards.clear(ctx.scope);
    await conclude(ctx, '⚠️ 未知的向导流程，已取消。');
    return;
  }
  const steps = await flow.steps(ctx);
  const step = steps[state.step];
  if (!step) {
    await finalize(ctx, state, flow);
    return;
  }
  const options = await stepOptions(step, ctx, state.data);
  const common = {
    flow: flow.id,
    step: state.step,
    question: step.question,
    ...(step.hint === undefined ? {} : { hint: step.hint }),
    ...(problem === undefined ? {} : { problem }),
  };
  const card = step.kind === 'options' && options
    ? renderWizardOptionsCard({ ...common, options })
    : renderWizardTextStepCard({
        ...common,
        ...(step.optional === true ? {} : { required: true }),
        ...(step.placeholder === undefined ? {} : { placeholder: step.placeholder }),
      });
  if (await presentCard(ctx, card)) return;
  await sendWizardMarkdown(
    ctx,
    [
      `【${flow.title}】${step.question}`,
      ...(options ? [options.map((option) => `\`${option.label}\``).join('、')] : []),
      '（当前环境不支持交互卡片，请用文字命令完成该操作）',
    ].join('\n\n'),
  );
}

async function renderConfirmation(ctx: ConfigWizardContext, state: WizardState, flow: WizardFlow): Promise<void> {
  const summary = await flowSummary(ctx, flow, state.data);
  const card = renderWizardConfirmStepCard({ flow: flow.id, step: state.step, summary });
  if (!await presentCard(ctx, card)) await sendWizardMarkdown(ctx, `【确认】\n\n${summary}`);
}

async function finalize(ctx: ConfigWizardContext, state: WizardState, flow: WizardFlow): Promise<void> {
  ctx.wizards.clear(ctx.scope);
  if (flow.requireAdmin && !ctx.accessManager.isAdmin(ctx.senderId)) {
    await conclude(ctx, '仅管理员可执行该操作，向导已取消。');
    return;
  }
  try {
    await conclude(ctx, await flow.execute(ctx, state.data));
  } catch (error) {
    await conclude(ctx, `⚠️ 操作失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function beginWizard(ctx: ConfigWizardContext, flowId: ConfigWizardFlowId, data: WizardData = {}): Promise<void> {
  const flow = FLOWS[flowId];
  if (!flow) return;
  if (flow.requireAdmin && !ctx.accessManager.isAdmin(ctx.senderId)) {
    await sendWizardMarkdown(ctx, '仅管理员可执行该操作。');
    return;
  }
  ctx.wizards.begin(ctx.scope, flowId, data);
  const state = ctx.wizards.get(ctx.scope)!;
  const steps = await flow.steps(ctx);
  state.step = await nextPendingStep(steps, state.data, steps.findLastIndex(({ key }) => key in state.data) + 1);
  ctx.wizards.set(ctx.scope, state);
  await renderCurrentStep(ctx, state);
}

async function storeAnswerAndAdvance(
  ctx: ConfigWizardContext,
  state: WizardState,
  rawAnswer: StepAnswer,
): Promise<void> {
  const flow = FLOWS[state.flow as ConfigWizardFlowId];
  const steps = await flow!.steps(ctx);
  const step = steps[state.step];
  if (!step) return;
  let answer: StepAnswer = rawAnswer;
  if (step.parse) {
    try {
      answer = step.parse(rawAnswer ?? '', state.data);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await renderCurrentStep(ctx, state, message);
      return;
    }
  }
  if (answer === undefined && !step.optional) {
    await renderCurrentStep(ctx, state, '该项不能为空');
    return;
  }
  state.data = { ...state.data, [step.key]: answer };
  state.step = await nextPendingStep(steps, state.data, state.step + 1);
  ctx.wizards.set(ctx.scope, state);
  if (state.step >= steps.length) {
    if (flow!.confirm) {
      await renderConfirmation(ctx, state, flow!);
      return;
    }
    await finalize(ctx, state, flow!);
    return;
  }
  await renderCurrentStep(ctx, state);
}

/** Route a card action whose `value.cmd === 'wizard'`. */
export async function handleWizardCardAction(
  value: Record<string, unknown>,
  formValue: Record<string, unknown> | undefined,
  ctx: ConfigWizardContext,
): Promise<void> {
  const flowId = value.flow as ConfigWizardFlowId;
  const step = typeof value.step === 'number' ? value.step : Number(value.step);
  const state = ctx.wizards.get(ctx.scope);
  if (state?.flow === flowId && state.step !== step) {
    // A second tap that raced the card's update: show where the wizard is, never answer or execute for it.
    const flow = FLOWS[flowId];
    if (state.step < (await flow.steps(ctx)).length) await renderCurrentStep(ctx, state);
    else await renderConfirmation(ctx, state, flow);
    return;
  }
  if (!state || state.flow !== flowId) {
    await conclude(
      ctx,
      '⚠️ 该向导已失效或已过期（30 分钟无操作自动取消），请重新发起。',
    );
    return;
  }
  if (value.cancel !== undefined) {
    ctx.wizards.clear(ctx.scope);
    await conclude(ctx, '已取消。');
    return;
  }
  if (value.confirm !== undefined) {
    await finalize(ctx, state, FLOWS[flowId]);
    return;
  }
  if (value.choose !== undefined || value.select !== undefined) {
    const flow = FLOWS[flowId];
    const steps = await flow.steps(ctx);
    const options = await stepOptions(steps[step], ctx, state.data);
    // A dropdown reports what was chosen as its option.
    const chosen = value.select === undefined ? value.choose : value.option;
    const option = options?.find((candidate) => candidate.value === chosen);
    if (!option) {
      await renderCurrentStep(ctx, state, '选项已失效，请重新选择。');
      return;
    }
    await storeAnswerAndAdvance(ctx, state, option.value);
    return;
  }
  if (value.submit !== undefined) {
    await storeAnswerAndAdvance(ctx, state, formValue?.answer as StepAnswer);
    return;
  }
}

export async function showConfigHub(ctx: ConfigWizardContext): Promise<void> {
  const providers = await ctx.dshConfig.listProviders();
  const defaultSelection = await ctx.dshConfig.defaultModelSelection();
  const currentModel =
    ctx.models.get(ctx.scope) ??
    (await ctx.resolveDefaultModel?.()) ??
    ctx.defaultModel;
  const currentRoute = await ctx.dshConfig.routeOf(currentModel);
  const currentSelection = currentRoute
    ? `${currentRoute.provider}/${currentRoute.model}`
    : currentModel;
  if (await presentCard(ctx, renderConfigHubCard({ providers, defaultSelection, currentModel, currentSelection }))) return;
  const lines = providers.map((provider) => {
    const models = provider.models.map((model) => model.id).join(', ') || '(无)';
    return `- **${provider.id}**（${provider.displayName}）：${models}`;
  });
  await sendWizardMarkdown(
    ctx,
    ['**Provider / 模型 / 凭据管理**', '', ...lines, '', '当前环境不支持交互卡片，请用 `/provider` `/model` `/key` 文字命令。'].join('\n'),
  );
}

/** Refresh the hub after a change; the result is a toast on the tapped card, or a message without one. */
async function changed(ctx: ConfigWizardContext, markdown: string): Promise<string | undefined> {
  const tapped = ctx.cardMessageId !== undefined;
  if (!tapped) await sendWizardMarkdown(ctx, markdown);
  await showConfigHub(ctx);
  return tapped ? markdown : undefined;
}

/** Route a hub card action whose `value.cmd === 'cfg'`. */
export async function handleConfigHubAction(
  action: string,
  ctx: ConfigWizardContext,
  value: Record<string, unknown> = {},
): Promise<string | undefined> {
  switch (action) {
    case 'refresh':
      await showConfigHub(ctx);
      return;
    case 'model-use-direct':
      return changed(ctx, await switchModel(ctx, String(value.option)));
    case 'model-reset':
      ctx.models.clear(ctx.scope);
      return changed(ctx, `已恢复默认模型 \`${(await ctx.resolveDefaultModel?.()) ?? ctx.defaultModel}\`，下一条消息生效。`);
    case 'manage':
      if (typeof value.option !== 'string' || !Object.hasOwn(FLOWS, value.option)) return;
      await beginWizard(ctx, value.option as ConfigWizardFlowId);
      return;
    case 'model-find':
      await beginWizard(ctx, action);
      return;
    default:
      await sendWizardMarkdown(ctx, '未知操作。');
  }
}
