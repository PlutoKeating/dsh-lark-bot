import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bridgeRows,
  disabledRows,
  ensureManagedProfile,
  isManagedProfileCurrent,
  managedProfileRoot,
  modelRows,
  resolveManagedLaunch,
  type ManagedProfile,
} from '../../../src/adapters/dsh/managed-profile.js';
import { parsePatch } from './patch-yaml.js';

let temp: string;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'dsh-managed-profile-'));
});

afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

async function ownPackage(directory: string, exports?: Record<string, string>) {
  const root = join(temp, directory);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'dsh-lark-bot', exports }));
  return { name: 'dsh-lark-bot', root };
}

async function profile(overrides: Partial<ManagedProfile> = {}): Promise<ManagedProfile> {
  return {
    root: join(temp, 'dsh', 'profiles', 'managed'),
    profile: 'managed',
    bundles: ['bundle-a', 'bundle-b'],
    patch: '- id: x\n  disabled: true\n',
    own: await ownPackage('own'),
    ...overrides,
  };
}

const exists = (path: string) => lstat(path).then(() => true, () => false);

describe('ensureManagedProfile', () => {
  it('writes a profile that takes everything but the bridge from the installed dsh', async () => {
    const managed = await profile();
    expect(isManagedProfileCurrent(managed)).toBe(false);
    expect(await ensureManagedProfile(managed)).toEqual({ ok: true, created: true });
    expect(isManagedProfileCurrent(managed)).toBe(true);
    expect(JSON.parse(await readFile(join(managed.root, 'package.json'), 'utf8'))).toEqual({
      name: 'dsh-profile-managed',
      private: true,
      dependencies: { 'dsh-lark-bot': `link:${managed.own.root}` },
      dsh: { profile: { bundles: ['bundle-a', 'bundle-b'] } },
    });
    expect(await readFile(join(managed.root, 'cordis.yml'), 'utf8')).toBe('[]\n');
    expect(await readFile(join(managed.root, 'cordis.patch.yml'), 'utf8')).toBe(managed.patch);
    expect(await realpath(join(managed.root, 'node_modules', 'dsh-lark-bot'))).toBe(await realpath(managed.own.root));
  });

  it.skipIf(process.platform === 'win32')('keeps provider rows private to the user', async () => {
    const managed = await profile();
    await ensureManagedProfile(managed);
    expect((await stat(join(managed.root, 'cordis.patch.yml'))).mode & 0o777).toBe(0o600);
  });

  it('leaves a current profile alone', async () => {
    const managed = await profile();
    await ensureManagedProfile(managed);
    const before = await stat(join(managed.root, 'cordis.patch.yml'));
    expect(await ensureManagedProfile(managed)).toEqual({ ok: true, created: false });
    expect((await stat(join(managed.root, 'cordis.patch.yml'))).ino).toBe(before.ino);
  });

  it('rewrites a changed patch without touching the packages', async () => {
    const managed = await profile();
    await ensureManagedProfile(managed);
    const marker = join(managed.root, 'node_modules', 'marker');
    await writeFile(marker, '');
    await writeFile(join(managed.root, 'cordis.patch.yml'), '[]\n');
    expect(await ensureManagedProfile(managed)).toEqual({ ok: true, created: true });
    expect(await readFile(join(managed.root, 'cordis.patch.yml'), 'utf8')).toBe(managed.patch);
    expect(await exists(marker)).toBe(true);
  });

  it('drops dsh packages pinned by an earlier bridge version', async () => {
    const managed = await profile();
    const pinned = join(managed.root, 'node_modules', '@deepseek-ai', 'dsh-sdk-jsonrpc-server');
    await mkdir(pinned, { recursive: true });
    await writeFile(join(managed.root, 'package.json'), '{"dependencies":{}}');
    await writeFile(join(managed.root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    expect(await ensureManagedProfile(managed)).toEqual({ ok: true, created: true });
    expect(await exists(pinned)).toBe(false);
    expect(await exists(join(managed.root, 'pnpm-lock.yaml'))).toBe(false);
    expect(isManagedProfileCurrent(managed)).toBe(true);
  });

  it('relinks the bridge after it moved and keeps the old copy intact', async () => {
    const old = await profile();
    await ensureManagedProfile(old);
    const moved = await profile({ own: await ownPackage('moved') });
    expect(isManagedProfileCurrent(moved)).toBe(false);
    expect(await ensureManagedProfile(moved)).toEqual({ ok: true, created: true });
    expect(await realpath(join(moved.root, 'node_modules', 'dsh-lark-bot'))).toBe(await realpath(moved.own.root));
    expect(await exists(join(old.own.root, 'package.json'))).toBe(true);
  });

  it('reports a profile it cannot write', async () => {
    await writeFile(join(temp, 'file'), '');
    const result = await ensureManagedProfile(await profile({ root: join(temp, 'file', 'managed') }));
    expect(result).toMatchObject({ ok: false, created: false, error: expect.stringContaining('ENOTDIR') });
  });
});

describe('modelRows', () => {
  async function userPatch(name: string, model: string, modified: number): Promise<void> {
    const path = join(temp, 'profiles', name, 'cordis.patch.yml');
    await mkdir(join(temp, 'profiles', name), { recursive: true });
    await writeFile(path, `- id: agent-default-model\n  config: { provider: p, model: ${model} }\n`);
    await utimes(path, modified, modified);
  }

  it('disables settings even when there is nothing to inherit', () => {
    const { rows } = parsePatch(modelRows(temp));
    expect([...rows.values()]).toEqual([{ id: 'settings', disabled: true }]);
  });

  it('carries the latest user choice and ignores managed profiles', async () => {
    await userPatch('desktop', 'older', 1_000);
    await userPatch('web', 'newer', 2_000);
    await userPatch('dsh-lark-sdk', 'generated', 3_000);
    const { rows } = parsePatch(modelRows(temp));
    expect(rows.get('settings')).toEqual({ id: 'settings', disabled: true });
    expect(rows.get('agent-default-model')?.config).toEqual({ provider: 'p', model: 'newer' });
  });

  it('carries models of a settings.yaml dsh has not imported yet', async () => {
    await writeFile(join(temp, 'settings.yaml'), 'llm-pi-ai:\n  providers: { gateway: {} }\nui: { theme: dark }\n');
    const { rows } = parsePatch(modelRows(temp));
    expect(rows.get('llm-pi-ai')?.config).toEqual({ providers: { gateway: {} } });
    expect(rows.has('ui')).toBe(false);
  });
});

describe('bridgeRows', () => {
  it('mounts every tool with its endpoint and the shared token', async () => {
    const own = await ownPackage('own');
    const { inserted } = parsePatch(bridgeRows(own, { tools: true }).join('\n'));
    expect([...inserted.keys()]).toEqual([
      'lark-skill', 'lark-notify', 'lark-file', 'lark-secret', 'lark-ask', 'lark-plan-approval',
      'lark-approval-answerer',
    ]);
    for (const [id, row] of inserted) {
      if (id === 'lark-skill') continue;
      expect(row.config?.endpoint, id).toMatch(/^process\.env\.DSH_LARK_\w+_URL$/);
      expect(row.config?.token, id).toBe('process.env.DSH_LARK_NOTIFY_TOKEN');
    }
  });

  it('leaves out excluded tools and entry points the package does not export', async () => {
    const own = await ownPackage('rolled-back', { './notify': './n.js', './ask': './a.js' });
    const { inserted } = parsePatch(bridgeRows(own, { tools: true, exclude: ['lark-ask'] }).join('\n'));
    expect([...inserted.keys()]).toEqual(['lark-notify']);
    expect(bridgeRows(own, { tools: false })).toEqual([]);
  });
});

describe('managed profile helpers', () => {
  it('disables rows by id', () => {
    expect([...parsePatch(disabledRows(['a', 'b']).join('\n')).rows.values()]).toEqual([
      { id: 'a', disabled: true },
      { id: 'b', disabled: true },
    ]);
  });

  it('places profiles in the active dsh home', () => {
    expect(managedProfileRoot('/home/x', 'p', {})).toBe(join('/home/x', '.dsh', 'profiles', 'p'));
    expect(managedProfileRoot('/home/x', 'p', { DSH_HOME: '/elsewhere' })).toBe(join('/elsewhere', 'profiles', 'p'));
  });

  it('launches an explicit command, then the known bin, then dsh from PATH', () => {
    const base = { home: temp, env: { PATH: '' }, profile: 'p' };
    expect(resolveManagedLaunch({ ...base, command: 'custom', bin: '/bin.js' }))
      .toEqual({ command: 'custom', args: ['--profile', 'p'], profile: 'p' });
    expect(resolveManagedLaunch({ ...base, args: ['x.js'] }))
      .toEqual({ command: 'node', args: ['x.js'], profile: 'p' });
    expect(resolveManagedLaunch({ ...base, bin: '/bin.js' }))
      .toEqual({ command: process.execPath, args: ['/bin.js', '--profile', 'p'], profile: 'p' });
    expect(resolveManagedLaunch(base)).toEqual({ command: 'dsh', args: ['--profile', 'p'], profile: 'p' });
  });
});
