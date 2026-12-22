import { readFile } from 'node:fs/promises';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';

/**
 * - `ask`: high-risk tools wait for a card.
 * - `allow`: tool approvals pass; plan approval and the dsh sandbox still apply.
 * - `deny`: every tool is refused.
 * - `bypass`: no plan approval, no tool approval, no sandbox.
 */
export const PERMISSION_POLICIES = ['ask', 'allow', 'deny', 'bypass'] as const;
export type PermissionPolicy = (typeof PERMISSION_POLICIES)[number];

export function isPermissionPolicy(value: unknown): value is PermissionPolicy {
  return (PERMISSION_POLICIES as readonly unknown[]).includes(value);
}

interface PermissionPolicyData {
  schemaVersion: 1;
  /** Applies to every scope without its own choice. */
  global?: PermissionPolicy;
  scopes: Record<string, PermissionPolicy>;
}

/** Persistent permission policy: one global default plus per-conversation choices. */
export class PermissionPolicyStore {
  private data: PermissionPolicyData = { schemaVersion: 1, scopes: {} };
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly path: string,
    /** Deployment default from the environment or dsh settings. */
    private readonly fallback: PermissionPolicy = 'ask',
  ) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as Partial<PermissionPolicyData>;
      this.data = {
        schemaVersion: 1,
        ...(isPermissionPolicy(parsed.global) ? { global: parsed.global } : {}),
        scopes: Object.fromEntries(
          Object.entries(parsed.scopes ?? {}).filter(([, policy]) => isPermissionPolicy(policy)),
        ),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.data = { schemaVersion: 1, scopes: {} };
    }
  }

  get(scope: string): PermissionPolicy {
    return this.data.scopes[scope] ?? this.global();
  }

  global(): PermissionPolicy {
    return this.data.global ?? this.fallback;
  }

  /** Whether the scope follows the global default. */
  inherits(scope: string): boolean {
    return this.data.scopes[scope] === undefined;
  }

  /** Set one scope; undefined makes it follow the global default again. */
  set(scope: string, policy: PermissionPolicy | undefined): Promise<void> {
    return this.update((data) => {
      if (policy === undefined) delete data.scopes[scope];
      else data.scopes[scope] = policy;
    });
  }

  setGlobal(policy: PermissionPolicy): Promise<void> {
    return this.update((data) => { data.global = policy; });
  }

  private async update(change: (data: PermissionPolicyData) => void): Promise<void> {
    const persist = this.saving.then(async () => {
      const next: PermissionPolicyData = { ...this.data, scopes: { ...this.data.scopes } };
      change(next);
      await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      this.data = next;
    });
    this.saving = persist.catch((error: unknown) => {
      log.fail('permission-policy-store', error, { step: 'persist' });
    });
    await persist;
  }

  async flush(): Promise<void> {
    await this.saving;
  }
}
