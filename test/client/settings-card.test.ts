import { describe, expect, it, vi } from 'vitest';
import {
  apply,
  buildWebDiagnostic,
  canSaveSnapshot,
  DIAGNOSTIC_SHORTCUTS,
  SETTINGS_FIELDS,
  draftFrom,
  normalizeSettingsDraft,
  saveSettingsDraft,
} from '../../src/client/settings-card.js';

describe('dsh Web settings card', () => {
  it('covers every common setting and labels its effect timing in Chinese', () => {
    expect(SETTINGS_FIELDS.map((field) => field.key)).toEqual([
      'tenant',
      'appId',
      'appSecret',
      'workspace',
      'model',
      'scopeConcurrency',
      'adapter',
      'notificationDefault',
      'permissionDefault',
    ]);
    expect(SETTINGS_FIELDS.every((field) => /生效/.test(field.timing))).toBe(true);
  });

  it('keeps secrets write-only and validates the numeric draft before saving', () => {
    expect(SETTINGS_FIELDS.find((field) => field.key === 'appSecret')?.secret).toBe(true);
    expect(normalizeSettingsDraft({ scopeConcurrency: '4', appSecret: '' })).toEqual({
      scopeConcurrency: 4,
    });
    expect(() => normalizeSettingsDraft({ scopeConcurrency: '0' })).toThrow(/1 到 32/);
  });

  it('offers direct no-response and task-failure diagnostic shortcuts', () => {
    expect(DIAGNOSTIC_SHORTCUTS).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: '/status' }),
      expect.objectContaining({ command: '/doctor' }),
    ]));
    expect(buildWebDiagnostic({
      status: 'ready',
      value: { tenant: 'feishu', adapter: 'sdk' },
      writable: false,
    })).toMatch(/App ID.*远端只读/s);
  });

  it('mounts on the bundle page only while dsh serves the bridge configuration', () => {
    const scope = { getSnapshot: vi.fn(), subscribe: vi.fn(), mutate: vi.fn() };
    const get = vi.fn(() => scope);
    const unregister = vi.fn();
    const register = vi.fn((_options: { inject(): unknown }, _component: unknown) => unregister);
    const inject = vi.fn((_name: string, install: () => () => void) => install());
    let serve: (() => () => void) | undefined;
    const stopWatching = vi.fn();
    const whileServed = vi.fn((_entries: readonly string[], install: () => () => void) => {
      serve = install;
      return stopWatching;
    });
    const disposers: Array<() => void> = [];
    apply({
      configForms: { get, whileServed },
      slots: { inject, register },
      effect: (install: () => () => void) => { disposers.push(install()); },
    } as never);

    expect(get).toHaveBeenCalledWith('dsh-lark-bot');
    expect(whileServed).toHaveBeenCalledWith(['dsh-lark-bot'], expect.any(Function));
    expect(register).not.toHaveBeenCalled();

    const withdraw = serve!();
    expect(inject).toHaveBeenCalledWith('plugins.bundle.config', expect.any(Function));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({
      name: 'plugins.bundle.config',
      key: 'dsh-lark-bot',
    }), expect.any(Function));
    expect(register.mock.calls[0]![0].inject()).toEqual({ scope });

    withdraw();
    expect(unregister).toHaveBeenCalledOnce();
    disposers.forEach((dispose) => { dispose(); });
    expect(stopWatching).toHaveBeenCalledOnce();
  });

  it('keeps a redacted secret empty, rejects remote writes, and sends only explicit mutations', async () => {
    expect(draftFrom({ appId: 'cli_test' })).toEqual(expect.objectContaining({
      appId: 'cli_test',
      appSecret: '',
    }));
    expect(canSaveSnapshot({ status: 'ready', writable: false })).toBe(false);
    const mutate = vi.fn().mockResolvedValue(true);
    await saveSettingsDraft(
      { mutate },
      {
        value: { appId: 'cli_old', workspace: '/old', adapter: 'sdk' },
        user: { workspace: '/old' },
        revision: 7,
      },
      { appId: 'cli_new', appSecret: '', workspace: '', adapter: 'sdk' },
    );
    expect(mutate).toHaveBeenCalledOnce();
    expect(mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['appId'], value: 'cli_new' },
      { op: 'unset', path: ['workspace'] },
    ], 7);
  });

  it('sends a typed secret, skips an unchanged form, and reports a refused save', async () => {
    const mutate = vi.fn().mockResolvedValue(true);
    const snapshot = {
      value: { appId: 'cli_same', permissionDefault: 'ask' as const },
      user: {},
      revision: 3,
    };
    await saveSettingsDraft({ mutate }, snapshot, {
      appId: 'cli_same', appSecret: '', permissionDefault: 'ask',
    });
    expect(mutate).not.toHaveBeenCalled();

    const change = { appId: 'cli_same', appSecret: 'new-secret', permissionDefault: 'bypass' };
    await saveSettingsDraft({ mutate }, snapshot, change);
    expect(mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['appSecret'], value: 'new-secret' },
      { op: 'set', path: ['permissionDefault'], value: 'bypass' },
    ], 3);

    mutate.mockResolvedValue(false);
    await expect(saveSettingsDraft({ mutate }, snapshot, change)).rejects.toThrow('没有接受这次修改');
  });
});
