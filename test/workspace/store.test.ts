import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceStore } from '../../src/workspace/store.js';
import { sessionDirectory } from '../../src/workspace/session-directory.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-lark-workspace-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('WorkspaceStore', () => {
  it('keeps what older versions saved, next to the projects opened since', async () => {
    const path = join(root, 'workspaces.json');
    await writeFile(path, JSON.stringify({
      chats: { 'oc-old': { cwd: '/work/web' }, 'oc-project': { cwd: '/elsewhere' } },
      named: { backend: '/work/api' },
      lastUsed: { backend: 5 },
    }));
    const store = new WorkspaceStore(path);
    await store.load();
    store.bindProject({ chatId: 'oc-project', name: 'shop', cwd: '/work/shop', members: ['ou'], lastOpened: 9 });
    await store.flush();

    const reloaded = new WorkspaceStore(path);
    await reloaded.load();
    expect(reloaded.cwdFor('oc-old')).toBe('/work/web');
    expect(['oc-project', 'oc-project:omt-1', 'oc-project:member:ou'].map((scope) => reloaded.cwdFor(scope)))
      .toEqual(['/work/shop', '/work/shop', '/work/shop']);
    expect(reloaded.knownProjects()).toEqual([
      { name: 'shop', cwd: '/work/shop' },
      { name: 'backend', cwd: '/work/api' },
      { name: 'web', cwd: '/work/web' },
      { name: 'elsewhere', cwd: '/elsewhere' },
    ]);
  });

  it('tells projects with the same directory name apart', () => {
    const store = new WorkspaceStore(':memory:');
    store.bindProject({ chatId: 'a', name: 'api', cwd: '/work/api', members: ['ou'], lastOpened: 1 });
    store.bindProject({ chatId: 'b', name: 'api', cwd: '/home/api', members: ['ou'], lastOpened: 2 });
    expect(store.knownProjects().map(({ name }) => name)).toEqual(['home/api', 'work/api']);
    store.bindProject({ chatId: 'c', name: 'api', cwd: '/other/work/api', members: ['ou'], lastOpened: 3 });
    expect(store.knownProjects().map(({ name }) => name)).toEqual(['other/work/api', 'home/api', '/work/api']);
  });
});

describe('sessionDirectory', () => {
  it('works in the project, and stays in a worktree that an older version made', async () => {
    expect(await sessionDirectory(root, 'oc_a:omt_1', '/work/shop')).toBe('/work/shop');
    const { createHash } = await import('node:crypto');
    const worktree = join(root, `oc_a-omt_1-${createHash('sha256').update('/work/shop').digest('hex').slice(0, 10)}`);
    await mkdir(worktree);
    expect(await sessionDirectory(root, 'oc_a:omt_1', '/work/shop')).toBe(worktree);
    expect(await sessionDirectory(root, 'oc_b', '/work/shop')).toBe('/work/shop');
  });
});
