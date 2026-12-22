import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findOwnPackageRoot,
  ownPackageInfo,
  resolveOwnPackage,
} from '../../../src/adapters/dsh/own-package.js';
import {
  DEFAULT_SDK_PROFILE,
  ensureSdkProfile,
  sdkProfileRoot,
} from '../../../src/adapters/dsh/sdk-runtime.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('ownPackageInfo', () => {
  it('resolves the package root from bundled (dist/cli.js-like) depth', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-own-'));
    tempDirs.push(root);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'dsh-lark-bot', version: '0.6.0' }),
    );
    const dist = join(root, 'dist');
    await mkdir(dist, { recursive: true });

    const info = findOwnPackageRoot(dist);
    expect(info.name).toBe('dsh-lark-bot');
    expect(info.root).toBe(root);
    expect(info.version).toBe('0.6.0');
  });

  it('resolves the package root from unbundled (dist/adapters/dsh) depth', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-own-'));
    tempDirs.push(root);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'dsh-feishu-bot', version: '0.6.0' }),
    );
    const deep = join(root, 'dist', 'adapters', 'dsh');
    await mkdir(deep, { recursive: true });

    const info = findOwnPackageRoot(deep);
    expect(info.name).toBe('dsh-feishu-bot');
    expect(info.root).toBe(root);
  });

  it('walks past a foreign/unrelated package.json to the real own package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-own-'));
    tempDirs.push(root);
    // A foreign package with the same name is *not* one of ours, so it must be
    // skipped rather than returned as the running package.
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'some-other-tool', version: '9.9.9' }),
    );
    const dist = join(root, 'dist', 'adapters', 'dsh');
    await mkdir(dist, { recursive: true });

    // No own package anywhere up the chain: the cwd fallback has no version.
    const info = resolveOwnPackage(dist);
    expect(info.name).toBe('dsh-lark-bot');
    expect(info.version).toBeUndefined();
  });

  it('prefers the co-located package.json over a stale own-package at the start dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-own-'));
    tempDirs.push(root);
    // Bundled layout: the module lives at `<root>/dist/<module>.js`, so the
    // *co-located* manifest is `<root>/dist/../package.json` = `<root>/package.json`.
    const dist = join(root, 'dist');
    await mkdir(dist, { recursive: true });
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'dsh-lark-bot', version: '0.19.3' }),
    );
    // A stale own-package manifest sitting *directly* in the start dir (the
    // boundary the upward walk would hit first) must not win over the
    // co-located manifest — this is the `/new` `0.9.0` false-positive class.
    await writeFile(
      join(dist, 'package.json'),
      JSON.stringify({ name: 'dsh-lark-bot', version: '0.9.0' }),
    );

    // The upward walk would return the stale copy at `dist`…
    expect(findOwnPackageRoot(dist).version).toBe('0.9.0');
    // …but the canonical resolver prefers the co-located running manifest.
    const info = resolveOwnPackage(dist);
    expect(info.root).toBe(root);
    expect(info.version).toBe('0.19.3');
  });
});

describe('runtime profile package link readiness', () => {
  /** A current profile whose bridge link is replaced by one to `target`. */
  async function profileLinkedTo(target: string): Promise<string> {
    const home = await mkdtemp(join(tmpdir(), 'dsh-link-'));
    tempDirs.push(home);
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: true });
    const profileRoot = sdkProfileRoot(home, DEFAULT_SDK_PROFILE);
    const link = join(profileRoot, 'node_modules', ownPackageInfo().name);
    await rm(link);
    await symlink(target, link, 'dir');
    return home;
  }

  it('replaces a broken link target (the /home regression)', async () => {
    expect((await ensureSdkProfile({ home: await profileLinkedTo('/home') })).created).toBe(true);
  });

  it('keeps a link whose target is the real package', async () => {
    expect((await ensureSdkProfile({ home: await profileLinkedTo(ownPackageInfo().root) })).created).toBe(false);
  });

  it('replaces a stale link to an older copy with the same name', async () => {
    const staleRoot = await mkdtemp(join(tmpdir(), 'dsh-link-stale-'));
    tempDirs.push(staleRoot);
    await writeFile(
      join(staleRoot, 'package.json'),
      JSON.stringify({ name: ownPackageInfo().name, version: '0.9.0' }),
    );
    expect((await ensureSdkProfile({ home: await profileLinkedTo(staleRoot) })).created).toBe(true);
  });
});
