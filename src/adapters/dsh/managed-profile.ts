import { realpathSync, readFileSync } from 'node:fs';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { discoverDshBin, resolveDshHome } from '../../config/dsh-runtime.js';
import { DshSettingsStore, stringifyModelRows } from '../../config/dsh-settings-store.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import { ownExportsSubpath, type OwnPackageInfo } from './own-package.js';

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

function manifestFor({ profile, bundles, own }: ManagedProfile): string {
  return `${JSON.stringify({
    name: `dsh-profile-${profile}`,
    private: true,
    dependencies: { [own.name]: `link:${own.root}` },
    dsh: { profile: { bundles } },
  }, null, 2)}\n`;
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
    ownPackageLinked(profile);
}

/** Write the profile when it differs from what this bridge version expects. Idempotent. */
export async function ensureManagedProfile(profile: ManagedProfile): Promise<ManagedProfileResult> {
  if (isManagedProfileCurrent(profile)) return { ok: true, created: false };
  const { root, own } = profile;
  try {
    if (!ownPackageLinked(profile) || readText(join(root, 'package.json')) !== manifestFor(profile)) {
      // Packages pinned by an earlier bridge version would shadow the installed dsh.
      await rm(join(root, 'node_modules'), { recursive: true, force: true });
      await rm(join(root, 'pnpm-lock.yaml'), { force: true });
      const link = join(root, 'node_modules', own.name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(own.root, link, process.platform === 'win32' ? 'junction' : 'dir');
      await writeFileAtomic(join(root, 'package.json'), manifestFor(profile));
    }
    await writeFileAtomic(join(root, 'cordis.yml'), '[]\n');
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

/**
 * Rows for the bridge skill and callback tools. A row appears only when the
 * linked package exports its entry point, so a rolled-back package still boots.
 */
export function bridgeRows(
  own: OwnPackageInfo,
  options: { tools: boolean; exclude?: readonly string[] },
): string[] {
  const lines: string[] = [];
  if (ownExportsSubpath(own, 'skill')) {
    lines.push('- insert:', '    - id: lark-skill', `      name: '${own.name}/skill'`, '');
  }
  if (!options.tools) return lines;
  for (const tool of BRIDGE_TOOLS) {
    if (options.exclude?.includes(tool.id) || !ownExportsSubpath(own, tool.subpath)) continue;
    lines.push(
      '- insert:',
      `    - id: ${tool.id}`,
      `      name: '${own.name}/${tool.subpath}'`,
      '      config:',
      ...tool.config.map((line) => `        ${line}`),
      '        token: !!js process.env.DSH_LARK_NOTIFY_TOKEN',
      '',
    );
  }
  return lines;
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
