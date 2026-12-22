import { realpathSync, readFileSync } from 'node:fs';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { discoverDshBin, resolveDshHome } from '../../config/dsh-runtime.js';
import { DshSettingsStore, stringifyModelRows } from '../../config/dsh-settings-store.js';
import type { UserPlugin } from '../../config/dsh-user-plugins.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import type { OwnPackageInfo } from './own-package.js';

/**
 * Profiles the bridge generates inside the user's dsh home. Everything except
 * the bridge itself comes from the running dsh installation, so a managed
 * profile needs no package download and always matches the installed dsh.
 */
export interface ManagedProfile {
  root: string;
  profile: string;
  bundles: readonly string[];
  patch: string;
  own: OwnPackageInfo;
  /** Plugins of the user's own profiles; they load after `bundles`. */
  plugins?: readonly UserPlugin[];
  /** dsh version exemptions the user granted those plugins. */
  exemptions?: Record<string, unknown>;
}

export interface ManagedProfileResult {
  ok: boolean;
  created: boolean;
  error?: string;
}

export interface RuntimeLaunchSpec {
  command: string;
  args: string[];
  profile: string;
}

export function managedProfileRoot(home: string, profile: string, env?: NodeJS.ProcessEnv): string {
  return join(resolveDshHome(home, env), 'profiles', profile);
}

/** Package name → directory of everything the profile does not take from the dsh installation. */
function linkedPackages({ own, plugins = [] }: ManagedProfile): Array<[name: string, directory: string]> {
  return [[own.name, own.root], ...plugins.map(({ name, directory }) => [name, directory] as [string, string])];
}

function manifestFor(profile: ManagedProfile): string {
  return `${JSON.stringify({
    name: `dsh-profile-${profile.profile}`,
    private: true,
    dependencies: Object.fromEntries(
      linkedPackages(profile).map(([name, directory]) => [name, `link:${directory}`]),
    ),
    dsh: { profile: { bundles: [...profile.bundles, ...(profile.plugins ?? []).map(({ name }) => name)] } },
  }, null, 2)}\n`;
}

function exemptionsFor({ exemptions = {} }: ManagedProfile): string {
  return `${JSON.stringify(exemptions, null, 2)}\n`;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The link must reach THIS package root; an older copy would boot stale entry points. */
function ownPackageLinked({ root, own }: ManagedProfile): boolean {
  try {
    return realpathSync(join(root, 'node_modules', own.name)) === realpathSync(own.root);
  } catch {
    return false;
  }
}

export function isManagedProfileCurrent(profile: ManagedProfile): boolean {
  return readText(join(profile.root, 'package.json')) === manifestFor(profile) &&
    readText(join(profile.root, 'cordis.yml')) !== undefined &&
    readText(join(profile.root, 'cordis.patch.yml')) === profile.patch &&
    readText(join(profile.root, 'compatibility.json')) === exemptionsFor(profile) &&
    ownPackageLinked(profile);
}

/** Write the profile when it differs from what this bridge version expects. Idempotent. */
export async function ensureManagedProfile(profile: ManagedProfile): Promise<ManagedProfileResult> {
  if (isManagedProfileCurrent(profile)) return { ok: true, created: false };
  const { root } = profile;
  try {
    if (!ownPackageLinked(profile) || readText(join(root, 'package.json')) !== manifestFor(profile)) {
      // Packages pinned by an earlier bridge version would shadow the installed dsh.
      await rm(join(root, 'node_modules'), { recursive: true, force: true });
      await rm(join(root, 'pnpm-lock.yaml'), { force: true });
      for (const [name, directory] of linkedPackages(profile)) {
        const link = join(root, 'node_modules', name);
        await mkdir(dirname(link), { recursive: true });
        await symlink(directory, link, process.platform === 'win32' ? 'junction' : 'dir');
      }
      await writeFileAtomic(join(root, 'package.json'), manifestFor(profile));
    }
    await writeFileAtomic(join(root, 'cordis.yml'), '[]\n');
    await writeFileAtomic(join(root, 'compatibility.json'), exemptionsFor(profile), { mode: 0o600 });
    // Provider rows may carry private endpoints or headers.
    await writeFileAtomic(join(root, 'cordis.patch.yml'), profile.patch, { mode: 0o600 });
    return { ok: true, created: true };
  } catch (error) {
    return { ok: false, created: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Like `ensureManagedProfile`; describing a profile already reads the user's dsh configuration. */
export async function ensureDescribedProfile(describe: () => ManagedProfile): Promise<ManagedProfileResult> {
  try {
    return await ensureManagedProfile(describe());
  } catch (error) {
    return { ok: false, created: false, error: error instanceof Error ? error.message : String(error) };
  }
}

const BRIDGE_TOOLS: ReadonlyArray<{ id: string; subpath: string; config: readonly string[] }> = [
  { id: 'lark-notify', subpath: 'notify', config: ['endpoint: !!js process.env.DSH_LARK_NOTIFY_URL'] },
  { id: 'lark-file', subpath: 'file', config: ['endpoint: !!js process.env.DSH_LARK_FILE_URL'] },
  { id: 'lark-secret', subpath: 'secret', config: ['endpoint: !!js process.env.DSH_LARK_SECRET_URL'] },
  { id: 'lark-configure', subpath: 'configure', config: ['endpoint: !!js process.env.DSH_LARK_CONFIGURE_URL'] },
  { id: 'lark-ask', subpath: 'ask', config: ['endpoint: !!js process.env.DSH_LARK_ASK_URL'] },
  {
    id: 'lark-plan-approval',
    subpath: 'plan',
    config: [
      'endpoint: !!js process.env.DSH_LARK_PLAN_URL',
      'policyEndpoint: !!js process.env.DSH_LARK_APPROVAL_URL',
      'mode: !!js process.env.DSH_LARK_PLAN_GATE',
    ],
  },
  {
    id: 'lark-approval-answerer',
    subpath: 'approval',
    config: ['endpoint: !!js process.env.DSH_LARK_APPROVAL_URL'],
  },
];

/** The bridge skill, and the callback tools where a bridge is there to answer them. */
export function bridgeRows(own: OwnPackageInfo, options: { tools: boolean }): string[] {
  return [
    '- insert:',
    '    - id: lark-skill',
    `      name: '${own.name}/skill'`,
    '',
    ...(options.tools ? BRIDGE_TOOLS : []).flatMap((tool) => [
      '- insert:',
      `    - id: ${tool.id}`,
      `      name: '${own.name}/${tool.subpath}'`,
      '      config:',
      ...tool.config.map((line) => `        ${line}`),
      '        token: !!js process.env.DSH_LARK_NOTIFY_TOKEN',
      '',
    ]),
  ];
}

/**
 * Model settings the user saved in another dsh profile. `settings` stays off in
 * managed profiles: on its first start it would move a pre-0.3 `settings.yaml`
 * into the profile being started, away from the user's own ones.
 */
export function modelRows(dshHome: string): string {
  const inherited = new DshSettingsStore(dshHome).inherited();
  return [
    ...disabledRows(['settings']),
    ...(Object.keys(inherited).length > 0 ? [stringifyModelRows(inherited)] : []),
  ].join('\n');
}

export function disabledRows(ids: readonly string[]): string[] {
  return ids.flatMap((id) => [`- id: ${id}`, '  disabled: true', '']);
}

/** Resolve how to start dsh with one managed profile. */
export function resolveManagedLaunch(options: {
  home: string;
  env?: NodeJS.ProcessEnv;
  command?: string;
  args?: string[];
  bin?: string;
  profile: string;
}): RuntimeLaunchSpec {
  const { profile } = options;
  if (options.command || options.args) {
    return { command: options.command ?? 'node', args: options.args ?? ['--profile', profile], profile };
  }
  const bin = options.bin ?? discoverDshBin(options.home, options.env);
  return bin
    ? { command: process.execPath, args: [bin, '--profile', profile], profile }
    : { command: 'dsh', args: ['--profile', profile], profile };
}
