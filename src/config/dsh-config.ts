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
  name: string | undefined;
  contextWindow: number | undefined;
  maxTokens: number | undefined;
  inputModalities?: Array<'text' | 'image'> | undefined;
  imagePixelBudget?: number | undefined;
  imageMaxBytes?: number | undefined;
  /** Runtime catalog metadata; not written into the provider settings schema. */
  reasoningEfforts?: string[] | undefined;
}

const VISION_MODEL_ID_TOKEN = /(^|[-_.])(vision|vlm|vl|4v)([-_.]|$)/i;
const VISION_MODEL_ID_GPT4O = /(^|[-_.])4o([-_.]|$)/i;
const VISION_MODEL_ID_IMAGE = /image/i;

/**
 * Whether a model id signals image (vision) capabilities. The upstream harness
 * rejects image input for a model whose `inputModalities` does not include
 * `'image'`, so a vision model whose modality is left unset silently fails the
 * whole turn. This is a conservative name heuristic, used as a fallback when
 * the models.dev catalog does not declare the modality.
 */
export function isVisionModelId(modelId: string): boolean {
  return (
    VISION_MODEL_ID_TOKEN.test(modelId) ||
    VISION_MODEL_ID_GPT4O.test(modelId) ||
    VISION_MODEL_ID_IMAGE.test(modelId)
  );
}

/**
 * Default the input modalities for a vision-capable model to `['text','image']`.
 * `current` is the explicitly configured value (undefined when unset); pass
 * `catalogDeclaresImage` when the models.dev catalog marks the model as image
 * capable. Returns `current` unchanged for non-vision models so no model
 * config is rewritten; for vision models it guarantees both `text` and `image`
 * are declared.
 */
export function normalizeVisionModelInputModalities(
  id: string,
  current: Array<'text' | 'image'> | undefined,
  catalogDeclaresImage: boolean,
): Array<'text' | 'image'> | undefined {
  const isVision = catalogDeclaresImage || isVisionModelId(id);
  if (!isVision) return current;
  const result = new Set<'text' | 'image'>(current ?? []);
  result.add('text');
  result.add('image');
  return [...result];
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

function deepEqualJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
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

function parseModels(value: unknown): DshModelEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const models: DshModelEntry[] = [];
  for (const raw of value) {
    if (!isMapLike(raw) || typeof raw.id !== 'string' || raw.id.length === 0) continue;
    models.push({
      id: raw.id,
      name: typeof raw.name === 'string' ? raw.name : undefined,
      contextWindow:
        typeof raw.contextWindow === 'number' ? raw.contextWindow : undefined,
      maxTokens: typeof raw.maxTokens === 'number' ? raw.maxTokens : undefined,
      // A vision model whose modality is unset must still declare image input
      // (issue #96): without it the upstream harness rejects the image and the
      // whole turn fails.
      inputModalities: normalizeVisionModelInputModalities(
        raw.id,
        declaredModalities(raw),
        false,
      ),
      imagePixelBudget:
        typeof raw.imagePixelBudget === 'number' ? raw.imagePixelBudget : undefined,
      imageMaxBytes: typeof raw.imageMaxBytes === 'number' ? raw.imageMaxBytes : undefined,
    });
  }
  return models;
}

/** Raw model entries preserved verbatim so exotic fields survive round-trips. */
function rawModels(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is Record<string, unknown> => isMapLike(entry));
}

function deepseekModels(section: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(section.models) ? rawModels(section.models) : [...DEEPSEEK_CATALOG];
}

function modelRecord(input: DshModelEntry, field: ModalityField): Record<string, unknown> {
  const record: Record<string, unknown> = { id: input.id };
  if (input.name !== undefined) record.name = input.name;
  if (input.contextWindow !== undefined) record.contextWindow = input.contextWindow;
  if (input.maxTokens !== undefined) record.maxTokens = input.maxTokens;
  // Ensure a vision model is persisted with image input declared (issue #96),
  // even when `/model add` was issued without `--input-modalities`.
  const modalities = normalizeVisionModelInputModalities(
    input.id,
    input.inputModalities,
    false,
  );
  if (modalities !== undefined) record[field] = modalities;
  if (input.imagePixelBudget !== undefined) record.imagePixelBudget = input.imagePixelBudget;
  if (input.imageMaxBytes !== undefined) record.imageMaxBytes = input.imageMaxBytes;
  return record;
}

function normalizedOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

function catalogProviderFor(
  providers: readonly CatalogProvider[],
  input: { id: string; baseURL: unknown; credentialRef: string | undefined },
): CatalogProvider | undefined {
  const byId = providers.find((provider) => provider.id === input.id);
  if (byId) return byId;
  const byQualifiedId = providers.find(
    (provider) => input.id.startsWith(`${provider.id}-`) || input.id.endsWith(`-${provider.id}`),
  );
  if (byQualifiedId) return byQualifiedId;
  const origin = normalizedOrigin(input.baseURL);
  const byApi = origin === undefined
    ? undefined
    : providers.find((provider) => normalizedOrigin(provider.api) === origin);
  if (byApi) return byApi;
  return input.credentialRef === undefined || origin !== undefined
    ? undefined
    : providers.find((provider) => provider.env.includes(input.credentialRef!));
}

function mergeCatalogModels(
  catalog: CatalogProvider | undefined,
  configured: DshModelEntry[] | undefined,
): DshModelEntry[] {
  const models = new Map<string, DshModelEntry>();
  for (const model of catalog?.models ?? []) models.set(model.id, model);
  for (const model of configured ?? []) {
    const discovered = models.get(model.id);
    models.set(model.id, {
      id: model.id,
      name: model.name ?? discovered?.name,
      contextWindow: model.contextWindow ?? discovered?.contextWindow,
      maxTokens: model.maxTokens ?? discovered?.maxTokens,
      // The catalog marks a model image-capable via inputModalities; when the
      // user configured the model without declaring it, default the modality so
      // the harness accepts images (issue #96).
      inputModalities: normalizeVisionModelInputModalities(
        model.id,
        model.inputModalities ?? discovered?.inputModalities,
        discovered?.inputModalities?.includes('image') ?? false,
      ),
      imagePixelBudget: model.imagePixelBudget ?? discovered?.imagePixelBudget,
      imageMaxBytes: model.imageMaxBytes ?? discovered?.imageMaxBytes,
      reasoningEfforts: model.reasoningEfforts ?? discovered?.reasoningEfforts,
    });
  }
  return [...models.values()];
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
      return {
        ...provider,
        models: [...provider.models, {
          id: configuredDefault.model,
          name: undefined,
          contextWindow: undefined,
          maxTokens: undefined,
        }],
      };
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
    const catalog = catalogProviderFor(catalogProviders, {
      id: DEEPSEEK_PROVIDER,
      baseURL: deepseek.baseURL,
      credentialRef,
    });
    return {
      id: DEEPSEEK_PROVIDER,
      displayName: catalog?.name ?? DEEPSEEK_PROVIDER,
      namespace: DEEPSEEK_NAMESPACE,
      configured: Object.keys(deepseek).length > 0,
      credentialRef,
      credentialReady: await this.hasCredential(credentialRef),
      models: mergeCatalogModels(catalog, parseModels(deepseekModels(deepseek))),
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
      models: parseModels([...DEEPSEEK_CATALOG]) ?? [],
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
      const catalog = catalogProviderFor(catalogProviders, {
        id,
        baseURL: profile.baseURL,
        credentialRef: ref,
      });
      summaries.push({
        id,
        displayName: typeof profile.displayName === 'string'
          ? profile.displayName
          : catalog?.name ?? id,
        namespace: PIAI_NAMESPACE,
        configured: true,
        credentialRef: ref,
        credentialReady: ref === undefined ? false : await this.hasCredential(ref),
        models: mergeCatalogModels(catalog, parseModels(profile.models)),
        managed: true,
      });
    }
    return summaries;
  }

  /** Read the full `agent-default-model` selection (provider + model). */
  async defaultModelSelection(): Promise<DshModelSelection | undefined> {
    return defaultModelSelectionFromSettings(await this.readSettings()) ?? DSH_DEFAULT_MODEL;
  }

  /**
   * Resolve the provider that owns a model id across the configured providers.
   * Explicitly configured models (pi-ai providers / llm-deepseek section) win
   * over the built-in deepseek default catalog.
   */
  async resolveProviderForModel(modelId: string): Promise<DshProviderSummary | undefined> {
    const providers = await this.listProviders();
    const explicit = providers.filter((provider) => provider.configured);
    const owned = explicit.find((provider) =>
      provider.models.some((model) => model.id === modelId),
    );
    if (owned) return owned;
    return providers.find((provider) => provider.models.some((model) => model.id === modelId));
  }

  /** Resolve a bare model id or an explicit `<provider>/<model>` selection. */
  async resolveModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    const separator = selection.indexOf('/');
    if (separator > 0) {
      const providerId = selection.slice(0, separator);
      const modelId = selection.slice(separator + 1);
      const provider = (await this.listProviders()).find(
        (candidate) => candidate.id === providerId,
      );
      if (!provider?.models.some((model) => model.id === modelId)) return undefined;
      return { provider: provider.id, model: modelId };
    }
    const provider = await this.resolveProviderForModel(selection);
    if (!provider) return undefined;
    return { provider: provider.id, model: selection };
  }

  /** Resolve a model route and make its managed runtime catalog ready. */
  async resolveRuntimeModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    const route = await this.resolveModelRoute(selection);
    if (route !== undefined) await this.ensureRuntimeModelModalities(route);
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
    const current = this.deepseekSection();
    const section = { ...current };
    if (input.baseURL !== undefined) {
      section.baseURL = normalizeDeepseekBaseUrl(input.baseURL);
    }
    if (input.apiKeyEnv !== undefined) section.apiKeyEnv = input.apiKeyEnv;
    if (input.apiKey !== undefined) {
      const ref =
        typeof section.apiKeyEnv === 'string' && section.apiKeyEnv.length > 0
          ? section.apiKeyEnv
          : DEEPSEEK_DEFAULT_API_KEY_ENV;
      await this.setCredential(ref, input.apiKey);
    }
    await this.settings.write(DEEPSEEK_NAMESPACE, section);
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
    const current = this.deepseekSection();
    const models = deepseekModels(current);
    if (models.some((model) => model.id === input.id)) {
      throw new Error(`模型 ${input.id} 已存在于 ${DEEPSEEK_PROVIDER}`);
    }
    await this.settings.write(DEEPSEEK_NAMESPACE, {
      ...current,
      models: [...models, modelRecord(input, 'inputModalities')],
    });
  }

  /**
   * Declare image input for the selected vision model where the managed runtime
   * reads it: both providers treat an undeclared model as text-only and refuse
   * the image. Returns true only when settings were changed.
   */
  async ensureRuntimeModelModalities(route: DshModelSelection): Promise<boolean> {
    return route.provider === DEEPSEEK_PROVIDER
      ? this.ensureDeepseekModalities(route.model)
      : this.ensurePiAiModalities(route);
  }

  private async ensureDeepseekModalities(modelId: string): Promise<boolean> {
    if (!isVisionModelId(modelId)) return false;
    const current = this.deepseekSection();
    const models = deepseekModels(current);
    const existing = models.find((model) => model.id === modelId);
    const inputModalities = normalizeVisionModelInputModalities(
      modelId,
      existing && declaredModalities(existing),
      false,
    )!;
    if (existing && deepEqualJson(existing.inputModalities, inputModalities)) return false;
    await this.settings.write(DEEPSEEK_NAMESPACE, {
      ...current,
      models: existing
        ? models.map((model) => model === existing ? { ...model, inputModalities } : model)
        : [...models, { id: modelId, inputModalities }],
    });
    return true;
  }

  private async ensurePiAiModalities(route: DshModelSelection): Promise<boolean> {
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const section: unknown = providers[route.provider];
    if (!isMapLike(section)) return false;
    const models = rawModels(section.models);
    const existing = models.find((model) => model.id === route.model);
    if (existing === undefined || existing.input !== undefined) return false;
    const input = normalizeVisionModelInputModalities(route.model, declaredModalities(existing), false);
    if (input === undefined) return false;
    const { inputModalities: _misplaced, ...rest } = existing;
    await this.settings.write(PIAI_NAMESPACE, {
      ...piAi,
      providers: {
        ...providers,
        [route.provider]: {
          ...section,
          models: models.map((model) => model === existing ? { ...rest, input } : model),
        },
      },
    });
    return true;
  }

  async removeDeepseekModel(id: string): Promise<boolean> {
    const current = this.deepseekSection();
    const models = deepseekModels(current);
    const next = models.filter((model) => model.id !== id);
    if (next.length === models.length) return false;
    await this.settings.write(DEEPSEEK_NAMESPACE, { ...current, models: next });
    return true;
  }

  async upsertPiAiProvider(input: DshPiAiProviderInput): Promise<void> {
    validateProviderId(input.id);
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const existing = isMapLike(providers[input.id]) ? providers[input.id] : undefined;
    const section: Record<string, unknown> = existing === undefined ? {} : { ...existing };

    if (input.displayName !== undefined) section.displayName = input.displayName;
    if (input.apiKeyEnv !== undefined) section.apiKeyEnv = input.apiKeyEnv;
    if (input.api !== undefined) {
      assertProtocol(input.api);
      section.api = input.api;
    }
    if (input.baseURL !== undefined) {
      section.baseURL = normalizeBaseUrl(input.baseURL);
    }
    if (input.models !== undefined) section.models = input.models.map((model) => modelRecord(model, 'input'));

    if (existing === undefined) {
      if (typeof section.api !== 'string') {
        throw new Error('新增自定义 provider 必须指定 --api（openai-completions / openai-responses / anthropic-messages）');
      }
      assertProtocol(section.api);
      if (typeof section.baseURL !== 'string') {
        throw new Error('新增自定义 provider 必须指定 --base-url');
      }
      section.baseURL = normalizeBaseUrl(section.baseURL);
      const models = rawModels(section.models);
      if (models.length === 0) {
        throw new Error('新增自定义 provider 至少需要一个 --model（models 不能为空）');
      }
      for (const model of models) {
        if (typeof model.id !== 'string' || model.id.length === 0) {
          throw new Error(`--model 缺少有效 id：${JSON.stringify(model)}`);
        }
      }
    }

    await this.settings.write(PIAI_NAMESPACE, {
      ...piAi,
      providers: { ...providers, [input.id]: section },
    });
  }

  async removePiAiProvider(id: string): Promise<boolean> {
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    if (!(id in providers)) return false;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(providers)) {
      if (key !== id) next[key] = value;
    }
    if (Object.keys(next).length === 0) {
      await this.settings.clear(PIAI_NAMESPACE);
    } else {
      await this.settings.write(PIAI_NAMESPACE, { ...piAi, providers: next });
    }
    return true;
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
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const section = isMapLike(providers[providerId]) ? providers[providerId] : undefined;
    if (section === undefined) {
      throw new Error(`provider ${providerId} 不存在，请先用 /provider add 创建`);
    }
    const models = rawModels(section.models);
    if (models.some((model) => model.id === input.id)) {
      throw new Error(`模型 ${input.id} 已存在于 ${providerId}`);
    }
    await this.settings.write(PIAI_NAMESPACE, {
      ...piAi,
      providers: {
        ...providers,
        [providerId]: { ...section, models: [...models, modelRecord(input, 'input')] },
      },
    });
  }

  async removePiAiModel(providerId: string, modelId: string): Promise<boolean> {
    const settings = await this.readSettings();
    const piAi = isMapLike(settings[PIAI_NAMESPACE]) ? settings[PIAI_NAMESPACE] : {};
    const providers = isMapLike(piAi.providers) ? piAi.providers : {};
    const section = isMapLike(providers[providerId]) ? providers[providerId] : undefined;
    if (section === undefined) {
      throw new Error(`provider ${providerId} 不存在`);
    }
    const models = rawModels(section.models);
    const next = models.filter((model) => model.id !== modelId);
    if (next.length === models.length) return false;
    await this.settings.write(PIAI_NAMESPACE, {
      ...piAi,
      providers: {
        ...providers,
        [providerId]: { ...section, models: next },
      },
    });
    return true;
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
