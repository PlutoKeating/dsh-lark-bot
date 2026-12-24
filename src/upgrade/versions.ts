/**
 * Version parsing / comparison and npm `latest` discovery for the
 * one-command upgrade path (`dsh-lark-bot upgrade`).
 *
 * Kept dependency-free (global `fetch`) so the upgrade command works from
 * any installed package shape: source checkout, bundled `dist/cli.js`, the
 * profile's `node_modules` link or an `npx` cache copy.
 */

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** Optional prerelease tag after `-`, e.g. `rc.1` (`1.2.3-rc.1`). */
  prerelease?: string;
}

export const OFFICIAL_REGISTRY = 'https://registry.npmjs.org';

/** `DSH_LARK_UPGRADE_REGISTRY` pins every lookup and download to one registry. */
export function registryOverride(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.DSH_LARK_UPGRADE_REGISTRY?.trim() || undefined;
}

export function defaultRegistryUrl(): string {
  return registryOverride() ?? OFFICIAL_REGISTRY;
}

/**
 * Parse a semver-ish version (`x.y.z` with an optional `-prerelease`).
 * A leading `v` is tolerated. Returns undefined for unparsable input.
 */
export function parseVersion(value: string): ParsedVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    ...(match[4] ? { prerelease: match[4] } : {}),
  };
}

/**
 * Compare two version strings. Returns -1 / 0 / 1. Unparsable versions fall
 * back to a lexical comparison so the function never throws.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    return a === b ? 0 : a < b ? -1 : 1;
  }
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  // Prerelease sorts before the release it belongs to: 1.0.0-rc.1 < 1.0.0.
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === undefined) return 1;
  if (pb.prerelease === undefined) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

/**
 * Resolve the npm `latest` dist-tag version for a package. Returns undefined
 * when the registry is unreachable or the package/version is unknown, so the
 * caller can fall back to the running package version (`--force`).
 *
 * Production hardening (issue #14): transient registry responses (e.g. an
 * occasional HTTP 406 from the content-negotiated install endpoint) or a slow
 * first request must never be misreported as "offline". The probe retries with
 * backoff and falls back from the npm install Accept header to plain JSON.
 */
export const NPM_LATEST_ACCEPT_HEADERS = [
  'application/vnd.npm.install-v1+json',
  'application/json',
] as const;

/** Per-request timeout for the npm `latest` probe. */
export const NPM_LATEST_TIMEOUT_MS = 15_000;

/** Attempts (each tries every Accept header) before giving up. */
export const NPM_LATEST_ATTEMPTS = 3;

/** Base backoff between attempts (ms). */
export const NPM_LATEST_RETRY_DELAY_MS = 300;

export async function fetchNpmLatestVersion(
  packageName: string,
  registryUrl: string = defaultRegistryUrl(),
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  const url = `${registryUrl}/${encodeURIComponent(packageName)}/latest`;
  for (let attempt = 1; attempt <= NPM_LATEST_ATTEMPTS; attempt += 1) {
    for (const accept of NPM_LATEST_ACCEPT_HEADERS) {
      try {
        const response = await fetcher(url, {
          headers: { accept },
          signal: AbortSignal.timeout(NPM_LATEST_TIMEOUT_MS),
        });
        // A definite 404 means the package does not exist on this registry —
        // no point retrying.
        if (response.status === 404) return undefined;
        if (!response.ok) continue;
        const body = (await response.json()) as { version?: unknown };
        if (typeof body.version === 'string') return body.version;
      } catch {
        // Transient network / timeout error — try the next Accept header,
        // then back off and retry the whole attempt.
      }
    }
    if (attempt < NPM_LATEST_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, NPM_LATEST_RETRY_DELAY_MS * attempt));
    }
  }
  return undefined;
}

/**
 * Single-attempt probe of the npm `latest` dist-tag, used by cheap best-effort
 * checks (`/version`, the notifier, `doctor`'s update reminder). Returns
 * undefined on any failure — callers treat it as "unknown", never fatal.
 *
 * The `timeoutMs` default matches the hardened probe's per-request timeout
 * (issue #110): a cold npm `/latest` response can hover just at the old 5s
 * cutoff, so a single attempt needs the same headroom the hardened path gives
 * each request. Kept single-attempt so a hard outage costs at most one timeout
 * instead of a multi-attempt worst case.
 */
export async function fetchNpmLatestVersionOnce(
  packageName: string,
  registryUrl: string = defaultRegistryUrl(),
  timeoutMs: number = NPM_LATEST_TIMEOUT_MS,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const response = await fetcher(
      `${registryUrl}/${encodeURIComponent(packageName)}/latest`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) return undefined;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === 'string' ? body.version : undefined;
  } catch {
    return undefined;
  }
}

/** Build a deterministic `name@version` spec for `dsh plugin add`. */
export function packageSpecFor(name: string, version: string): string {
  return `${name}@${version}`;
}
