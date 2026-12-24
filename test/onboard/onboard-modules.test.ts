import { describe, expect, it, vi } from 'vitest';
import { COMMAND_CATALOG } from '../../src/commands/catalog.js';
import {
  QUICK_COMMANDS,
  syncQuickCommands,
} from '../../src/onboard/quick-commands.js';

describe('quick-commands', () => {
  function fakeClient(respond: (method: string) => unknown) {
    const request = vi.fn(async ({ method }: { method: string }) => respond(method));
    return {
      request,
      client: { request } as unknown as Parameters<typeof syncQuickCommands>[0],
      created: () => request.mock.calls.map(([call]) => call).filter(({ method }) => method === 'POST'),
    };
  }

  const names = QUICK_COMMANDS.map(({ name }) => name);
  const registeredBy023 = COMMAND_CATALOG.map(({ names: [name], title }) => ({
    command_id: `id-${name!.slice(1)}`, command: name!.slice(1), description: { default_value: title.zh },
  }));

  it('offers a short list, each command with both languages', () => {
    expect(names).toEqual(['menu', 'new', 'status', 'upgrade', 'restart', 'compact', 'stop', 'permission', 'config']);
    for (const command of QUICK_COMMANDS) {
      expect(command.zh).toMatch(/\p{Script=Han}/u);
      expect(command.en).toMatch(/^[A-Z]/u);
    }
  });

  it('creates only the commands the app does not have yet', async () => {
    const { client, created } = fakeClient((method) => method === 'GET'
      ? { code: 0, data: { items: registeredBy023.filter(({ command }) => command === 'menu' || command === 'stop') } }
      : { code: 0 });
    const expected = names.filter((name) => name !== 'menu' && name !== 'stop');

    expect(await syncQuickCommands(client)).toEqual({ registered: expected, removed: [] });
    expect(created()).toHaveLength(expected.length);
    expect(created()[0]).toEqual({
      method: 'POST',
      url: '/open-apis/application/v7/app_slash_commands',
      data: {
        command: 'new',
        description: {
          default_value: '开始新会话',
          i18n: { zh_cn: '开始新会话', en_us: 'New session' },
        },
      },
    });
  });

  it('removes what an earlier version registered and keeps the owner\'s own commands', async () => {
    const { client, request, created } = fakeClient((method) => method === 'GET'
      ? { code: 0, data: { items: [
        ...registeredBy023.filter(({ command }) => command !== 'model'),
        { command_id: 'own-1', command: 'deploy', description: { default_value: '发布' } },
        { command_id: 'own-2', command: 'model', description: { default_value: '我自己写的说明' } },
      ] } }
      : { code: 0 });
    const extra = registeredBy023.map(({ command }) => command)
      .filter((command) => command !== 'model' && !names.includes(command));

    expect(await syncQuickCommands(client)).toEqual({ registered: [], removed: extra });
    expect(request.mock.calls.map(([call]) => call).filter(({ method }) => method === 'DELETE')).toEqual(
      extra.map((command) => ({ method: 'DELETE', url: `/open-apis/application/v7/app_slash_commands/id-${command}` })));
    expect(created()).toEqual([]);
  });

  it('goes on after a command the platform refuses', async () => {
    let posts = 0;
    const { client } = fakeClient((method) => method === 'GET' ? { code: 0, data: {} } : { code: ++posts === 2 ? 1 : 0 });
    expect(await syncQuickCommands(client)).toEqual({ registered: names.filter((_, index) => index !== 1), removed: [] });
  });

  it('reports the API as unavailable instead of throwing', async () => {
    const refused = fakeClient(() => ({ code: 99991672, msg: 'scope missing' }));
    expect(await syncQuickCommands(refused.client)).toEqual({
      unavailable: expect.stringMatching(/99991672.*scope missing/),
    });
    expect(refused.created()).toEqual([]);

    const offline = fakeClient(() => { throw new Error('404 page not found'); });
    expect(await syncQuickCommands(offline.client)).toEqual({ unavailable: '404 page not found' });
  });
});
