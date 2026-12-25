import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { AgentAdapter, AgentRun } from '../src/adapters/types.js';
import { ConfigStore } from '../src/config/profile-store.js';
import { effectiveProfileModel } from '../src/cli/commands/run.js';
import {
  apply as applyBridgePlugin,
  Config as PluginConfig,
  LarkBridgeService,
  type Config,
  type LiveConfig,
} from '../src/plugin.js';

const tempDirs: string[] = [];

beforeEach(async () => {
  // The engine reads dsh's own configuration; keep it away from the real home.
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-plugin-home-'));
  tempDirs.push(dshHome);
  vi.stubEnv('DSH_HOME', dshHome);
  // No test may depend on the public model catalog being reachable.
  vi.stubEnv('DSH_LARK_MODEL_CATALOG_URL', 'http://127.0.0.1:9/catalog.json');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function makeCtx() {
  const provided: Record<string, unknown> = {};
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  const ctx = {
    logger: { info: vi.fn(), warn: vi.fn() },
    reflect: {
      provide: (name: string, value: unknown) => {
        provided[name] = value;
        return () => {};
      },
    },
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      (listeners[event] ??= []).push(listener);
    }),
    inject: vi.fn(),
  };
  return {
    ctx,
    provided,
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of listeners[event] ?? []) listener(...args);
    },
  };
}

/** Resolve raw input the way dsh does and commit later edits into the same references. */
function liveConfig(raw: Config, emit: (event: string, ...args: unknown[]) => void) {
  type Reference = { get(): unknown } & Record<symbol, (value: unknown) => void>;
  const resolve = (input: Config) =>
    (PluginConfig as unknown as (input: Config) => Record<string, Reference>)(input);
  const config = resolve(raw);
  return {
    config: config as unknown as LiveConfig,
    commit(next: Config) {
      const candidate = resolve(next);
      const changed = Object.keys(config)
        .filter((key) => config[key]!.get() !== candidate[key]!.get());
      for (const key of changed) {
        config[key]![Symbol.for('cosmokit.volatile.write')]!(candidate[key]!.get());
      }
      emit('loader/volatile-update', changed.map((key) => [key]));
    },
  };
}

function fakeAdapter(): AgentAdapter {
  const stop = vi.fn().mockResolvedValue(undefined);
  const adapter: AgentAdapter = {
    id: 'fake',
    displayName: 'Fake',
    async isAvailable() {
      return true;
    },
    async checkAvailability() {
      return { ok: true, error: undefined, version: 'fake' };
    },
    run: vi.fn((): AgentRun => {
      return {
        runId: 'run-1',
        events: (async function* () {
          yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
        })(),
        stop,
        waitForExit: async () => true,
      };
    }),
    dispose: vi.fn().mockResolvedValue(undefined),
  };
  return adapter;
}

function fakeChannel() {
  const handlers: Record<string, (...args: never[]) => unknown> = {};
  return {
    handlers,
    on: vi.fn((next: Record<string, (...args: never[]) => unknown>) => {
      Object.assign(handlers, next);
    }),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    getBotIdentity: vi.fn().mockReturnValue({ openId: 'ou_default_bot', name: 'Default Bot' }),
    send: vi.fn().mockResolvedValue({ messageId: 'm1' }),
    updateCard: vi.fn().mockResolvedValue(undefined),
  };
}

describe('dsh-lark-bot bundle plugin', () => {
  it('lets a live Web model override the profile model captured at boot', () => {
    expect(effectiveProfileModel('deepseek-v4-pro', 'deepseek-v4-flash', 'fallback')).toBe('deepseek-v4-pro');
    expect(effectiveProfileModel(undefined, 'deepseek-v4-flash', 'fallback')).toBe('deepseek-v4-flash');
  });

  it('publishes a Web-settings schema with redacted credentials and bounded common options', () => {
    const schema = PluginConfig.toJSON() as unknown as {
      uid: number;
      refs: Record<string, { dict?: Record<string, number>; meta?: Record<string, unknown>; list?: number[]; value?: unknown }>;
    };
    const root = schema.refs[String(schema.uid)];
    const field = (name: string) => schema.refs[String(root?.dict?.[name])];
    expect(field('appSecret')?.meta?.role).toBe('secret');
    expect(field('workspace')?.meta?.description).toContain('项目文件夹');
    expect(field('scopeConcurrency')?.meta?.min).toBe(1);
    expect(field('scopeConcurrency')?.meta?.max).toBe(32);
    expect(field('notificationDefault')?.list?.map((id) => schema.refs[String(id)]?.value)).toEqual([
      'off',
      'completed',
      'all',
    ]);
    expect(field('permissionDefault')?.list?.map((id) => schema.refs[String(id)]?.value)).toEqual([
      'ask',
      'allow',
      'deny',
      'bypass',
    ]);
  });

  it('lets dsh commit every field into the running plugin', () => {
    const schema = PluginConfig.toJSON() as unknown as {
      uid: number;
      refs: Record<string, { dict?: Record<string, number>; meta?: Record<string, unknown> }>;
    };
    const fields = Object.entries(schema.refs[String(schema.uid)]?.dict ?? {});
    expect(fields.length).toBeGreaterThan(0);
    // One plain field would make dsh restart the plugin for the whole edit.
    expect(fields.filter(([, id]) => schema.refs[String(id)]?.meta?.volatile !== true)).toEqual([]);
  });

  it('starts the bridge engine in-process and registers the larkBridge service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-'));
    tempDirs.push(root);
    const { ctx, provided } = makeCtx();
    const adapter = fakeAdapter();
    const channel = fakeChannel();
    const createChannel = vi.fn().mockReturnValue(channel);

    const dispose = applyBridgePlugin(
      ctx as never,
      {
        profile: 'default',
        home: root,
        appId: 'cli_test',
        appSecret: 'secret',
        tenant: 'feishu',
      },
      { env: {}, adapter, createChannel: createChannel as never },
    );

    expect(provided.larkBridge).toBeInstanceOf(LarkBridgeService);
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => {
      expect(service.status().state).toBe('running');
    });
    expect(createChannel).toHaveBeenCalledWith(expect.objectContaining({ logger: expect.anything() }));
    expect(adapter.dispose).not.toHaveBeenCalled();

    await dispose();
    expect(channel.disconnect).toHaveBeenCalled();
    expect(service.status().state).toBe('stopped');
  });

  it('prepares the selected vision model through the runtime route before an agent run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-runtime-model-'));
    tempDirs.push(root);
    const dshHome = join(root, '.dsh');
    const patchFile = join(dshHome, 'cordis.patch.yml');
    await mkdir(dshHome, { recursive: true });
    await writeFile(patchFile, [
      '- id: llm-deepseek',
      '  config:',
      '    models:',
      '      - id: deepseek-v4-flash-vision-exp',
      '',
    ].join('\n'));
    vi.stubEnv('DSH_HOME', dshHome);
    const catalog = createServer((_request, response) => response.end(JSON.stringify({ deepseek: {
      name: 'DeepSeek', models: { 'deepseek-v4-flash-vision-exp': { modalities: { input: ['text', 'image'] } } },
    } })));
    await new Promise<void>((resolve) => { catalog.listen(0, '127.0.0.1', resolve); });
    vi.stubEnv('DSH_LARK_MODEL_CATALOG_URL', `http://127.0.0.1:${String((catalog.address() as AddressInfo).port)}/`);

    const { ctx, provided } = makeCtx();
    const adapter = fakeAdapter();
    const channel = fakeChannel();
    const dispose = applyBridgePlugin(
      ctx as never,
      {
        profile: 'default',
        home: root,
        appId: 'cli_test',
        appSecret: 'secret',
        tenant: 'feishu',
        model: 'deepseek-official/deepseek-v4-flash-vision-exp',
      },
      { env: {}, adapter, createChannel: vi.fn(() => channel) as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));
    try {
      await channel.handlers.message?.({
        messageId: 'vision-message',
        chatId: 'vision-chat',
        chatType: 'p2p',
        chatMode: 'p2p',
        senderId: 'vision-user',
        senderType: 'user',
        content: 'describe this image',
        rawContentType: 'text',
        resources: [],
        mentions: [],
        mentionAll: false,
        mentionedBot: false,
        createTime: Date.now(),
      } as never);

      await vi.waitFor(async () => {
        expect(parse(await readFile(patchFile, 'utf8'))).toEqual([{
          id: 'llm-deepseek',
          config: {
            models: [{ id: 'deepseek-v4-flash-vision-exp', inputModalities: ['text', 'image'] }],
          },
        }]);
      }, { timeout: 10_000 });
      expect(adapter.run).toHaveBeenCalledOnce();
      // Tear down only after the run sent its closing message.
      await vi.waitFor(() => expect(JSON.stringify(channel.send.mock.calls)).toContain('已完成'));
    } finally {
      await dispose();
      catalog.close();
    }
  }, 15_000);

  it('stays stopped when disabled', () => {
    const { ctx, provided } = makeCtx();
    applyBridgePlugin(ctx as never, { profile: 'default', disabled: true }, { env: {} });
    const service = provided.larkBridge as LarkBridgeService;
    expect(service.status().state).toBe('stopped');
  });

  it('reloads the bridge when dsh Web commits a settings change', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-settings-'));
    tempDirs.push(root);
    const { ctx, provided, emit } = makeCtx();
    const adapter = fakeAdapter();
    const channels = [fakeChannel(), fakeChannel()];
    const createChannel = vi.fn()
      .mockReturnValueOnce(channels[0])
      .mockReturnValueOnce(channels[1]);
    const base = {
      profile: 'default', home: root, appId: 'cli_old', appSecret: 'secret', tenant: 'feishu' as const,
    };
    const live = liveConfig(base, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter, createChannel: createChannel as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));

    live.commit({ ...base, appId: 'cli_new', scopeConcurrency: 4 });
    await vi.waitFor(() => expect(createChannel).toHaveBeenCalledTimes(2));
    expect(createChannel.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ appId: 'cli_new' }));

    await dispose();
  });

  it('applies safe next-task settings without disconnecting active bridge work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-safe-settings-'));
    tempDirs.push(root);
    const { ctx, provided, emit } = makeCtx();
    const adapter = fakeAdapter();
    const channel = fakeChannel();
    const createChannel = vi.fn(() => channel);
    const base = {
      profile: 'default', home: root, appId: 'cli_safe', appSecret: 'secret', tenant: 'feishu' as const,
    };
    const live = liveConfig(base, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter, createChannel: createChannel as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));
    const applied = vi.spyOn(service, 'updateSafeSettings');

    live.commit({
      ...base,
      model: 'deepseek-v4-flash',
      scopeConcurrency: 4,
      notificationDefault: 'completed',
    });
    await vi.waitFor(() => expect(applied).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'deepseek-v4-flash',
        scopeConcurrency: 4,
        notificationDefault: 'completed',
      }),
      expect.anything(),
    ));
    expect(createChannel).toHaveBeenCalledOnce();
    expect(channel.disconnect).not.toHaveBeenCalled();
    expect(adapter.dispose).not.toHaveBeenCalled();

    await dispose();
  });

  it('reconnects with the new permission default and stops when paused', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-permission-'));
    tempDirs.push(root);
    const { ctx, provided, emit } = makeCtx();
    const createChannel = vi.fn(() => fakeChannel());
    const base = {
      profile: 'default', home: root, appId: 'cli_test', appSecret: 'secret', tenant: 'feishu' as const,
    };
    const live = liveConfig(base, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter: fakeAdapter(), createChannel: createChannel as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));

    live.commit({ ...base, permissionDefault: 'bypass' });
    await vi.waitFor(() => expect(createChannel).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(service.status().state).toBe('running'));

    live.commit({ ...base, permissionDefault: 'bypass', disabled: true });
    await vi.waitFor(() => expect(service.status().state).toBe('stopped'));
    expect(createChannel).toHaveBeenCalledTimes(2);
    await dispose();
  });

  it('starts again when a settings change that failed to start is reverted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-revert-'));
    tempDirs.push(root);
    const { ctx, provided, emit } = makeCtx();
    const broken = {
      ...fakeChannel(),
      connect: vi.fn().mockRejectedValue(new Error('invalid app credentials')),
    };
    const createChannel = vi.fn(({ appId }: { appId: string }) =>
      appId === 'cli_typo' ? broken : fakeChannel());
    const base = {
      profile: 'default', home: root, appId: 'cli_good', appSecret: 'secret', tenant: 'feishu' as const,
    };
    const live = liveConfig(base, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter: fakeAdapter(), createChannel: createChannel as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));
    try {
      live.commit({ ...base, appId: 'cli_typo' });
      await vi.waitFor(() => expect(ctx.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('invalid app credentials'),
      ));
      expect(service.status().state).toBe('stopped');

      live.commit(base);
      await vi.waitFor(() => expect(service.status().state).toBe('running'));
    } finally {
      await dispose();
    }
  });

  it('starts a scan-bound bot from its stored binding', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-profile-settings-'));
    tempDirs.push(root);
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', {
      tenant: 'lark',
      appId: 'cli_scan_bound',
      appSecret: 'stored-secret',
      workspace: join(root, 'project'),
      model: 'deepseek-v4-pro',
    });
    const { ctx, provided, emit } = makeCtx();
    const createChannel = vi.fn(() => fakeChannel());
    const started = vi.spyOn(LarkBridgeService.prototype, 'start');
    // The bundle patch always names a tenant; the scanned one must win.
    const live = liveConfig({ profile: 'default', home: root, tenant: 'feishu' }, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter: fakeAdapter(), createChannel: createChannel as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));
    expect(started).toHaveBeenCalledWith(expect.objectContaining({
      tenant: 'lark',
      appId: 'cli_scan_bound',
      appSecret: 'stored-secret',
      workspace: join(root, 'project'),
      model: 'deepseek-v4-pro',
    }), expect.anything());
    expect(createChannel).toHaveBeenCalledWith(expect.objectContaining({
      appId: 'cli_scan_bound',
      appSecret: 'stored-secret',
    }));
    expect(service.status().workspace).toBe(join(root, 'project'));
    started.mockRestore();
    await dispose();
  });

  it('applies a model saved on the settings page to a scan-bound bot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-scan-model-'));
    tempDirs.push(root);
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', {
      tenant: 'feishu', appId: 'cli_scan_bound', appSecret: 'stored-secret',
    });
    const { ctx, provided, emit } = makeCtx();
    const base = { profile: 'default', home: root, tenant: 'feishu' as const };
    const live = liveConfig(base, emit);
    const dispose = applyBridgePlugin(
      ctx as never,
      live.config,
      { env: {}, adapter: fakeAdapter(), createChannel: vi.fn(() => fakeChannel()) as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(service.status().state).toBe('running'));
    const applied = vi.spyOn(service, 'updateSafeSettings');
    try {
      live.commit({ ...base, model: 'deepseek-official/deepseek-v4-pro' });
      await vi.waitFor(() => expect(applied).toHaveBeenCalled());
      expect(applied.mock.calls.at(-1)?.[0].model).toBe('deepseek-official/deepseek-v4-pro');
    } finally {
      await dispose();
    }
  });

  it('tries again when the network is not up yet', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-offline-'));
      tempDirs.push(root);
      const { ctx, provided } = makeCtx();
      const connect = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('getaddrinfo EAI_AGAIN')).mockResolvedValue(undefined);
      const channel = { ...fakeChannel(), connect };
      const dispose = applyBridgePlugin(
        ctx as never,
        { profile: 'default', home: root, appId: 'cli_test', appSecret: 'secret', tenant: 'feishu' },
        { env: {}, adapter: fakeAdapter(), createChannel: vi.fn(() => channel) as never },
      );
      const service = provided.larkBridge as LarkBridgeService;
      // Only setTimeout is faked, so wait for real file I/O between the steps.
      const until = async (done: () => boolean): Promise<void> => {
        const deadline = Date.now() + 4_000;
        while (!done() && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));
      };
      const warnings = (ctx as unknown as { logger: { warn: ReturnType<typeof vi.fn> } }).logger.warn;
      await until(() => warnings.mock.calls.length > 0);
      expect(warnings.mock.calls[0]?.[0]).toContain('trying again in 5s');
      expect(service.status().state).toBe('stopped');
      await vi.advanceTimersByTimeAsync(5_000);
      await until(() => service.status().state === 'running');
      expect(connect).toHaveBeenCalledTimes(2);
      expect(service.status().state).toBe('running');
      await dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops an engine that finishes starting after plugin deactivation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-start-race-'));
    tempDirs.push(root);
    const { ctx, provided } = makeCtx();
    const adapter = fakeAdapter();
    let releaseConnect!: () => void;
    const pendingConnect = new Promise<void>((resolve) => { releaseConnect = resolve; });
    const channel = { ...fakeChannel(), connect: vi.fn(() => pendingConnect) };
    const dispose = applyBridgePlugin(
      ctx as never,
      { profile: 'default', home: root, appId: 'cli_test', appSecret: 'secret', tenant: 'feishu' },
      { env: {}, adapter, createChannel: vi.fn(() => channel) as never },
    );
    const service = provided.larkBridge as LarkBridgeService;
    await vi.waitFor(() => expect(channel.connect).toHaveBeenCalledOnce());
    const stopping = dispose();
    releaseConnect();
    await stopping;
    expect(channel.disconnect).toHaveBeenCalledOnce();
    expect(service.status().state).toBe('stopped');
    expect(adapter.dispose).toHaveBeenCalledOnce();
  });
});
