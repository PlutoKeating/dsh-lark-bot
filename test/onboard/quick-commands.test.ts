import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from '../../src/commands/catalog.js';
import { QUICK_COMMANDS, syncQuickCommands, type QuickCommand } from '../../src/onboard/quick-commands.js';

interface Item {
  command_id: string;
  command: string;
  description: { default_value: string; i18n?: { zh_cn: string; en_us: string } };
}

/** Feishu's side of the API: it keeps the list between bot starts. */
class FakeFeishu {
  items: Item[] = [];
  calls: string[] = [];
  refuse = new Set<string>();
  private nextId = 1;

  add(command: string, zh: string, en?: string): void {
    this.items.push({
      command_id: `id-${this.nextId++}`, command,
      description: { default_value: zh, ...(en && { i18n: { zh_cn: zh, en_us: en } }) },
    });
  }

  client = {
    request: async ({ method, url, data }: { method: string; url: string; data?: Item }) => {
      const id = url.split('/app_slash_commands/')[1];
      const item = this.items.find(({ command_id }) => command_id === id);
      const name = item?.command ?? data?.command;
      if (method !== 'GET') this.calls.push(`${method} ${name}`);
      if (name && this.refuse.has(name)) return { code: 40000000, msg: 'refused' };
      if (method === 'GET') return { code: 0, data: { items: structuredClone(this.items) } };
      if (method === 'POST') {
        this.items.push({ ...data!, command_id: `id-${this.nextId++}` });
        return { code: 0, data: { command_id: this.items.at(-1)!.command_id } };
      }
      if (method === 'PATCH') item!.description = data!.description;
      if (method === 'DELETE') this.items = this.items.filter((other) => other !== item);
      return { code: 0, data: {} };
    },
  } as unknown as Parameters<typeof syncQuickCommands>[0];

  names(): string[] {
    return this.items.map(({ command }) => command);
  }
}

describe('quick commands', () => {
  let directory: string;
  let stateFile: string;
  let feishu: FakeFeishu;
  const sync = (commands?: readonly QuickCommand[]) => syncQuickCommands(feishu.client, stateFile, commands);
  const all = QUICK_COMMANDS.map(({ name }) => name);

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'quick-commands-'));
    stateFile = join(directory, 'quick-commands.json');
    feishu = new FakeFeishu();
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it('offers every command the bot has, within what Feishu accepts', () => {
    expect(all.map((name) => `/${name}`)).toEqual(COMMAND_CATALOG.map(({ names }) => names[0]));
    expect(all.length).toBeLessThanOrEqual(100);
    for (const { zh, en } of QUICK_COMMANDS) {
      expect(zh).toMatch(/\p{Script=Han}/u);
      expect(en).toMatch(/^[A-Z]/u);
    }
  });

  it('registers everything once and changes nothing on the next start', async () => {
    expect(await sync()).toEqual({ registered: all, updated: [], removed: [] });
    expect(feishu.names()).toEqual(all);
    expect(feishu.items[0]!.description).toEqual({
      default_value: '控制台', i18n: { zh_cn: '控制台', en_us: 'Console' },
    });
    feishu.calls = [];
    expect(await sync()).toEqual({ registered: [], updated: [], removed: [] });
    expect(feishu.calls).toEqual([]);
  });

  it('follows a new version: adds, rewords and retires commands', async () => {
    await sync([{ name: 'menu', zh: '控制台', en: 'Console' }, { name: 'old', zh: '旧命令', en: 'Old' }]);
    feishu.calls = [];
    expect(await sync([{ name: 'menu', zh: '控制台', en: 'Main menu' }, { name: 'fresh', zh: '新命令', en: 'Fresh' }]))
      .toEqual({ registered: ['fresh'], updated: ['menu'], removed: ['old'] });
    expect(feishu.calls).toEqual(['DELETE old', 'PATCH menu', 'POST fresh']);
    expect(feishu.items[0]!.description.i18n?.en_us).toBe('Main menu');
  });

  it('takes over entries from versions that kept no record, and leaves the owner\'s commands alone', async () => {
    feishu.add('menu', '打开控制台', 'Open the console');
    feishu.add('deploy', '发布');
    await sync([{ name: 'menu', zh: '控制台', en: 'Console' }]);
    expect(feishu.calls).toEqual(['PATCH menu']);
    await sync([]);
    expect(feishu.names()).toEqual(['deploy']);
  });

  it('goes on after a refused command and tries it again on the next start', async () => {
    const before = [{ name: 'a', zh: '甲', en: 'A' }, { name: 'gone', zh: '丙', en: 'C' }];
    await sync(before);
    feishu.refuse = new Set(['gone', 'b']);
    const after = [before[0]!, { name: 'b', zh: '乙', en: 'B' }, { name: 'c', zh: '丁', en: 'D' }];
    expect(await sync(after)).toEqual({ registered: ['c'], updated: [], removed: [] });
    feishu.refuse.clear();
    expect(await sync(after)).toEqual({ registered: ['b'], updated: [], removed: ['gone'] });
  });

  it('reports the API as unavailable and keeps its record', async () => {
    await sync();
    const record = await readFile(stateFile, 'utf8');
    const refused = { request: async () => ({ code: 99991672, msg: 'scope missing' }) } as unknown as typeof feishu.client;
    expect(await syncQuickCommands(refused, stateFile)).toEqual({ unavailable: expect.stringMatching(/99991672.*scope missing/) });
    expect(await readFile(stateFile, 'utf8')).toBe(record);
  });
});
