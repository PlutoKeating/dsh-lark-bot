import { describe, expect, it, vi } from 'vitest';
import { COMMAND_CATALOG } from '../../src/commands/catalog.js';
import {
  QUICK_COMMANDS,
  registerQuickCommands,
} from '../../src/onboard/quick-commands.js';

describe('quick-commands', () => {
  function fakeClient(respond: (method: string) => unknown) {
    const request = vi.fn(async ({ method }: { method: string }) => respond(method));
    return {
      request,
      client: { request } as unknown as Parameters<typeof registerQuickCommands>[0],
      created: () => request.mock.calls.map(([call]) => call).filter(({ method }) => method === 'POST'),
    };
  }

  it('offers only commands the bridge handles, each with both languages', () => {
    const handled = COMMAND_CATALOG.flatMap((command) => command.names).map((name) => name.replace(/^\//u, ''));
    expect(QUICK_COMMANDS.map((command) => command.name)).toContain('menu');
    for (const command of QUICK_COMMANDS) {
      expect(handled).toContain(command.name);
      expect(command.zh).toMatch(/\p{Script=Han}/u);
      expect(command.en).toMatch(/^[A-Z]/u);
    }
  });

  it('creates only the commands the app does not have yet', async () => {
    const { client, created } = fakeClient((method) => method === 'GET'
      ? { code: 0, data: { items: [{ command: '/menu' }, { command: 'stop' }, { command: 'custom' }] } }
      : { code: 0 });
    const expected = QUICK_COMMANDS.map(({ name }) => name)
      .filter((name) => name !== 'menu' && name !== 'stop');

    expect(await registerQuickCommands(client)).toEqual({ registered: expected });
    expect(created()).toHaveLength(expected.length);
    expect(created()[0]).toMatchObject({
      url: '/open-apis/application/v7/app_slash_commands',
      data: {
        command: 'new',
        description: {
          default_value: '开始新会话',
          i18n: { zh_cn: '开始新会话', en_us: 'Start a new session' },
        },
      },
    });
  });

  it('writes nothing when every command is already registered', async () => {
    const { client, created } = fakeClient(() => ({
      code: 0,
      data: { commands: QUICK_COMMANDS.map(({ name }) => ({ command: name })) },
    }));
    expect(await registerQuickCommands(client)).toEqual({ registered: [] });
    expect(created()).toEqual([]);
  });

  it('reports the API as unavailable instead of throwing', async () => {
    const refused = fakeClient(() => ({ code: 99991672, msg: 'scope missing' }));
    expect(await registerQuickCommands(refused.client)).toEqual({
      unavailable: expect.stringMatching(/99991672.*scope missing/),
    });
    expect(refused.created()).toEqual([]);

    const offline = fakeClient(() => { throw new Error('404 page not found'); });
    expect(await registerQuickCommands(offline.client)).toEqual({ unavailable: '404 page not found' });
  });
});
