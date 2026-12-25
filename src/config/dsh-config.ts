import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Document, parseDocument } from 'yaml';
import { withFileLock, writeFileAtomic } from '../platform/atomic-write.js';
import { log } from '../core/logger.js';
import { resolveDshHome } from './dsh-runtime.js';
import { DshSettingsStore, type ModelRow } from './dsh-settings-store.js';
import {
  ModelsDevCatalog,
  type CatalogProvider,
  type ModelCatalog,
} from './model-catalog.js';

export const DEEPSEEK_NAMESPACE = 'llm-deepseek' satisfies ModelRow;
export const DEEPSEEK_PROVIDER = 'deepseek-official';
/** Providers dsh ships that the public model catalog lists under another id. */
const CATALOG_IDS: Readonly<Record<string, string>> = {
  [DEEPSEEK_PROVIDER]: 'deepseek',
  'ant-ling': 'bailing',
  fireworks: 'fireworks-ai',
  'kimi-coding': 'kimi-code-plan-cn',
  'openai-codex': 'openai',
  'qwen-token-plan': 'alibaba-token-plan',
  'qwen-token-plan-cn': 'alibaba-token-plan-cn',
  'qwen-token-plan-individual': 'alibaba-token-plan',
  'qwen-token-plan-individual-cn': 'alibaba-token-plan-cn',
  together: 'togetherai',
  'vercel-ai-gateway': 'vercel',
  'zai-coding-cn': 'zhipuai-coding-plan',
};
const DEEPSEEK_ORIGIN = 'https://api.deepseek.com';
/** Route that uses the DeepSeek account signed in through dsh instead of an API key. */
export const DEEPSEEK_ACCOUNT_PROVIDER = 'deepseek-account';
const DEEPSEEK_ACCOUNT_RECORD = 'deepseek-account-platform/default';
/**
 * The catalog dsh ships. A configured `models` list replaces it, so the bridge
 * starts from these entries whenever it adds the first custom one.
 */
const DEEPSEEK_CATALOG: ReadonlyArray<Record<string, unknown>> = [
  {
    id: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 1_048_576,
    inputModalities: ['text', 'image'],
    systemPromptUpdate: 'in-history',
    toolUpdate: 'addition-only',
  },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', contextWindow: 1_048_576 },
];
/** What dsh selects when nobody chose a default model. */
const DSH_DEFAULT_MODEL: DshModelSelection = { provider: DEEPSEEK_PROVIDER, model: 'deepseek-flash' };
export const DEEPSEEK_DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY';
export const PIAI_NAMESPACE = 'llm-pi-ai' satisfies ModelRow;
export const AGENT_DEFAULT_MODEL_NAMESPACE = 'agent-default-model' satisfies ModelRow;

/**
 * Wire protocols a dsh-llm-pi-ai profile may name. Mirrors
 * `supportedProtocols()` from @deepseek-ai/dsh-llm-pi-ai; anything else is
 * refused at configuration time by the official validator.
 */
export const SUPPORTED_PI_AI_PROTOCOLS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
] as const;
export type PiAiProtocol = (typeof SUPPORTED_PI_AI_PROTOCOLS)[number];

const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9._-]*$/;
/** POSIX identifier rule enforced by dsh-credentials for `.credentials.yaml`. */
const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface DshModelEntry {
  id: string;
  name?: string | undefined;
  contextWindow?: number | undefined;
  maxTokens?: number | undefined;
  inputModalities?: Array<'text' | 'image'> | undefined;
}

export interface DshProviderSummary {
  id: string;
  displayName: string;
  namespace: string;
  configured: boolean;
  credentialRef: string | undefined;
  credentialReady: boolean;
  models: DshModelEntry[];
  /** Whether dsh-lark-bot can add/update/remove this provider via chat. */
  managed: boolean;
}

export interface DshProviderManagerOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  credentialsFile?: string;
  catalog?: ModelCatalog;
}

export interface DshModelSelection {
  provider: string;
  model: string;
}

export interface DshPiAiProviderInput {
  id: string;
  displayName?: string;
  apiKeyEnv?: string;
  api?: string;
  baseURL?: string;
  models?: DshModelEntry[];
}

const PUBLIC_MODEL_CATALOG = new ModelsDevCatalog();

function isMapLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultModelSelectionFromSettings(
  settings: Record<string, unknown>,
): DshModelSelection | undefined {
  const section = settings[AGENT_DEFAULT_MODEL_NAMESPACE];
  if (typeof section === 'string') {
    return { provider: DEEPSEEK_PROVIDER, model: section };
  }
  if (isMapLike(section) && typeof section.model === 'string') {
    return {
      provider: typeof section.provider === 'string' ? section.provider : DEEPSEEK_PROVIDER,
      model: section.model,
    };
  }
  return undefined;
}

/** `llm-deepseek` names a model's input kinds `inputModalities`; `llm-pi-ai` names them `input`. */
type ModalityField = 'inputModalities' | 'input';

function declaredModalities(raw: Record<string, unknown>): Array<'text' | 'image'> | undefined {
  const value = raw.input ?? raw.inputModalities;
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (modality): modality is 'text' | 'image' => modality === 'text' || modality === 'image',
  );
}

function parseModels(value: unknown): DshModelEntry[] {
  return rawModels(value).flatMap((raw) => typeof raw.id === 'string' && raw.id.length > 0 ? [{
    id: raw.id,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    contextWindow: typeof raw.contextWindow === 'number' ? raw.contextWindow : undefined,
    maxTokens: typeof raw.maxTokens === 'number' ? raw.maxTokens : undefined,
    inputModalities: declaredModalities(raw),
  }] : []);
}

/** Raw model entries preserved verbatim so exotic fields survive round-trips. */
function rawModels(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is Record<string, unknown> => isMapLike(entry));
}

function deepseekModels(section: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(section.models) ? rawModels(section.models) : [...DEEPSEEK_CATALOG];
}

/** A model entry to store: `current` with the fields given in `input` changed and every other one kept. */
function modelRecord(
  input: DshModelEntry,
  field: ModalityField,
  current: Record<string, unknown> = {},
): Record<string, unknown> {
  const { id, inputModalities, ...rest } = input;
  const given = Object.entries({ ...rest, [field]: inputModalities }).filter(([, value]) => value !== undefined);
  return { ...current, id, ...Object.fromEntries(given) };
}

/** `models` with one model added, or changed when it is already there. */
function withModel(
  models: Record<string, unknown>[],
  input: DshModelEntry,
  field: ModalityField,
  provider: string,
): Record<string, unknown>[] {
  const existing = models.find((model) => model.id === input.id);
  if (!existing) return [...models, modelRecord(input, field)];
  if (Object.entries(input).every(([key, value]) => key === 'id' || value === undefined)) {
    throw new Error(`模型 ${input.id} 已存在于 ${provider}；如需声明它能看图，请加 --input-modalities text,image`);
  }
  return models.map((model) => model === existing ? modelRecord(input, field, existing) : model);
}

function origin(value: unknown): string | undefined {
  return typeof value === 'string' && URL.canParse(value) ? new URL(value).origin : undefined;
}

/**
 * Public catalog entries that describe a provider, best match first. Several
 * plans of one vendor can share a host, so the provider's own id and then the
 * closest path decide between them.
 */
function catalogEntriesFor(
  providers: readonly CatalogProvider[],
  providerId: string,
  baseURL: unknown,
): CatalogProvider[] {
  const id = CATALOG_IDS[providerId] ?? providerId;
  const endpoint = origin(baseURL);
  const path = (api: string | undefined) =>
    api !== undefined && String(baseURL).startsWith(api) ? api.length : 0;
  return providers
    .filter((provider) => provider.id === id || (endpoint !== undefined && origin(provider.api) === endpoint))
    .sort((a, b) => Number(b.id === id) - Number(a.id === id) || path(b.api) - path(a.api));
}

/**
 * Fill what a configured model leaves open with what is publicly known. The
 * configuration always wins. A model its own provider entry does not list, as
 * behind a private gateway, accepts images when most of the other providers
 * that offer the same model id say so.
 */
function describeModel(
  model: DshModelEntry,
  entries: readonly CatalogProvider[],
  providers: readonly CatalogProvider[],
): DshModelEntry {
  const offers = (from: readonly CatalogProvider[]) =>
    from.flatMap(({ models }) => models.filter(({ id }) => id === model.id));
  const known = offers(entries)[0];
  const elsewhere = known ? [] : offers(providers);
  const image = elsewhere.filter(({ inputModalities }) => inputModalities?.includes('image')).length * 2 > elsewhere.length;
  return {
    id: model.id,
    name: model.name ?? known?.name,
    contextWindow: model.contextWindow ?? known?.contextWindow,
    maxTokens: model.maxTokens ?? known?.maxTokens,
    inputModalities: model.inputModalities ?? known?.inputModalities ?? (image ? ['text', 'image'] : undefined),
  };
}

function validateProviderId(id: string): void {
  if (!PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(`provider id 必须是小写字母开头且仅含 a-z 0-9 . _ -，得到 "${id}"`);
  }
}

/**
 * Normalize an OpenAI-compatible gateway base URL. A bare origin (no path) is
 * completed with `/v1` (the conventional versioned route used by most
 * OpenAI-compatible gateways, including KingAI); a full chat endpoint is kept
 * as-is. Throws a clear error when the URL is not parseable / not http(s).
 */
export function normalizeBaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseURL 不是合法 URL：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseURL 仅支持 http/https：${url}`);
  }
  validateBaseUrl(url);
  const pathname = stripApiOperationSuffix(parsed.pathname);
  if (pathname === '') {
    parsed.pathname = '/v1';
  } else {
    parsed.pathname = pathname;
  }
  return parsed.toString();
}

/**
 * Normalize a deepseek-official base URL. The dsh llm-deepseek adapter also
 * appends its own API paths (`${baseURL}/chat/completions`), so a full
 * endpoint pasted by the user must be trimmed the same way — but unlike
 * pi-ai gateways the official API serves chat at the bare root, so we must
 * NOT default an empty path to `/v1`.
 */
export function normalizeDeepseekBaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseURL 不是合法 URL：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseURL 仅支持 http/https：${url}`);
  }
  validateBaseUrl(url);
  const pathname = stripApiOperationSuffix(parsed.pathname);
  if (pathname === '' || pathname === '/') {
    // Keep the official bare-root form (https://api.deepseek.com) without a
    // trailing slash; the adapter appends its own API paths.
    return parsed.origin;
  }
  parsed.pathname = pathname;
  return parsed.toString();
}

/**
 * The dsh pi-ai / llm-deepseek adapters build request URLs by appending the
 * API operation path to the configured base URL (e.g.
 * `${baseURL}/chat/completions`). Users routinely paste the full endpoint
 * from gateway docs, which would otherwise produce a doubled path and a
 * gateway 404 — trim those operation suffixes here.
 */
const API_OPERATION_SUFFIXES = ['/chat/completions', '/responses', '/messages'];

function stripApiOperationSuffix(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  for (const suffix of API_OPERATION_SUFFIXES) {
    if (trimmed.endsWith(suffix)) {
      return trimmed.slice(0, trimmed.length - suffix.length).replace(/\/+$/, '');
    }
  }
  return trimmed;
}

function validateBaseUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseURL 不是合法 URL：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseURL 仅支持 http/https：${url}`);
  }
}

function assertProtocol(api: string): asserts api is PiAiProtocol {
  if (!(SUPPORTED_PI_AI_PROTOCOLS as readonly string[]).includes(api)) {
    throw new Error(`不支持的 API 协议 "${api}"，可选：${SUPPORTED_PI_AI_PROTOCOLS.join(' / ')}`);
  }
}

function parseYamlMap(text: string | undefined, filename: string): Record<string, unknown> {
  if (text === undefined || text.trim().length === 0) return {};
  const document = parseDocument(text, { prettyErrors: true });
  if (document.errors.length > 0) {
    throw new Error(`invalid dsh config at ${filename}: ${document.errors.map((e) => e.message).join('; ')}`);
  }
  const root = document.toJS() ?? {};
  if (!isMapLike(root)) {
    throw new TypeError(`dsh config ${filename} must be a mapping`);
  }
  return root;
}

/** Version 1 nests references under `refs`; dsh before 0.3 kept them at the top level. */
function credentialRefs(root: Record<string, unknown>): Record<string, unknown> {
  if (!('version' in root)) return root;
  return isMapLike(root.refs) ? root.refs : {};
}

/**
 * Open the credential document in the layout dsh 0.3 accepts. A flat document
 * is nested under `refs`, the same upgrade dsh performs when it starts.
 */
function credentialDocument(text: string | undefined, filename: string): Document {
  if (text === undefined || Object.keys(parseYamlMap(text, filename)).length === 0) {
    return new Document({ version: 1, refs: {} });
  }
  const document = parseDocument(text);
  if (document.has('version')) return document;
  const upgraded = new Document({ version: 1 });
  upgraded.set('refs', document.contents);
  return upgraded;
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A pi-ai provider's configuration with the given fields changed; a new one must be complete. */
function providerSection(input: DshPiAiProviderInput, existing: unknown): Record<string, unknown> {
  const section: Record<string, unknown> = isMapLike(existing) ? { ...existing } : {};
  if (input.displayName !== undefined) section.displayName = input.displayName;
  if (input.apiKeyEnv !== undefined) section.apiKeyEnv = input.apiKeyEnv;
  if (input.api !== undefined) {
    assertProtocol(input.api);
    section.api = input.api;
  }
  if (input.baseURL !== undefined) section.baseURL = normalizeBaseUrl(input.baseURL);
  if (input.models !== undefined) {
    const current = rawModels(section.models);
    section.models = input.models.map((model) =>
      modelRecord(model, 'input', current.find(({ id }) => id === model.id)));
  }
  if (isMapLike(existing)) return section;
  if (section.api === undefined) {
    throw new Error('新增自定义 provider 必须指定 --api（openai-completions / openai-responses / anthropic-messages）');
  }
  if (section.baseURL === undefined) throw new Error('新增自定义 provider 必须指定 --base-url');
  if (rawModels(section.models).length === 0) {
    throw new Error('新增自定义 provider 至少需要一个 --model（models 不能为空）');
  }
  if (input.models?.some(({ id }) => id.length === 0)) throw new Error('--model 不能为空');
  return section;
}

/** A provider the user configured wins over the built-in DeepSeek one. */
function routeIn(providers: readonly DshProviderSummary[], selection: string): DshModelSelection | undefined {
  const separator = selection.indexOf('/');
  const model = separator > 0 ? selection.slice(separator + 1) : selection;
  const offering = providers.filter((provider) => separator > 0
    // An empty list means that only dsh knows what the provider offers.
    ? provider.id === selection.slice(0, separator)
      && (provider.models.some(({ id }) => id === model) || (provider.namespace === PIAI_NAMESPACE && provider.models.length === 0))
    : provider.models.some(({ id }) => id === model));
  const provider = offering.find(({ configured }) => configured) ?? offering[0];
  return provider && { provider: provider.id, model };
}

export class DshProviderManager {
  private readonly home: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly settings: DshSettingsStore;
  private readonly credentialsFile: string;
  private readonly catalog: ModelCatalog;

  constructor(options: DshProviderManagerOptions = {}) {
    this.home = options.home ?? homedir();
    this.env = options.env ?? process.env;
    const dshHome = resolveDshHome(this.home, this.env);
    this.settings = new DshSettingsStore(dshHome);
    this.credentialsFile = options.credentialsFile ?? join(dshHome, '.credentials.yaml');
    const catalogUrl = this.env.DSH_LARK_MODEL_CATALOG_URL;
    this.catalog = options.catalog ?? (
      catalogUrl ? new ModelsDevCatalog({ url: catalogUrl }) : PUBLIC_MODEL_CATALOG
    );
  }

  async readSettings(): Promise<Record<string, unknown>> {
    return this.settings.effective();
  }

  private deepseekSection(): Record<string, unknown> {
    return this.settings.effective()[DEEPSEEK_NAMESPACE] ?? {};
  }

  async readCredentials(): Promise<Record<string, string>> {
    const root = parseYamlMap(await readOptional(this.credentialsFile), this.credentialsFile);
    const entries: Record<string, string> = {};
    for (const [key, value] of Object.entries(credentialRefs(root))) {
      if (typeof value === 'string' && value.length > 0) entries[key] = value;
    }
    return entries;
  }

  async hasCredential(ref: string): Promise<boolean> {
    const entries = await this.readCredentials();
    if (entries[ref]) return true;
    return Boolean(this.env[ref]?.trim());
  }

  async listCredentialRefs(): Promise<string[]> {
    return Object.keys(await this.readCredentials());
  }

  async listProviders(): Promise<DshProviderSummary[]> {
    const settings = await this.readSettings();
    let catalogProviders: CatalogProvider[] = [];
    try {
      catalogProviders = await this.catalog.listProviders();
    } catch (error) {
      // `models.dev` (the default of DSH_LARK_MODEL_CATALOG_URL) may be
      // unreachable from some regions (e.g. mainland China), so a refresh
      // timeout is expected and benign — the catalog is best-effort with a
      // short-TTL cache and stale-on-error. Keep it as informational noise
      // rather than a per-invocation warning (issue #112 Bug E).
      log.info('model-catalog', 'refresh-failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const providers = [
      await this.describeDeepseek(settings, catalogProviders),
      ...(await this.describeAccount(settings)),
      ...(await this.describePiAi(settings, catalogProviders)),
    ];
    const configuredDefault = defaultModelSelectionFromSettings(settings);
    if (!configuredDefault) return providers;
    return providers.map((provider) => {
      if (
        provider.id !== configuredDefault.provider
        || provider.models.some((model) => model.id === configuredDefault.model)
      ) return provider;
      return { ...provider, models: [...provider.models, { id: configuredDefault.model }] };
    });
  }

  private async describeDeepseek(
    settings: Record<string, unknown>,
    catalogProviders: readonly CatalogProvider[],
  ): Promise<DshProviderSummary> {
    const deepseek = isMapLike(settings[DEEPSEEK_NAMESPACE])
      ? settings[DEEPSEEK_NAMESPACE]
      : {};
    const credentialRef =
      typeof deepseek.apiKeyEnv === 'string' && deepseek.apiKeyEnv.length > 0
        ? deepseek.apiKeyEnv
        : DEEPSEEK_DEFAULT_API_KEY_ENV;
    const entries = catalogEntriesFor(catalogProviders, DEEPSEEK_PROVIDER, deepseek.baseURL);
    const declared = parseModels(deepseekModels(deepseek));
    // dsh sends any model id to DeepSeek, so what the catalog adds can be used as well.
    const others = (entries[0]?.models ?? []).filter(({ id }) => !declared.some((model) => model.id === id));
    return {
      id: DEEPSEEK_PROVIDER,
      displayName: entries[0]?.name ?? DEEPSEEK_PROVIDER,
      namespace: DEEPSEEK_NAMESPACE,
      configured: Object.keys(deepseek).length > 0,
      credentialRef,
      credentialReady: await this.hasCredential(credentialRef),
      models: [...declared.map((model) => describeModel(model, entries, catalogProviders)), ...others],
      managed: true,
    };
  }

  /** Present only while a DeepSeek account is signed in, or is the chosen default. */
  private async describeAccount(settings: Record<string, unknown>): Promise<DshProviderSummary[]> {
    const root = parseYamlMap(await readOptional(this.credentialsFile), this.credentialsFile);
    const signedIn = isMapLike(root.records) && DEEPSEEK_ACCOUNT_RECORD in root.records;
    if (!signedIn && defaultModelSelectionFromSettings(settings)?.provider !== DEEPSEEK_ACCOUNT_PROVIDER) {
      return [];
    }
    return [{
      id: DEEPSEEK_ACCOUNT_PROVIDER,
      displayName: 'DeepSeek 账号',
      namespace: 'llm-deepseek-account',
      configured: true,
      credentialRef: undefined,
      credentialReady: signedIn,
      models: parseModels(DEEPSEEK_CATALOG),
      managed: false,
    }];
  }

  private async describePiAi(
    settings: Record<string, unknown>,
    catalogProviders: readonly CatalogProvider[],
  ): Promise<DshProviderSummary[]> {
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const summaries: DshProviderSummary[] = [];
    for (const [id, raw] of Object.entries(providers)) {
      const profile = isMapLike(raw) ? raw : {};
      const ref =
        typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv.length > 0
          ? profile.apiKeyEnv
          : undefined;
      const entries = catalogEntriesFor(catalogProviders, id, profile.baseURL);
      const declared = parseModels(profile.models);
      summaries.push({
        id,
        displayName: typeof profile.displayName === 'string'
          ? profile.displayName
          : entries[0]?.name ?? id,
        namespace: PIAI_NAMESPACE,
        configured: true,
        credentialRef: ref,
        credentialReady: ref === undefined ? false : await this.hasCredential(ref),
        // dsh refuses a model missing from the list; without a list it serves its own catalog.
        models: declared.length > 0
          ? declared.map((model) => describeModel(model, entries, catalogProviders))
          : entries[0]?.models ?? [],
        managed: true,
      });
    }
    return summaries;
  }

  /** Read the full `agent-default-model` selection (provider + model). */
  async defaultModelSelection(): Promise<DshModelSelection | undefined> {
    return defaultModelSelectionFromSettings(await this.readSettings()) ?? DSH_DEFAULT_MODEL;
  }

  /** Resolve a bare model id or an explicit `<provider>/<model>` selection. */
  async resolveModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    return routeIn(await this.listProviders(), selection);
  }

  /** Resolve a model route and make sure dsh knows what the model can do. */
  async resolveRuntimeModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    const providers = await this.listProviders();
    const route = routeIn(providers, selection);
    const model = providers.find(({ id }) => id === route?.provider)?.models.find(({ id }) => id === route?.model);
    if (route && model?.inputModalities?.includes('image')) await this.declareImageInput(route);
    return route;
  }

  async setDefaultModel(model: string): Promise<void> {
    if (!model.trim()) throw new Error('默认模型不能为空');
    const route = await this.resolveModelRoute(model);
    if (!route) {
      throw new Error(
        `模型 ${model} 未在任何已配置 provider 中找到，无法设为默认；可先 /model add 或 /provider add 添加。`,
      );
    }
    // dsh's official `agent-default-model` schema requires BOTH provider and
    // model; writing only `model` makes the section unreadable for the runtime.
    await this.settings.write(AGENT_DEFAULT_MODEL_NAMESPACE, {
      provider: route.provider,
      model: route.model,
    });
  }

  async upsertDeepseekProvider(input: {
    baseURL?: string;
    apiKeyEnv?: string;
    apiKey?: string;
  }): Promise<void> {
    if (input.apiKey !== undefined) {
      const stored = this.deepseekSection().apiKeyEnv;
      const ref = input.apiKeyEnv ?? (typeof stored === 'string' && stored.length > 0 ? stored : DEEPSEEK_DEFAULT_API_KEY_ENV);
      await this.setCredential(ref, input.apiKey);
    }
    await this.settings.update(DEEPSEEK_NAMESPACE, (section) => ({
      ...section,
      ...(input.baseURL === undefined ? {} : { baseURL: normalizeDeepseekBaseUrl(input.baseURL) }),
      ...(input.apiKeyEnv === undefined ? {} : { apiKeyEnv: input.apiKeyEnv }),
    }));
  }

  async removeDeepseekProvider(): Promise<void> {
    const section = this.deepseekSection();
    await this.settings.clear(DEEPSEEK_NAMESPACE);
    await this.removeCredential(
      typeof section.apiKeyEnv === 'string' && section.apiKeyEnv.length > 0
        ? section.apiKeyEnv
        : DEEPSEEK_DEFAULT_API_KEY_ENV,
    );
  }

  async addDeepseekModel(input: DshModelEntry): Promise<void> {
    await this.settings.update(DEEPSEEK_NAMESPACE, (section) => ({
      ...section,
      models: withModel(deepseekModels(section), input, 'inputModalities', DEEPSEEK_PROVIDER),
    }));
  }

  /** dsh drops images for a model unless its entry declares them; write that down once. */
  private async declareImageInput({ provider, model }: DshModelSelection): Promise<void> {
    const image: DshModelEntry = { id: model, inputModalities: ['text', 'image'] };
    if (provider === DEEPSEEK_PROVIDER) {
      await this.settings.update(DEEPSEEK_NAMESPACE, (section) => {
        // Without a list of its own, dsh follows the one DeepSeek publishes, image input included.
        if (section.models === undefined && (origin(section.baseURL) ?? DEEPSEEK_ORIGIN) === DEEPSEEK_ORIGIN) return undefined;
        const models = deepseekModels(section);
        if (models.find(({ id }) => id === model)?.inputModalities !== undefined) return undefined;
        return { ...section, models: withModel(models, image, 'inputModalities', provider) };
      });
      return;
    }
    await this.updateProviders((providers) => {
      const section = providers[provider];
      if (!isMapLike(section)) return undefined;
      const models = rawModels(section.models);
      const entry = models.find(({ id }) => id === model);
      if (!entry || entry.input !== undefined) return undefined;
      return { ...providers, [provider]: { ...section, models: withModel(models, image, 'input', provider) } };
    });
  }

  /** Change the pi-ai providers; `undefined` leaves them alone. */
  private async updateProviders(
    change: (providers: Record<string, unknown>) => Record<string, unknown> | undefined,
  ): Promise<void> {
    await this.settings.update(PIAI_NAMESPACE, (piAi) => {
      const providers = change(isMapLike(piAi.providers) ? piAi.providers : {});
      if (providers === undefined) return undefined;
      return Object.keys(providers).length === 0 ? null : { ...piAi, providers };
    });
  }

  async removeDeepseekModel(id: string): Promise<boolean> {
    let removed = false;
    await this.settings.update(DEEPSEEK_NAMESPACE, (section) => {
      const models = deepseekModels(section);
      const next = models.filter((model) => model.id !== id);
      removed = next.length < models.length;
      return removed ? { ...section, models: next } : undefined;
    });
    return removed;
  }

  async upsertPiAiProvider(input: DshPiAiProviderInput): Promise<void> {
    validateProviderId(input.id);
    await this.updateProviders((providers) => ({
      ...providers,
      [input.id]: providerSection(input, providers[input.id]),
    }));
  }

  async removePiAiProvider(id: string): Promise<boolean> {
    let removed = false;
    await this.updateProviders((providers) => {
      removed = id in providers;
      return removed ? Object.fromEntries(Object.entries(providers).filter(([key]) => key !== id)) : undefined;
    });
    return removed;
  }

  /**
   * Heal the common misconfiguration where a credential was stored under the
   * provider id (`/key set kingapi …`) but the provider never got an
   * apiKeyEnv. Links the ref to the matching pi-ai provider once; returns
   * true when a link was applied. Idempotent and a no-op when the provider
   * already has a ref or no matching credential exists.
   */
  async linkCredentialRefIfMissing(providerId: string): Promise<boolean> {
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const section = isMapLike(providers[providerId]) ? providers[providerId] : {};
    if (typeof section.apiKeyEnv === 'string' && section.apiKeyEnv.length > 0) {
      return false;
    }
    if (!(await this.hasCredential(providerId))) return false;
    await this.upsertPiAiProvider({ id: providerId, apiKeyEnv: providerId });
    return true;
  }

  async addPiAiModel(providerId: string, input: DshModelEntry): Promise<void> {
    validateProviderId(providerId);
    await this.updateProviders((providers) => {
      const section = providers[providerId];
      if (!isMapLike(section)) throw new Error(`provider ${providerId} 不存在，请先用 /provider add 创建`);
      return {
        ...providers,
        [providerId]: { ...section, models: withModel(rawModels(section.models), input, 'input', providerId) },
      };
    });
  }

  async removePiAiModel(providerId: string, modelId: string): Promise<boolean> {
    let removed = false;
    await this.updateProviders((providers) => {
      const section = providers[providerId];
      if (!isMapLike(section)) throw new Error(`provider ${providerId} 不存在`);
      const models = rawModels(section.models);
      const next = models.filter((model) => model.id !== modelId);
      removed = next.length < models.length;
      return removed ? { ...providers, [providerId]: { ...section, models: next } } : undefined;
    });
    return removed;
  }

  async setCredential(ref: string, value: string): Promise<void> {
    if (!CREDENTIAL_REF_PATTERN.test(ref)) {
      throw new Error(`非法凭据引用名：${ref}（应为 POSIX 环境变量名，如 OPENAI_API_KEY）`);
    }
    if (value.length === 0) throw new Error('凭据值不能为空');
    await mkdir(dirname(this.credentialsFile), { recursive: true, mode: 0o700 });
    await withFileLock(this.credentialsFile, async () => {
      const text = await readOptional(this.credentialsFile);
      const document = credentialDocument(text, this.credentialsFile);
      document.setIn(['refs', ref], value);
      await writeFileAtomic(this.credentialsFile, document.toString(), { mode: 0o600 });
    });
  }

  async removeCredential(ref: string): Promise<boolean> {
    let removed = false;
    await withFileLock(this.credentialsFile, async () => {
      const text = await readOptional(this.credentialsFile);
      const document = credentialDocument(text, this.credentialsFile);
      if (!document.hasIn(['refs', ref])) return;
      document.deleteIn(['refs', ref]);
      removed = true;
      await writeFileAtomic(this.credentialsFile, document.toString(), { mode: 0o600 });
    });
    return removed;
  }
}
