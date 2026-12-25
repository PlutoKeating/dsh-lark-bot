const DEFAULT_CATALOG_URL = 'https://models.dev/api.json';
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5_000;
/** Messages wait for the catalog; one that is unreachable must not hold up each of them. */
const RETRY_AFTER_MS = 60_000;
const MAX_CATALOG_BYTES = 16 * 1024 * 1024;

/** Answers the one question neither a gateway nor dsh answers: can this model read images? */
export interface ModelCatalog {
  readsImages(model: string, baseURL?: string): Promise<boolean>;
}

interface CatalogProvider {
  origin: string | undefined;
  /** Whether each model reads images. */
  models: Map<string, boolean>;
}

export interface ModelsDevCatalogOptions {
  url?: string;
  ttlMs?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function originOf(url: unknown): string | undefined {
  return typeof url === 'string' && URL.canParse(url) ? new URL(url).origin : undefined;
}

function parseCatalog(value: unknown): CatalogProvider[] {
  if (!isRecord(value)) throw new Error('models.dev catalog root must be an object');
  const providers = Object.values(value).flatMap((raw) => isRecord(raw) && isRecord(raw.models) ? [{
    origin: originOf(raw.api),
    models: new Map(Object.entries(raw.models).flatMap(([id, model]) => {
      const input = isRecord(model) && isRecord(model.modalities) ? model.modalities.input : undefined;
      return Array.isArray(input) ? [[id, input.includes('image')] as const] : [];
    })),
  }] : []);
  if (providers.length === 0) throw new Error('models.dev catalog contains no providers');
  return providers;
}

export class ModelsDevCatalog implements ModelCatalog {
  private readonly url: string;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private snapshot: { loadedAt: number; providers: CatalogProvider[] } | undefined;
  private failedAt: number | undefined;
  private inflight: Promise<CatalogProvider[]> | undefined;

  constructor(options: ModelsDevCatalogOptions = {}) {
    this.url = options.url ?? DEFAULT_CATALOG_URL;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** What the provider behind the same address says, or else most of the others that offer the model. */
  async readsImages(model: string, baseURL?: string): Promise<boolean> {
    const offering = (await this.providers()).filter(({ models }) => models.has(model));
    const origin = originOf(baseURL);
    const same = offering.filter((provider) => origin !== undefined && provider.origin === origin);
    const asked = same.length > 0 ? same : offering;
    return asked.filter(({ models }) => models.get(model)).length * 2 > asked.length;
  }

  private async providers(): Promise<CatalogProvider[]> {
    const now = this.now();
    if (this.snapshot && now - this.snapshot.loadedAt < this.ttlMs) return this.snapshot.providers;
    if (this.failedAt === undefined || now - this.failedAt >= RETRY_AFTER_MS) {
      this.inflight ??= this.load().finally(() => { this.inflight = undefined; });
      try {
        this.snapshot = { loadedAt: now, providers: await this.inflight };
        this.failedAt = undefined;
      } catch {
        // Unreachable from some regions; an unknown model is simply treated as text-only until then.
        this.failedAt = this.now();
      }
    }
    return this.snapshot?.providers ?? [];
  }

  private async load(): Promise<CatalogProvider[]> {
    const response = await this.fetcher(this.url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
    if (Number(response.headers.get('content-length') ?? 0) > MAX_CATALOG_BYTES) {
      throw new Error('models.dev catalog exceeds size limit');
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_CATALOG_BYTES) throw new Error('models.dev catalog exceeds size limit');
    return parseCatalog(JSON.parse(text));
  }
}
