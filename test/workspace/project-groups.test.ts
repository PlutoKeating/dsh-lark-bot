import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findProjects } from '../../src/commands/open.js';
import { ProjectGroups } from '../../src/workspace/project-groups.js';
import { WorkspaceStore } from '../../src/workspace/store.js';

function setup(missing: string[] = []) {
  const workspaces = new WorkspaceStore(':memory:');
  let count = 0;
  const channel = {
    createChat: vi.fn(async () => ({ chatId: `oc_${String(count += 1)}` })),
    sendCard: vi.fn(async (_chatId: string, _card: object) => 'om_welcome'),
    updateCard: vi.fn(async (_messageId: string, _card: object) => {}),
  };
  const groupExists = vi.fn(async () => true);
  const membersOf = vi.fn(async (): Promise<string[] | undefined> => undefined);
  let settle: (granted: boolean) => void = () => {};
  const granted = new Promise<boolean>((resolve) => { settle = resolve; });
  const permissions = { missing: vi.fn(async (): Promise<string[]> => missing), upgrade: vi.fn(async () => ({ url: 'https://grant.test', granted })) };
  const groups = new ProjectGroups({ workspaces, channel, groupExists, membersOf, permissions, tenant: 'feishu' });
  return { workspaces, channel, groupExists, groups, membersOf, permissions, settle };
}

describe('ProjectGroups', () => {
  it('gives a directory one group, also when it is opened twice at once', async () => {
    const { channel, groups, workspaces } = setup();
    const [first, second] = await Promise.all([groups.open('/work/shop', 'ou_a', true), groups.open('/work/shop', 'ou_b', true)]);
    expect(second!.project.chatId).toBe(first!.project.chatId);
    expect((await groups.open('/work/shop', 'ou_a', true))!.created).toBe(false);
    expect(channel.createChat).toHaveBeenCalledTimes(1);
    expect(channel.createChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'shop', inviteUserIds: ['ou_a'] }));
    expect(workspaces.cwdFor('oc_1')).toBe('/work/shop');
  });

  it('makes a new group when the old one is gone, and none when Feishu cannot tell', async () => {
    const { channel, groupExists, groups, workspaces } = setup();
    await groups.open('/work/shop', 'ou_a', true);
    groupExists.mockRejectedValueOnce(new Error('offline'));
    await expect(groups.open('/work/shop', 'ou_a', true)).rejects.toThrow('offline');
    expect(channel.createChat).toHaveBeenCalledTimes(1);
    groupExists.mockResolvedValue(false);
    channel.createChat.mockRejectedValueOnce(new Error('timeout'));
    await expect(groups.open('/work/shop', 'ou_a', true)).rejects.toThrow('timeout');
    expect(workspaces.knownProjects()).toEqual([{ name: 'shop', cwd: '/work/shop' }]);
    expect((await groups.open('/work/shop', 'ou_a', true))!.project.chatId).toBe('oc_2');
    expect(workspaces.projectOf('oc_1')).toBeUndefined();
    expect(channel.createChat).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'shop' }));
  });

  it('names a second project with the same directory name after its parent too', async () => {
    const { channel, groups } = setup();
    await groups.open('/work/api', 'ou_a', true);
    await groups.open('/old/api', 'ou_a', true);
    expect(channel.createChat).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'old/api' }));
  });

  it.each([[true, '不用 @ 我'], [false, 'project-permissions']])('updates the greeting when the permission page ends (granted: %s)', async (granted, text) => {
    const { channel, groups, settle } = setup(['im:message.group_msg']);
    await groups.open('/work/shop', 'ou_a', true);
    expect(JSON.stringify(channel.sendCard.mock.calls[0]![1])).toContain('https://grant.test');
    settle(granted);
    await vi.waitFor(() => expect(channel.updateCard).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(channel.updateCard.mock.calls[0]![1])).toContain(text);
  });

  it('greets a new group with a way to retry when the permissions cannot be checked', async () => {
    const { channel, groups, permissions } = setup();
    permissions.missing.mockRejectedValue(new Error('offline'));
    permissions.upgrade.mockRejectedValue(new Error('offline'));
    await groups.open('/work/shop', 'ou_a', true);
    expect(JSON.stringify(channel.sendCard.mock.calls)).toContain('project-permissions');
  });

  it('does not ask for a mention when only other permissions are missing', async () => {
    const { channel, groups } = setup(['im:chat.members:read']);
    await groups.open('/work/shop', 'ou_a', true);
    const card = JSON.stringify(channel.sendCard.mock.calls);
    expect(card).toContain('不用 @ 我');
    expect(card).toContain('补上权限');
  });

  it('does not replace a dissolved group for someone who may not create one', async () => {
    const { channel, groupExists, groups, workspaces } = setup();
    await groups.open('/work/shop', 'ou_a', true);
    groupExists.mockResolvedValue(false);
    expect(await groups.open('/work/shop', 'ou_b', false)).toBeUndefined();
    expect(workspaces.knownProjects()).toHaveLength(1);
    expect(channel.createChat).toHaveBeenCalledTimes(1);
  });

  it('forgets people who left the group, unless Feishu does not tell', async () => {
    const { groups, membersOf, workspaces } = setup();
    await groups.open('/work/shop', 'ou_a', true);
    workspaces.joinProject('oc_1', 'ou_b');
    await groups.checkMembers(['oc_1']);
    membersOf.mockRejectedValueOnce(new Error('offline'));
    await groups.checkMembers(['oc_1']);
    expect(workspaces.projectOf('oc_1')!.members).toEqual(['ou_a', 'ou_b']);
    membersOf.mockResolvedValue(['ou_c', 'ou_b']);
    await groups.checkMembers(['oc_1']);
    expect(workspaces.projectOf('oc_1')!.members).toEqual(['ou_b', 'ou_c']);
    expect(workspaces.projectsOf('ou_a')).toEqual([]);
  });
});

describe('findProjects', () => {
  it('finds a project by name, by path and next to known ones', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-lark-open-')));
    try {
      const at = (...parts: string[]) => join(root, ...parts);
      for (const path of ['work/shop', 'work/web', 'old/shop', 'home/notes']) await mkdir(at(path), { recursive: true });
      const known = [{ name: 'store', cwd: at('work/shop') }, { name: 'gone', cwd: at('work/gone') }];
      const find = async (query: string, projects = known) => (await findProjects(query, projects, at('home'))).map(({ cwd }) => cwd);
      expect(await find('STORE')).toEqual([at('work/shop')]);
      expect(await find('shop')).toEqual([at('work/shop')]);
      expect(await find('web')).toEqual([at('work/web')]);
      await symlink(at('work/shop'), at('link'));
      expect(await find(at('link'))).toEqual([at('work/shop')]);
      expect(await find(at('work/shop'), [{ name: 'store', cwd: at('link') }])).toEqual([at('link')]);
      expect(await find('~/notes')).toEqual([at('home/notes')]);
      expect(await find('～/notes')).toEqual([at('home/notes')]);
      expect(await find(`${at('old/shop')}/`)).toEqual([at('old/shop')]);
      expect(await find('gone')).toEqual([]);
      expect(await find('shop', [...known, { name: 'shop', cwd: at('old/shop') }])).toEqual([at('work/shop'), at('old/shop')]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
