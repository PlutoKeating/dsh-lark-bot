import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { repairRuntimeProfiles } from '../../src/upgrade/runtime.js';
import { ownPackageInfo } from '../../src/adapters/dsh/own-package.js';
import {
  DEFAULT_SDK_PROFILE,
  ensureSdkProfile,
  isSdkManagedProfileCurrent,
  SDK_BUNDLES,
  sdkProfileRoot,
} from '../../src/adapters/dsh/sdk-runtime.js';
import {
  acpProfileRoot,
  DEFAULT_ACP_PROFILE,
  isAcpManagedProfileCurrent,
} from '../../src/adapters/dsh/acp-runtime.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-runtime-'));
  tempDirs.push(home);
  return home;
}

function sdkRoot(home: string): string {
  return sdkProfileRoot(home, DEFAULT_SDK_PROFILE, { DSH_HOME: home });
}

function acpRoot(home: string): string {
  return acpProfileRoot(home, DEFAULT_ACP_PROFILE, { DSH_HOME: home });
}

async function writePackage(root: string, manifest: object): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
}

/** A profile as bridge releases for dsh 0.1 left it: a copied bridge and pinned dsh packages. */
async function buildPreviousProfile(root: string, patch = '[]\n'): Promise<void> {
  await writePackage(root, { dependencies: { '@deepseek-ai/dsh-sdk-jsonrpc-server': '0.1.0-rc.8' } });
  await writePackage(join(root, 'node_modules', ownPackageInfo().name), {
    name: ownPackageInfo().name,
    version: '0.9.0',
  });
  await writePackage(join(root, 'node_modules', '@deepseek-ai', 'dsh-sdk-jsonrpc-server'), {
    name: '@deepseek-ai/dsh-sdk-jsonrpc-server',
    version: '0.1.0-rc.8',
  });
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await writeFile(join(root, 'cordis.yml'), '[]\n');
  await writeFile(join(root, 'cordis.patch.yml'), patch);
}

describe('repairRuntimeProfiles', () => {
  it('skips profiles that were never provisioned', async () => {
    const home = await makeHome();
    const states = await repairRuntimeProfiles({ dshHome: home });
    expect(states).toEqual([
      { profile: DEFAULT_SDK_PROFILE, existed: false, repaired: false, ok: true },
      { profile: DEFAULT_ACP_PROFILE, existed: false, repaired: false, ok: true },
    ]);
    expect(existsSync(join(home, 'profiles'))).toBe(false);
  });

  it('replaces a profile pinned to the previous dsh with one that uses the installed dsh', async () => {
    const home = await makeHome();
    const root = sdkRoot(home);
    const own = ownPackageInfo();
    await buildPreviousProfile(root);
    expect(isSdkManagedProfileCurrent(root)).toBe(false);

    const states = await repairRuntimeProfiles({ dshHome: home });

    expect(states).toEqual([
      { profile: DEFAULT_SDK_PROFILE, existed: true, repaired: true, ok: true },
      { profile: DEFAULT_ACP_PROFILE, existed: false, repaired: false, ok: true },
    ]);
    expect(isSdkManagedProfileCurrent(root)).toBe(true);
    expect(realpathSync(join(root, 'node_modules', own.name))).toBe(realpathSync(own.root));
    // Pinned dsh packages would shadow the ones of the installed dsh.
    expect(existsSync(join(root, 'node_modules', '@deepseek-ai'))).toBe(false);
    expect(existsSync(join(root, 'pnpm-lock.yaml'))).toBe(false);
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))).toMatchObject({
      dependencies: { [own.name]: `link:${own.root}` },
      dsh: { profile: { bundles: [...SDK_BUNDLES] } },
    });
  });

  it('only relinks a current profile whose link points at an older package', async () => {
    const home = await makeHome();
    const root = sdkRoot(home);
    const own = ownPackageInfo();
    await ensureSdkProfile({ home, env: { DSH_HOME: home } });
    const older = join(home, 'older-bridge');
    await writePackage(older, { name: own.name, version: '0.9.0' });
    const link = join(root, 'node_modules', own.name);
    await rm(link);
    await symlink(older, link, 'dir');
    const ensureSdkFn = vi.fn();

    const states = await repairRuntimeProfiles({ dshHome: home, ensureSdkFn });

    expect(states[0]).toEqual({ profile: DEFAULT_SDK_PROFILE, existed: true, repaired: true, ok: true });
    expect(ensureSdkFn).not.toHaveBeenCalled();
    expect(realpathSync(link)).toBe(realpathSync(own.root));
    // Replacing the link must not touch the package it pointed at.
    expect(existsSync(join(older, 'package.json'))).toBe(true);
  });

  it('relinks runtime profiles to the newly installed package instead of the npx worker', async () => {
    const home = await makeHome();
    await buildPreviousProfile(sdkRoot(home));
    const installedRoot = join(home, 'profiles', 'dsh-lark', 'node_modules', 'dsh-lark-bot');
    const installed = { name: 'dsh-lark-bot', root: installedRoot, version: '0.19.5' };
    await writePackage(installedRoot, {
      name: installed.name,
      version: installed.version,
      exports: { './sdk-server': './dist/sdk-server.js', './notify': './dist/notify.js' },
    });

    const states = await repairRuntimeProfiles({ dshHome: home, ownPackage: installed });

    expect(states[0]).toMatchObject({ existed: true, repaired: true, ok: true });
    expect(realpathSync(join(sdkRoot(home), 'node_modules', installed.name))).toBe(
      realpathSync(installedRoot),
    );
    // Rows follow what that package really exports.
    const patch = await readFile(join(sdkRoot(home), 'cordis.patch.yml'), 'utf8');
    expect(patch).toContain("name: 'dsh-lark-bot/notify'");
    expect(patch).not.toContain("name: 'dsh-lark-bot/ask'");
  });

  it('leaves an already-ready profile untouched', async () => {
    const home = await makeHome();
    await ensureSdkProfile({ home, env: { DSH_HOME: home } });
    const file = join(sdkRoot(home), 'cordis.patch.yml');
    const before = await stat(file);

    const states = await repairRuntimeProfiles({ dshHome: home });

    expect(states[0]).toEqual({ profile: DEFAULT_SDK_PROFILE, existed: true, repaired: false, ok: true });
    const after = await stat(file);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  it('refreshes a stale ACP profile while preserving its provider and model', async () => {
    const home = await makeHome();
    const root = acpRoot(home);
    await buildPreviousProfile(
      root,
      '- id: acp\n  config:\n    provider: custom-gateway\n    model: custom-model\n',
    );

    const states = await repairRuntimeProfiles({
      dshHome: home, provider: 'deepseek-official', model: 'deepseek-flash',
    });

    expect(states[1]).toEqual({ profile: DEFAULT_ACP_PROFILE, existed: true, repaired: true, ok: true });
    expect(isAcpManagedProfileCurrent(root, 'custom-gateway', 'custom-model')).toBe(true);
    const rows = parse(await readFile(join(root, 'cordis.patch.yml'), 'utf8'), {
      logLevel: 'error',
    }) as Array<{ id?: string; config?: unknown }>;
    expect(rows.find((row) => row.id === 'acp')?.config).toEqual({
      provider: 'custom-gateway', model: 'custom-model',
    });
  });

  it('uses the active route for an ACP profile that names none, and fails without any route', async () => {
    const home = await makeHome();
    await buildPreviousProfile(acpRoot(home));

    expect((await repairRuntimeProfiles({ dshHome: home }))[1]).toMatchObject({ existed: true, ok: false });

    const states = await repairRuntimeProfiles({
      dshHome: home, provider: 'deepseek-official', model: 'deepseek-flash',
    });
    expect(states[1]).toMatchObject({ existed: true, repaired: true, ok: true });
    expect(isAcpManagedProfileCurrent(acpRoot(home), 'deepseek-official', 'deepseek-flash')).toBe(true);
  });

  it('carries models saved in a user profile into the refreshed runtime profile', async () => {
    const home = await makeHome();
    await buildPreviousProfile(sdkRoot(home));
    const userPatch = join(home, 'profiles', 'web', 'cordis.patch.yml');
    await mkdir(dirname(userPatch), { recursive: true });
    const row = { id: 'agent-default-model', config: { provider: 'gateway', model: 'custom' } };
    await writeFile(userPatch, JSON.stringify([row]));

    expect((await repairRuntimeProfiles({ dshHome: home }))[0]).toMatchObject({ ok: true });

    const rows = parse(await readFile(join(sdkRoot(home), 'cordis.patch.yml'), 'utf8'), {
      logLevel: 'error',
    }) as unknown[];
    expect(rows).toContainEqual(row);
  });

  it('reports not-ok when the profile cannot be regenerated', async () => {
    const home = await makeHome();
    await buildPreviousProfile(sdkRoot(home));

    const states = await repairRuntimeProfiles({
      dshHome: home,
      ensureSdkFn: async () => ({ ok: false, created: false, error: 'disk full' }),
    });
    expect(states[0]).toEqual({ profile: DEFAULT_SDK_PROFILE, existed: true, repaired: true, ok: false });
  });
});
