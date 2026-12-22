import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACP_BUNDLES,
  DEFAULT_ACP_PROFILE,
  acpPatchYaml,
  acpProfileRoot,
  ensureAcpProfile,
  isAcpManagedProfileCurrent,
  resolveAcpLaunch,
} from '../../../src/adapters/dsh/acp-runtime.js';
import { ownPackageInfo } from '../../../src/adapters/dsh/own-package.js';
import { parsePatch } from './patch-yaml.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempHome(): Promise<{ home: string; root: string }> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-home-'));
  tempDirs.push(home);
  return { home, root: acpProfileRoot(home, DEFAULT_ACP_PROFILE) };
}

const route = { provider: 'deepseek-official', model: 'deepseek-v4-flash' };

describe('resolveAcpLaunch', () => {
  it('writes the runtime overlay with the notify and ask tools', () => {
    const { rows, inserted } = parsePatch(acpPatchYaml(route.provider, route.model));
    expect(rows.get('acp')?.config).toEqual(route);
    expect(Object.fromEntries([...inserted].map(([id, row]) => [id, row.name]))).toEqual({
      'lark-skill': 'dsh-lark-bot/skill',
      'lark-notify': 'dsh-lark-bot/notify',
      'lark-file': 'dsh-lark-bot/file',
      'lark-secret': 'dsh-lark-bot/secret',
      'lark-ask': 'dsh-lark-bot/ask',
      // No approval answerer: approvals arrive through ACP itself.
      'lark-plan-approval': 'dsh-lark-bot/plan',
    });
    expect(inserted.get('lark-plan-approval')?.config?.policyEndpoint)
      .toBe('process.env.DSH_LARK_APPROVAL_URL');
    // Questions go through lark_ask_user because ACP cannot carry them.
    expect(rows.get('user-questions')?.disabled).toBe(true);
    expect(rows.get('tool-plugin-manager')?.disabled).toBe(true);

    const persona = rows.get('system-prompt')?.config?.personaPrefix;
    expect(persona).toContain('use lark_request_plan_approval');
    expect(persona).toContain('The bridge policy treats one uncomposed shell call as read-only');
    expect(persona).toContain('do not try an equivalent command, tool, or path');
    expect(persona).toContain('use lark_ask_user and wait for the answer');
    expect(persona).toContain('[policy-denial layer=...]');
  });

  it('resolves the discovered bin with the ACP profile', () => {
    const launch = resolveAcpLaunch({ home: '/home/x', bin: '/home/x/bin.js' });
    expect(launch.args).toEqual(['/home/x/bin.js', '--profile', DEFAULT_ACP_PROFILE]);
  });

  it('honours explicit overrides', () => {
    const launch = resolveAcpLaunch({ home: '/home/x', command: 'dsh', args: ['--profile', 'acp-custom'] });
    expect(launch.args).toEqual(['--profile', 'acp-custom']);
  });
});

describe('ensureAcpProfile', () => {
  it('creates the profile on the official ACP composition with the route patch', async () => {
    const { home, root } = await tempHome();
    expect(await ensureAcpProfile({ home, ...route })).toEqual({ ok: true, created: true });
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dsh.profile.bundles)
      .toEqual([...ACP_BUNDLES]);
    const { rows } = parsePatch(await readFile(join(root, 'cordis.patch.yml'), 'utf8'));
    expect(rows.get('acp')?.config).toEqual(route);
    expect(rows.get('settings')?.disabled).toBe(true);
    expect(isAcpManagedProfileCurrent(root, route.provider, route.model)).toBe(true);
    expect(isAcpManagedProfileCurrent(root, 'other-provider', route.model)).toBe(false);
    expect(await ensureAcpProfile({ home, ...route })).toEqual({ ok: true, created: false });
  });

  it('rewrites the profile when the route changes', async () => {
    const { home, root } = await tempHome();
    await ensureAcpProfile({ home, ...route });
    expect(await ensureAcpProfile({ home, provider: 'gateway', model: 'model-a' }))
      .toEqual({ ok: true, created: true });
    expect(isAcpManagedProfileCurrent(root, 'gateway', 'model-a')).toBe(true);
  });

  it('self-heals a partially created profile (missing patch)', async () => {
    const { home, root } = await tempHome();
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'package.json'), '{}', 'utf8');
    await writeFile(join(root, 'cordis.yml'), '[]\n', 'utf8');
    expect((await ensureAcpProfile({ home, ...route })).ok).toBe(true);
    expect(isAcpManagedProfileCurrent(root, route.provider, route.model)).toBe(true);
  });

  it('repairs a stale own-package copy after an upgrade', async () => {
    const { home, root } = await tempHome();
    await ensureAcpProfile({ home, ...route });
    const own = ownPackageInfo();
    // An old copy that declares our name but is not the running package root —
    // exactly the upgrade scenario that broke v0.9.0 installs.
    const link = join(root, 'node_modules', own.name);
    await rm(link);
    await mkdir(link);
    await writeFile(join(link, 'package.json'), JSON.stringify({ name: own.name, version: '0.9.0' }));
    expect(isAcpManagedProfileCurrent(root, route.provider, route.model)).toBe(false);

    expect(await ensureAcpProfile({ home, ...route })).toEqual({ ok: true, created: true });
    expect(isAcpManagedProfileCurrent(root, route.provider, route.model)).toBe(true);
  });

  it('requires a provider/model route', async () => {
    const { home, root } = await tempHome();
    for (const incomplete of [{}, { provider: 'p' }, { provider: ' ', model: 'm' }]) {
      const result = await ensureAcpProfile({ home, ...incomplete });
      expect(result).toMatchObject({ ok: false, created: false });
      expect(result.error).toContain('DSH_LARK_PROVIDER');
    }
    await expect(readFile(join(root, 'package.json'))).rejects.toThrow(/ENOENT/);
  });
});

describe('acpPatchYaml rollback compatibility', () => {
  it('omits rows for subpaths a rolled-back package does not export', async () => {
    const oldPkg = await mkdtemp(join(tmpdir(), 'old-acp-pkg-'));
    tempDirs.push(oldPkg);
    const own = { name: 'dsh-lark-bot', root: oldPkg, version: '0.15.9' };
    await writeFile(join(oldPkg, 'package.json'), JSON.stringify({
      name: own.name,
      version: own.version,
      exports: {
        '.': './dist/index.js',
        './plugin': './dist/plugin.js',
        './notify': './dist/notify.js',
      },
    }));

    const patch = acpPatchYaml('deepseek-official', 'deepseek-v4-flash', own);
    expect(patch).toContain('id: acp');
    expect(patch).toContain('id: lark-notify');
    expect(patch).toContain("name: 'dsh-lark-bot/notify'");
    expect(patch).not.toContain('id: lark-file');
    expect(patch).not.toContain("name: 'dsh-lark-bot/file'");
    expect(patch).not.toContain("name: 'dsh-lark-bot/secret'");
    expect(patch).not.toContain("name: 'dsh-lark-bot/ask'");
    expect(patch).not.toContain("name: 'dsh-lark-bot/plan'");
  });
});
