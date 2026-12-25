import { describe, expect, it, vi } from 'vitest';
import { AccessManager } from '../../src/config/access-manager.js';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { PermissionPolicyStore } from '../../src/bot/permission-policy-store.js';
import { RunPolicyStore } from '../../src/bot/run-policy.js';
import { CONSOLE_PAGES } from '../../src/card/console-card.js';
import { consoleCard, handleConsoleAction, handleMenu, isConsoleRequest } from '../../src/commands/console.js';
import type { CommandContext } from '../../src/commands/index.js';
import { COMMAND_CATALOG } from '../../src/commands/catalog.js';
import { ConfigStore } from '../../src/config/profile-store.js';
import { WorkspaceStore } from '../../src/workspace/store.js';

function makeContext(admin: boolean) {
  const store = new PermissionPolicyStore(':memory:');
  const sendMarkdown = vi.fn().mockResolvedValue(undefined);
  const updateCard = vi.fn().mockResolvedValue(undefined);
  const access = new AccessManager(new ConfigStore(':memory:'), 'default');
  vi.spyOn(access, 'isAdmin').mockReturnValue(admin);
  const roles = [{ id: 'reviewer', name: 'Reviewer' }];
  const context = {
    scope: 'chat-a', chatId: 'chat-a', messageId: 'card-1', threadId: undefined, chatMode: 'group',
    workspaces: new WorkspaceStore(':memory:'), activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
    concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2, defaultRunTimeoutMs: 0,
    roleStore: { roleForScope: () => undefined, list: () => roles }, models: { get: () => undefined },
    defaultModel: 'p/m', defaultWorkspace: '/tmp/default', permissions: store, senderId: 'ou_user',
    accessManager: access, channel: { sendMarkdown, updateCard },
  } as unknown as CommandContext;
  return { context, store, sendMarkdown, updateCard };
}

interface Control { line: string; quiet?: boolean; option?: string }

/** Every command any console control can send. */
function controls(card: unknown): Control[] {
  const found: Control[] = [];
  const walk = (node: unknown, options: string[] = []): void => {
    if (Array.isArray(node)) { for (const item of node) walk(item, options); return; }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (record.cmd === 'console' && typeof record.line === 'string') {
      const base = { line: record.line, ...(record.quiet === true ? { quiet: true } : {}) };
      found.push(...(options.length > 0 ? options.map((option) => ({ ...base, option })) : [base]));
    }
    if (record.menu === true) {
      for (const option of options) if (option.startsWith('/')) found.push({ line: option });
    }
    const own = record.tag === 'select_static'
      ? (record.options as Array<{ value: string }>).map(({ value }) => value)
      : options;
    for (const child of Object.values(record)) walk(child, own);
  };
  walk(card);
  return found;
}

const names = COMMAND_CATALOG.flatMap((command) => command.names as readonly string[]);

describe('console', () => {
  it('opens from plain words', () => {
    expect(isConsoleRequest(' 菜单 ')).toBe(true);
    expect(isConsoleRequest('Menu')).toBe(true);
    expect(isConsoleRequest('菜单栏的颜色改成蓝色')).toBe(false);
  });

  it('offers only commands that exist, on every page', async () => {
    const { context } = makeContext(true);
    for (const page of CONSOLE_PAGES) {
      const card = await consoleCard(context, page);
      expect(Buffer.byteLength(JSON.stringify(card))).toBeLessThan(30_000);
      const all = controls(card);
      expect(all.length).toBeGreaterThan(0);
      for (const { line } of all) expect(names, line).toContain(line.split(' ')[0]);
    }
  });

  it('asks for confirmation before permissions are bypassed', async () => {
    const { context } = makeContext(true);
    const cards = [await consoleCard(context, 'permission'), await consoleCard(context, 'permission-global')];
    const buttons = JSON.stringify(cards).split('"tag":"button"').filter((part) => part.includes('/permission bypass'));
    expect(buttons).toHaveLength(2);
    for (const part of buttons) expect(part).toContain('"confirm"');
  });

  it('applies a setting, answers with a toast and refreshes the card in place', async () => {
    const { context, store, sendMarkdown, updateCard } = makeContext(true);
    const result = await handleConsoleAction({ line: '/permission bypass global', quiet: true, page: 'permission' }, undefined, context);
    expect(store.global()).toBe('bypass');
    expect(result.toast?.content).toContain('全部放行');
    expect(sendMarkdown).not.toHaveBeenCalled();
    expect(updateCard).toHaveBeenCalledWith('card-1', expect.anything());
  });

  it('gives every control of every card version a distinct identity for the SDK deduplication', async () => {
    const { context } = makeContext(true);
    context.scope = `oc_${'a'.repeat(32)}:member:ou_${'b'.repeat(32)}`;
    const identities = new Set<string>();
    let count = 0;
    for (let version = 0; version < 2; version += 1) {
      for (const page of CONSOLE_PAGES) {
        const values = [...JSON.stringify(await consoleCard(context, page)).matchAll(/\{"cmd":"console"[^{}]*\}/gu)]
          .map(([value]) => value);
        const unique = new Set(values);
        count += unique.size;
        for (const value of unique) identities.add(value.slice(0, 128));
      }
    }
    expect(identities.size).toBe(count);
  });

  it('keeps the admin check of the command behind the button', async () => {
    const { context, store } = makeContext(false);
    const result = await handleConsoleAction({ line: '/permission bypass', quiet: true, page: 'permission' }, undefined, context);
    expect(store.get('chat-a')).toBe('ask');
    expect(result.toast?.content).toContain('管理员');
  });

  it('passes form text as one line, so it cannot add another command', async () => {
    const { context, sendMarkdown } = makeContext(true);
    await handleConsoleAction({ line: '/cd' }, '/nope\n/permission bypass', context);
    await vi.waitFor(() => expect(sendMarkdown).toHaveBeenCalled());
    expect(sendMarkdown.mock.calls[0]![1]).toContain('/nope /permission bypass');
    expect(context.permissions!.get('chat-a')).toBe('ask');
  });
});

describe('console "More" dropdown', () => {
  it('opens a page by name and runs a command by its slash', async () => {
    const { context, sendMarkdown, updateCard } = makeContext(true);
    await handleConsoleAction({ menu: true, page: 'home' }, 'settings', context);
    expect(JSON.stringify(updateCard.mock.calls[0]![1])).toContain('/replies busy');
    await handleConsoleAction({ menu: true, page: 'home' }, '/help', context);
    await vi.waitFor(() => expect(sendMarkdown).toHaveBeenCalled());
  });
});

describe('the first page in a private chat', () => {
  it('leads to every project with news and stays the only overview card', async () => {
    const { context } = makeContext(true);
    const sendCard = vi.fn(async (_chatId: string, _card: object) => 'om_new');
    const open = vi.fn(async (_chatId: string, _person: string, show: () => Promise<string | undefined>) => { await show(); });
    const checkMembers = vi.fn(async () => {});
    const project = { chatId: 'oc_shop', name: 'shop', cwd: '/work/shop', members: ['ou_user'], lastOpened: 1 };
    Object.assign(context, {
      chatMode: 'p2p',
      channel: { ...context.channel, sendCard },
      projects: { checkMembers, linkTo: (chatId: string) => `https://link.test/${chatId}` },
      activities: { of: () => [{ project, state: 'waiting', waitingFor: 'plan', running: 1, task: { cwd: '/work/shop', doing: '改登录页' } }] },
      overview: { open, leave: vi.fn() },
    });
    await handleMenu('', context);
    const card = JSON.stringify(sendCard.mock.calls[0]![1]);
    for (const text of ['1 个项目等你处理', 'shop · 等你确认计划', '正在做：改登录页', 'https://link.test/oc_shop']) expect(card).toContain(text);
    expect(open).toHaveBeenCalledWith('chat-a', 'ou_user', expect.any(Function));
    expect(checkMembers).toHaveBeenCalledWith(['oc_shop']);
    open.mockClear();
    await handleMenu('permission', context);
    expect(open).not.toHaveBeenCalled();
    await handleConsoleAction({ page: 'home' }, undefined, context);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('says so when a button of an older card no longer exists', async () => {
    const { context } = makeContext(true);
    for (const action of [{ page: 'workspace' }, { line: '/ws use shop', page: 'home' }]) {
      expect(await handleConsoleAction(action, undefined, context)).toMatchObject({ toast: { content: expect.stringContaining('旧版') } });
    }
  });
});
