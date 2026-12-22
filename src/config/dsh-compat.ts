/**
 * Single source of truth for the DeepSeek Harness compatibility matrix.
 *
 * The bridge pins exact pre-release versions so a release is reproducible.
 * When upstream publishes a stable version, bump every field here, update
 * `package.json` (exact version), run `pnpm ci:local` plus the compatibility
 * probe, then refresh `verifiedAt`. See `docs/COMPATIBILITY.md`.
 */
export interface DshCompatibility {
  /** DeepSeek Harness CLI (`dsh`) version verified against this bot release. */
  harness: string;
  /** `@deepseek-ai/dsh-sdk-client` version the bridge is pinned to. */
  sdkClient: string;
  /** Node.js engine requirement. */
  node: string;
  /** ISO date of the last end-to-end verification. */
  verifiedAt: string;
}

export const DSH_COMPATIBILITY: DshCompatibility = {
  harness: '0.3.0-rc.4',
  sdkClient: '0.3.0-rc.4',
  node: '^24.22.3 || >=26.13.1',
  verifiedAt: '2026-12-22',
};
