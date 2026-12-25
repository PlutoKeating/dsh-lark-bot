import { mkdir, readFile, stat } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Document, parseDocument } from 'yaml';
import { withFileLock, writeFileAtomic } from '../platform/atomic-write.js';
import { log } from '../core/logger.js';
import { resolveDshHome } from './dsh-runtime.js';
import { DshSettingsStore, type ModelRow } from './dsh-settings-store.js';
import { ModelsDevCatalog, type ModelCatalog } from './model-catalog.js';
import type {
  LarkEndpoint,
  LarkModel,
  LarkModelsRequest,
  LarkModelsResult,
} from '../adapters/dsh/sdk-extension.js';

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
  name?: string | undefined;
  contextWindow?: number | undefined;
  maxTokens?: number | undefined;
  inputModalities?: Array<'text' | 'image'> | undefined;
}

export interface DshProviderSummary {
  id: string;
  displayName: string;
  /** Empty while the provider cannot be used. */
  models: LarkModel[];
  /** Whether it is set up through dsh-lark-bot, and can be changed there. */
  managed: boolean;
  credentialRef?: string;
  /** Why the list could not be refreshed, and when the one shown here was read. */
  stale?: { reason: string; since?: number };
}

/** A provider to set up: one dsh ships, or the address of any other. */
export interface DshProviderDraft {
  id?: string;
  baseURL?: string;
  api?: string;
  /** Models of an address that does not list its own. */
  models?: string[];
}

export interface DshProviderManagerOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  credentialsFile?: string;
  catalog?: ModelCatalog;
  /** Asks dsh what can be used; without it only the configuration is known. */
  listModels?: (request: LarkModelsRequest, fresh: boolean) => Promise<LarkModelsResult>;
  now?: () => number;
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

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const PUBLIC_MODEL_CATALOG = new ModelsDevCatalog();
/** Vendors release models every few days; a list this old is read again when someone looks at it. */
const LISTING_MAX_AGE_MS = 10 * 60_000;
/** Whoever opens a menu sees the last list when a new one takes longer than this. */
const LISTING_PATIENCE_MS = 3_000;
/** Starting dsh is slow; one that just failed is not started again for every step of a dialog. */
const RETRY_AFTER_MS = 60_000;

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

/** The name a provider's key is stored under. */
export function credentialNameFor(id: string): string {
  return `${id === DEEPSEEK_PROVIDER ? 'deepseek' : id}_API_KEY`.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_');
}

/** A provider id for an address: readable, and unique among `taken`. */
function idForAddress(baseURL: string, taken: readonly string[]): string {
  const host = new URL(baseURL).hostname.replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/^-|-$/g, '');
  const id = PROVIDER_ID_PATTERN.test(host) ? host : `gateway-${host}`;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = suffix === 1 ? id : `${id}-${String(suffix)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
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

function parseBaseUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`baseURL 不是合法 URL：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseURL 仅支持 http/https：${url}`);
  }
  if (parsed.username || parsed.password) throw new Error('地址里不能带账号或密码，请把密钥填在安全表单里');
  return parsed;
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
  const parsed = parseBaseUrl(url);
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
  const parsed = parseBaseUrl(url);
  const pathname = stripApiOperationSuffix(parsed.pathname);
  if (pathname === '' || pathname === '/') {
    // Keep the official bare-root form (https://api.deepseek.com) without a
    // trailing slash; the adapter appends its own API paths.
    return parsed.origin;
  }
  parsed.pathname = pathname;
  return parsed.toString();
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

/** Split `<provider>/<model>` when the first part names one of the providers. */
function qualified(selection: string, providers: readonly string[]): DshModelSelection | undefined {
  const separator = selection.indexOf('/');
  const provider = selection.slice(0, separator);
  return separator > 0 && providers.includes(provider)
    ? { provider, model: selection.slice(separator + 1) }
    : undefined;
}

export class DshProviderManager {
  private readonly home: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly settings: DshSettingsStore;
  private readonly credentialsFile: string;
  private readonly catalog: ModelCatalog;
  private readonly source: DshProviderManagerOptions['listModels'];
  private readonly now: () => number;
  private listing: { key: string; credentials: number | undefined; at: number; result: LarkModelsResult; stale: Map<string, NonNullable<DshProviderSummary['stale']>> } | undefined;
  private failure: { key: string; at: number } | undefined;
  /** Providers for which dsh refused a model it was not built with. */
  private readonly closed = new Set<string>();
  private reading: { key: string; done: Promise<void> } | undefined;

  constructor(options: DshProviderManagerOptions = {}) {
    this.home = options.home ?? homedir();
    this.env = options.env ?? process.env;
    const dshHome = resolveDshHome(this.home, this.env);
    this.settings = new DshSettingsStore(dshHome);
    this.credentialsFile = options.credentialsFile ?? join(dshHome, '.credentials.yaml');
    this.source = options.listModels;
    this.now = options.now ?? Date.now;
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

  private piAiProviders(): Record<string, Record<string, unknown>> {
    const providers = this.settings.effective()[PIAI_NAMESPACE]?.providers;
    return isMapLike(providers)
      ? Object.fromEntries(Object.entries(providers).map(([id, value]) => [id, isMapLike(value) ? value : {}]))
      : {};
  }

  private usesDeepseekAddress(): boolean {
    // The same order in which dsh looks for the address.
    const address = nonEmpty(this.deepseekSection().baseURL) ?? nonEmpty(this.env.DEEPSEEK_BASE_URL) ?? DEEPSEEK_BASE_URL;
    return URL.canParse(address) && new URL(address).origin === DEEPSEEK_BASE_URL;
  }

  private deepseekKeyRef(): string {
    return nonEmpty(this.deepseekSection().apiKeyEnv) ?? DEEPSEEK_DEFAULT_API_KEY_ENV;
  }

  /** Every credential name the configuration refers to. */
  referencedCredentials(): string[] {
    return [this.deepseekKeyRef(), ...Object.values(this.piAiProviders()).flatMap(({ apiKeyEnv }) => nonEmpty(apiKeyEnv) ?? [])];
  }

  /** Models written in the configuration by provider, whatever the provider offers. */
  async writtenModels(): Promise<Map<string, string[]>> {
    const sections = { [DEEPSEEK_PROVIDER]: this.deepseekSection(), ...this.piAiProviders() };
    return new Map(Object.entries(sections).flatMap(([id, { models }]) => {
      const ids = rawModels(models).flatMap((model) => nonEmpty(model.id) ?? []);
      return ids.length > 0 ? [[id, ids] as const] : [];
    }));
  }

  /** What is set up, with the models written in the configuration. */
  private async configured(): Promise<DshProviderSummary[]> {
    const models = (value: unknown) => rawModels(value).flatMap(({ id }) => nonEmpty(id) === undefined ? [] : [{ id: id as string }]);
    const deepseek = this.deepseekSection();
    const credentialRef = this.deepseekKeyRef();
    const usesDeepseek = Object.keys(deepseek).length > 0 || await this.hasCredential(credentialRef);
    return [
      ...(usesDeepseek
        ? [{ id: DEEPSEEK_PROVIDER, displayName: 'DeepSeek API', models: models(deepseekModels(deepseek)), managed: true, credentialRef }]
        : []),
      ...Object.entries(this.piAiProviders()).map(([id, section]) => {
        const ref = nonEmpty(section.apiKeyEnv);
        return {
          id, displayName: nonEmpty(section.displayName) ?? id, models: models(section.models), managed: true,
          ...(ref === undefined ? {} : { credentialRef: ref }),
        };
      }),
    ];
  }

  /**
   * The providers that are set up or signed in, with the models each offers
   * now. dsh is the only source of both; what it cannot refresh keeps the last list.
   */
  async listProviders(options: { refresh?: boolean } = {}): Promise<DshProviderSummary[]> {
    const configured = await this.configured();
    await this.readListing(options.refresh === true);
    const { listing } = this;
    if (!listing) return configured;
    const listed = listing.result.providers.map(({ id, name, models }): DshProviderSummary => {
      const own = configured.find((provider) => provider.id === id);
      const stale = listing.stale.get(id);
      const usable = this.closed.has(id) ? models.filter(({ unserved }) => !unserved) : models;
      return { managed: false, ...own, id, displayName: own?.displayName ?? name, models: usable, ...(stale ? { stale } : {}) };
    });
    // A route nobody set up, such as DeepSeek's API next to its account sign-in, is not a problem to report.
    return [
      ...listed.filter(({ managed, models, stale }) => managed || models.length > 0 || stale !== undefined),
      ...configured.filter(({ id }) => !listed.some((provider) => provider.id === id)).map((provider) => ({ ...provider, models: [] })),
    ];
  }

  /** Providers that can be set up with nothing but a key. */
  async availableProviders(): Promise<Array<{ id: string; name: string }>> {
    await this.readListing(false);
    // dsh ships DeepSeek's API a second time under another name, with the same key.
    const taken = ['deepseek', ...(await this.configured()).map(({ id }) => id)];
    return [{ id: DEEPSEEK_PROVIDER, name: 'DeepSeek' }, ...this.listing?.result.available ?? []]
      .filter(({ id }) => !taken.includes(id));
  }

  private async readListing(refresh: boolean): Promise<void> {
    if (!this.source) return;
    const credentials = await stat(this.credentialsFile).catch(() => undefined);
    const key = `${this.settings.revision()}${String(credentials?.mtimeMs)}`;
    const known = this.listing?.key === key ? this.listing : undefined;
    const maxAge = known && known.stale.size > 0 ? RETRY_AFTER_MS : LISTING_MAX_AGE_MS;
    if (!refresh && known && this.now() - known.at < maxAge) return;
    if (!refresh && this.failure?.key === key && this.now() - this.failure.at < RETRY_AFTER_MS) return;
    if (this.reading?.key !== key) {
      const reading = { key, done: this.askDsh(key, credentials?.mtimeMs).finally(() => { if (this.reading === reading) this.reading = undefined; }) };
      this.reading = reading;
    }
    const { done } = this.reading!;
    await (refresh || !known ? done : Promise.race([done, setTimeout(LISTING_PATIENCE_MS, undefined, { ref: false })]));
  }

  private async askDsh(key: string, credentials: number | undefined): Promise<void> {
    const previous = this.listing;
    const before = (id: string) => previous?.result.providers.find((provider) => provider.id === id);
    const since = (id: string) => previous?.stale.has(id) ? previous.stale.get(id)!.since : before(id) && previous?.at;
    const deepseek: Record<string, unknown> = {
      // Only DeepSeek itself is asked about the key: another address may want it in another form.
      ...(this.usesDeepseekAddress() ? { baseURL: DEEPSEEK_BASE_URL } : {}),
      api: 'openai-completions', apiKeyEnv: this.deepseekKeyRef(),
    };
    const endpoints = Object.fromEntries(Object.entries({ [DEEPSEEK_PROVIDER]: deepseek, ...this.piAiProviders() }).map(([id, { baseURL, api, apiKeyEnv }]): [string, LarkEndpoint] => [
      id, Object.fromEntries(Object.entries({ baseURL, api, apiKeyEnv }).filter(([, value]) => nonEmpty(value) !== undefined)),
    ]));
    const stale: NonNullable<typeof this.listing>['stale'] = new Map();
    const unavailable = (id: string, reason: string) => {
      const at = since(id);
      stale.set(id, { reason, ...(at === undefined ? {} : { since: at }) });
    };
    try {
      // A process that runs already may not have noticed a new key yet.
      const result = await this.source!({ endpoints }, previous?.credentials !== credentials);
      for (const provider of result.providers) {
        if (provider.error === undefined) continue;
        log.info('models', 'listing-failed', { provider: provider.id, error: provider.error });
        // A provider dsh ships still has the list dsh was built with.
        if (provider.id in endpoints && endpoints[provider.id]?.baseURL === undefined) continue;
        // What dsh serves is its answer of now; only what the provider adds to it comes from the last list.
        const added = (before(provider.id)?.models ?? []).filter(({ id }) => !provider.models.some((model) => model.id === id));
        provider.models = [...provider.models, ...added.map(({ id }) => ({ id, unserved: true as const }))];
        unavailable(provider.id, provider.error);
      }
      this.listing = { key, credentials, at: this.now(), result, stale };
    } catch (error) {
      const reason = errorMessage(error);
      log.warn('models', 'dsh-unavailable', { error: reason });
      if (!previous) {
        this.failure = { key, at: this.now() };
        return;
      }
      for (const { id } of previous.result.providers) unavailable(id, reason);
      this.listing = { ...previous, key, at: this.now(), stale };
    }
  }

  /** Read the full `agent-default-model` selection (provider + model). */
  async defaultModelSelection(): Promise<DshModelSelection | undefined> {
    const chosen = defaultModelSelectionFromSettings(await this.readSettings());
    if (chosen) return chosen;
    // dsh falls back to the API; someone who only signed in with an account has no key for it.
    const signedIn = !await this.hasCredential(this.deepseekKeyRef()) && await this.signedIn();
    return signedIn ? { ...DSH_DEFAULT_MODEL, provider: DEEPSEEK_ACCOUNT_PROVIDER } : DSH_DEFAULT_MODEL;
  }

  private async signedIn(): Promise<boolean> {
    const root = parseYamlMap(await readOptional(this.credentialsFile), this.credentialsFile);
    return isMapLike(root.records) && DEEPSEEK_ACCOUNT_RECORD in root.records;
  }

  /** Find a model someone asks for among those that can be used now. */
  async resolveModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    const providers = await this.listProviders();
    const offers = ({ provider, model }: DshModelSelection) =>
      providers.some(({ id, models }) => id === provider && models.some((offered) => offered.id === model));
    const exact = qualified(selection, providers.map(({ id }) => id));
    if (exact) return offers(exact) ? exact : undefined;
    const chosen = defaultModelSelectionFromSettings(await this.readSettings());
    if (chosen?.model === selection && offers(chosen)) return chosen;
    const order = await this.precedence();
    const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
    const provider = [...providers].sort((a, b) => rank(a.id) - rank(b.id))
      .find(({ models }) => models.some(({ id }) => id === selection));
    return provider && { provider: provider.id, model: selection };
  }

  /** Who serves a model named without its provider: DeepSeek's API only comes first when it was set up on purpose. */
  private async precedence(): Promise<string[]> {
    return [
      ...(Object.keys(this.deepseekSection()).length > 0 ? [DEEPSEEK_PROVIDER] : []),
      ...(await this.signedIn() ? [DEEPSEEK_ACCOUNT_PROVIDER] : []),
      ...Object.keys(this.piAiProviders()),
    ];
  }

  /**
   * Like {@link resolveModelRoute}, and makes sure that dsh serves the model.
   * That can change dsh's configuration, which only admins may do.
   */
  async useModel(selection: string, admin: boolean): Promise<DshModelSelection | undefined> {
    const route = await this.resolveModelRoute(selection);
    if (!route) return undefined;
    const { provider, model } = route;
    const find = () => this.listing?.result.providers.find(({ id }) => id === provider)?.models ?? [];
    const models = find();
    if (!models.find(({ id }) => id === model)?.unserved) return route;
    if (!admin) throw new Error(`${model} 是新模型，请管理员先选用一次`);
    let before: unknown;
    let written = false;
    await this.updateProviders((providers) => {
      const section = providers[provider];
      if (!isMapLike(section)) return undefined;
      before = section.models;
      const own = rawModels(before);
      // The first entry replaces the list dsh ships for the provider, so that list comes along.
      const current = own.length > 0 ? own : models.filter(({ unserved }) => !unserved).map(({ id }) => ({ id }));
      if (current.some(({ id }) => id === model)) return undefined;
      written = true;
      return { ...providers, [provider]: { ...section, models: [...current, { id: model }] } };
    });
    await this.listProviders({ refresh: true });
    if (find().some(({ id, unserved }) => id === model && !unserved)) return route;
    const answered = !this.listing?.stale.has(provider);
    if (written) {
      if (answered) this.closed.add(provider);
      await this.updateProviders((providers) => {
        const section = providers[provider];
        if (!isMapLike(section)) return undefined;
        const { models: current, ...rest } = section;
        const others = rawModels(current).filter(({ id }) => id !== model);
        return { ...providers, [provider]: before === undefined ? rest : { ...rest, models: others } };
      });
    }
    throw new Error(answered ? `dsh 还不能使用 ${model}，请选其他模型` : `暂时没能核实 ${model}，请稍后再试`);
  }

  /**
   * The route of a chosen model for a run. The choice was checked when it was
   * made, so a provider that cannot list its models right now does not stop it.
   */
  async resolveRuntimeModelRoute(selection: string): Promise<DshModelSelection | undefined> {
    const route = await this.routeOf(selection);
    if (route) await this.declareImageInput(route);
    return route;
  }

  async routeOf(selection: string): Promise<DshModelSelection | undefined> {
    const piAi = this.piAiProviders();
    const exact = qualified(selection, [DEEPSEEK_PROVIDER, DEEPSEEK_ACCOUNT_PROVIDER, ...Object.keys(piAi)]);
    if (exact) return exact;
    const chosen = defaultModelSelectionFromSettings(await this.readSettings());
    if (chosen?.model === selection) return chosen;
    const written: Record<string, unknown> = {
      [DEEPSEEK_PROVIDER]: deepseekModels(this.deepseekSection()),
      [DEEPSEEK_ACCOUNT_PROVIDER]: DEEPSEEK_CATALOG,
      ...Object.fromEntries(Object.entries(piAi).map(([id, { models }]) => [id, models])),
    };
    const owner = (await this.precedence()).find((id) => rawModels(written[id]).some((model) => model.id === selection));
    if (owner) return { provider: owner, model: selection };
    // A name nobody lists belongs to the default provider.
    const fallback = await this.defaultModelSelection();
    return await this.resolveModelRoute(selection)
      ?? (selection.includes('/') || !fallback ? undefined : { provider: fallback.provider, model: selection });
  }

  /** How a provider is called, from what is known without asking dsh. */
  providerName(id: string): string {
    return nonEmpty(this.piAiProviders()[id]?.displayName)
      ?? this.listing?.result.providers.find((provider) => provider.id === id)?.name ?? id;
  }

  /** Set up a provider whose key is stored already, and read its models with it. */
  async connectProvider(draft: DshProviderDraft, credentialRef: string): Promise<DshProviderSummary & { problem?: string }> {
    let { id } = draft;
    if (draft.baseURL !== undefined) {
      const baseURL = normalizeBaseUrl(draft.baseURL);
      const api = draft.api ?? 'openai-completions';
      let models = draft.models;
      if (!models) {
        const { providers } = await this.source!({ endpoints: {}, probe: { baseURL, api, apiKeyEnv: credentialRef } }, true);
        // dsh wants one model written down; the others are read from the address whenever someone looks.
        models = providers[0]!.models.slice(0, 1).map((model) => model.id);
        if (models.length === 0) throw new Error('模型列表是空的');
      }
      id ??= this.newProviderId(baseURL);
      await this.upsertPiAiProvider({
        id, displayName: new URL(baseURL).hostname, api, baseURL, apiKeyEnv: credentialRef, models: models.map((model) => ({ id: model })),
      });
    } else if (id === DEEPSEEK_PROVIDER) {
      if (this.deepseekKeyRef() !== credentialRef) await this.upsertDeepseekProvider({ apiKeyEnv: credentialRef });
    } else {
      await this.updateProviders((providers) => ({
        ...providers, [id!]: { ...(isMapLike(providers[id!]) ? providers[id!] as object : {}), apiKeyEnv: credentialRef },
      }));
    }
    const provider = (await this.listProviders({ refresh: true })).find((candidate) => candidate.id === id);
    if (!provider) throw new Error(`dsh 没有加载服务商 ${id!}`);
    const problem = provider.stale?.reason ?? this.listing?.result.providers.find((candidate) => candidate.id === id)?.error;
    return { ...provider, ...(problem === undefined ? {} : { problem }) };
  }

  newProviderId(baseURL: string): string {
    return idForAddress(normalizeBaseUrl(baseURL), Object.keys(this.piAiProviders()));
  }

  async setDefaultModel(model: string): Promise<DshModelSelection> {
    const route = await this.useModel(model, true);
    if (!route) throw new Error(`没有找到模型 ${model}`);
    // dsh's official `agent-default-model` schema requires both provider and model.
    await this.settings.write(AGENT_DEFAULT_MODEL_NAMESPACE, { ...route });
    return route;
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

  /** dsh drops images for a model unless its entry declares them; write down once that it reads them. */
  private async declareImageInput({ provider, model }: DshModelSelection): Promise<void> {
    const deepseek = provider === DEEPSEEK_PROVIDER;
    const field: ModalityField = deepseek ? 'inputModalities' : 'input';
    const undeclared = (section: Record<string, unknown>) => {
      const entry = rawModels(section.models).find(({ id }) => id === model);
      return entry !== undefined && entry[field] === undefined;
    };
    const section = deepseek ? this.deepseekSection() : this.piAiProviders()[provider];
    if (!section || !undeclared(section)) return;
    if (!await this.catalog.readsImages(model, nonEmpty(section.baseURL))) return;
    const image: DshModelEntry = { id: model, inputModalities: ['text', 'image'] };
    const declared = (current: Record<string, unknown>) =>
      ({ ...current, models: withModel(rawModels(current.models), image, field, provider) });
    if (deepseek) {
      await this.settings.update(DEEPSEEK_NAMESPACE, (current) => undeclared(current) ? declared(current) : undefined);
    } else {
      await this.updateProviders((providers) => {
        const current = providers[provider];
        return isMapLike(current) && undeclared(current) ? { ...providers, [provider]: declared(current) } : undefined;
      });
    }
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
