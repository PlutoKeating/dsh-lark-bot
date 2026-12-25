import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_DEFAULT_MODEL_NAMESPACE,
  DEEPSEEK_ACCOUNT_PROVIDER,
  DEEPSEEK_PROVIDER,
  PIAI_NAMESPACE,
  DshProviderManager,
  normalizeBaseUrl,
  normalizeDeepseekBaseUrl,
  type DshProviderManagerOptions,
} from '../../src/config/dsh-config.js';
import type { ModelCatalog } from '../../src/config/model-catalog.js';
import type { LarkModelsRequest, LarkModelsResult } from '../../src/adapters/dsh/sdk-extension.js';

const IMAGE_MODELS = new Set(['catalog-vision', 'k3.2-flash', 'k3.1-pro']);
const catalog: ModelCatalog = { readsImages: async (model) => IMAGE_MODELS.has(model) };

const DEEPSEEK = { id: DEEPSEEK_PROVIDER, name: 'DeepSeek', models: [{ id: 'catalog-text' }, { id: 'catalog-vision' }] };
const answer = (...providers: LarkModelsResult['providers']): LarkModelsResult => ({ providers, available: [] });

async function withHome(
  run: (root: string, manager: DshProviderManager) => Promise<void>,
  listModels?: (request: LarkModelsRequest, fresh: boolean) => Promise<LarkModelsResult>,
  options: DshProviderManagerOptions = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lark-dsh-'));
  const manager = new DshProviderManager({ home: root, env: {}, catalog, ...(listModels ? { listModels } : {}), ...options });
  try {
    await run(root, manager);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('DshProviderManager', () => {
  const gatewaySection = { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'GATEWAY_API_KEY' };
  const gateway = (...models: string[]) => ({ id: 'gateway', ...gatewaySection, models: models.map((id) => ({ id })) });
  const stored = async (manager: DshProviderManager) =>
    ((await manager.readSettings())[PIAI_NAMESPACE] as { providers: Record<string, Record<string, unknown>> } | undefined)?.providers ?? {};

  describe('what can be used', () => {
    it('leaves out a route nobody set up, and says when one that was set up offers nothing', async () => {
      await withHome(async (_root, manager) => {
        expect((await manager.listProviders()).map(({ id }) => id)).toEqual(['deepseek-account']);
        await manager.upsertPiAiProvider(gateway('m'));
        expect((await manager.listProviders()).map(({ id, models }) => [id, models.length])).toEqual([['deepseek-account', 1], ['gateway', 0]]);
      }, async () => answer(
        { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-flash' }] },
        { id: DEEPSEEK_PROVIDER, name: 'DeepSeek', models: [] },
      ));
    });

    it('asks dsh again after ten minutes, or as soon as the configuration changes', async () => {
      let now = 0;
      const source = vi.fn(async (_request: LarkModelsRequest, _fresh: boolean) => answer(DEEPSEEK));
      await withHome(async (_root, manager) => {
        await Promise.all([manager.listProviders(), manager.listProviders()]);
        expect(source).toHaveBeenCalledTimes(1);
        now = 10 * 60_000;
        await manager.listProviders();
        expect(source).toHaveBeenCalledTimes(2);
        await manager.upsertPiAiProvider(gateway('m'));
        await manager.listProviders();
        expect(source).toHaveBeenLastCalledWith({ endpoints: expect.objectContaining({ gateway: gatewaySection }) }, false);
        await manager.setCredential('GATEWAY_API_KEY', 'k');
        await manager.listProviders();
        // A process that runs already may still answer with the old key.
        expect(source.mock.lastCall?.[1]).toBe(true);
      }, source, { now: () => now });
    });

    it('keeps the last list, with its time, while a provider or dsh does not answer', async () => {
      let now = 1_000;
      let mode: 'ok' | 'gateway' | 'dsh' = 'ok';
      await withHome(async (_root, manager) => {
        await manager.upsertPiAiProvider(gateway('a'));
        const shown = async () => {
          now += 10 * 60_000;
          return (await manager.listProviders()).find(({ id }) => id === 'gateway');
        };
        expect((await shown())?.stale).toBeUndefined();
        const since = now;
        mode = 'gateway';
        expect(await shown()).toMatchObject({ models: [{ id: 'a' }, { id: 'b' }], stale: { reason: 'down', since } });
        mode = 'dsh';
        expect(await shown()).toMatchObject({ models: [{ id: 'a' }, { id: 'b' }], stale: { reason: 'crashed', since } });
        mode = 'ok';
        now -= 9 * 60_000;
        expect((await shown())?.stale).toBeUndefined();
      }, async () => {
        if (mode === 'dsh') throw new Error('crashed');
        return answer(mode === 'ok'
          ? { id: 'gateway', name: 'g', models: [{ id: 'a' }, { id: 'b', unserved: true }] }
          : { id: 'gateway', name: 'g', models: [{ id: 'a' }], error: 'down' });
      }, { now: () => now });
    });

    it('starts dsh once, not for every look, while it cannot start', async () => {
      let now = 0;
      const source = vi.fn().mockRejectedValue(new Error('crashed'));
      await withHome(async (_root, manager) => {
        for (let look = 0; look < 3; look += 1) await manager.listProviders();
        expect(source).toHaveBeenCalledTimes(1);
        now = 60_000;
        await manager.listProviders();
        expect(source).toHaveBeenCalledTimes(2);
      }, source, { now: () => now });
    });

    it('shows the last list when a new one takes too long', async () => {
      let now = 0;
      const source = vi.fn().mockResolvedValueOnce(answer(DEEPSEEK)).mockReturnValue(new Promise(() => {}));
      await withHome(async (_root, manager) => {
        await manager.listProviders();
        now = 10 * 60_000;
        expect((await manager.listProviders())[0]?.models).toHaveLength(2);
        expect(source).toHaveBeenCalledTimes(2);
      }, source, { now: () => now });
    });

    it('offers only providers that are not set up yet', async () => {
      await withHome(async (_root, manager) => {
        expect((await manager.availableProviders()).map(({ id }) => id)).toEqual([DEEPSEEK_PROVIDER, 'openai', 'groq']);
        await manager.setCredential('DEEPSEEK_API_KEY', 'k');
        await manager.connectProvider({ id: 'groq' }, 'GROQ_API_KEY');
        expect((await manager.availableProviders()).map(({ id }) => id)).toEqual(['openai']);
      }, async ({ endpoints }) => ({
        providers: Object.keys(endpoints).filter((id) => id !== DEEPSEEK_PROVIDER).map((id) => ({ id, name: id, models: [{ id: 'm' }] })),
        available: [{ id: 'openai', name: 'OpenAI' }, { id: 'groq', name: 'Groq' }],
      }));
    });
  });

  describe('setting up a provider', () => {
    it('writes down one model of an address and shows all of them', async () => {
      await withHome(async (_root, manager) => {
        const connected = await manager.connectProvider({ baseURL: 'https://Api.Example.com' }, 'KEY');
        expect(connected).toMatchObject({ id: 'api-example-com', displayName: 'api.example.com', models: [{ id: 'one' }, { id: 'two' }] });
        expect(connected.problem).toBeUndefined();
        expect((await stored(manager))['api-example-com']).toEqual({
          displayName: 'api.example.com', api: 'openai-completions', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'KEY', models: [{ id: 'one' }],
        });
        expect(manager.newProviderId('https://api.example.com')).toBe('api-example-com-2');
      }, async ({ probe }) => probe
        ? answer({ id: '', name: '', models: [{ id: 'one' }, { id: 'two' }] })
        : answer({ id: 'api-example-com', name: 'x', models: [{ id: 'one' }, { id: 'two', unserved: true }] }));
    });

    it('writes nothing when the address refuses the key', async () => {
      await withHome(async (_root, manager) => {
        await expect(manager.connectProvider({ baseURL: 'https://api.example.com' }, 'KEY')).rejects.toThrow('check the API key');
        expect(await stored(manager)).toEqual({});
      }, async () => { throw new Error('check the API key'); });
    });

    it('reports a key that a provider dsh ships refuses, although dsh still lists its models', async () => {
      await withHome(async (_root, manager) => {
        expect(await manager.connectProvider({ id: 'openai' }, 'OPENAI_API_KEY')).toMatchObject({ models: [{ id: 'gpt' }], problem: 'check the API key' });
        expect((await manager.listProviders())[0]?.stale).toBeUndefined();
      }, async () => answer({ id: 'openai', name: 'OpenAI', models: [{ id: 'gpt' }], error: 'check the API key' }));
    });
  });

  describe('choosing a model', () => {
    it('writes provider and model into agent-default-model without touching anything else', async () => {
      await withHome(async (_root, manager) => {
        await manager.setDefaultModel('catalog-text');
        await manager.upsertDeepseekProvider({ baseURL: 'https://api.deepseek.com' });
        const settings = await manager.readSettings();
        expect(settings[AGENT_DEFAULT_MODEL_NAMESPACE]).toEqual({ provider: DEEPSEEK_PROVIDER, model: 'catalog-text' });
        expect(settings['llm-deepseek']).toEqual({ baseURL: 'https://api.deepseek.com' });
        await expect(manager.setDefaultModel('no-such-model')).rejects.toThrow('没有找到模型');
      }, async () => answer(DEEPSEEK));
    });

    it('finds a model by name, first where the user set it up', async () => {
      await withHome(async (_root, manager) => {
        await manager.upsertPiAiProvider(gateway('shared'));
        expect(await manager.resolveModelRoute('shared')).toEqual({ provider: 'gateway', model: 'shared' });
        expect(await manager.resolveModelRoute('deepseek-account/shared')).toEqual({ provider: 'deepseek-account', model: 'shared' });
        expect(await manager.resolveModelRoute('vendor/with-slash')).toEqual({ provider: 'gateway', model: 'vendor/with-slash' });
        expect(await manager.resolveModelRoute('gateway/missing')).toBeUndefined();
      }, async () => answer(
        { id: 'deepseek-account', name: 'a', models: [{ id: 'shared' }] },
        { id: 'gateway', name: 'g', models: [{ id: 'shared' }, { id: 'vendor/with-slash' }] },
      ));
    });

    /** dsh that serves what is registered, except for providers it cannot extend. */
    const registering = (offered: Record<string, string[]>, shipped: Record<string, string[]>, fixed: string[] = []) => {
      let manager: DshProviderManager;
      return {
        use: (next: DshProviderManager) => { manager = next; },
        source: async () => {
          const providers = await stored(manager);
          return answer(...Object.keys(providers).map((id) => {
            const written = providers[id]!.models as Array<{ id: string }> | undefined;
            const served = (written?.map((model) => model.id) ?? shipped[id]!)
              .filter((model) => !fixed.includes(id) || shipped[id]!.includes(model));
            return { id, name: id, models: [
              ...served.map((model) => ({ id: model })),
              ...offered[id]!.filter((model) => !served.includes(model)).map((model) => ({ id: model, unserved: true as const })),
            ] };
          }));
        },
      };
    };

    it('registers a model with dsh once an admin chooses it, next to the ones dsh had', async () => {
      const dsh = registering({ gateway: ['old', 'new'], openai: ['gpt', 'gpt-new'] }, { openai: ['gpt'] });
      await withHome(async (_root, manager) => {
        dsh.use(manager);
        await manager.upsertPiAiProvider(gateway('old'));
        await manager.connectProvider({ id: 'openai' }, 'OPENAI_API_KEY');
        await expect(manager.useModel('gateway/new', false)).rejects.toThrow('请管理员先选用一次');
        for (const model of ['gateway/new', 'gateway/new', 'gateway/old', 'openai/gpt-new']) await manager.useModel(model, true);
        expect(await manager.useModel('gateway/new', false)).toEqual({ provider: 'gateway', model: 'new' });
        const providers = await stored(manager);
        expect(providers.gateway?.models).toEqual([{ id: 'old' }, { id: 'new' }]);
        expect(providers.openai?.models).toEqual([{ id: 'gpt' }, { id: 'gpt-new' }]);
      }, dsh.source);
    });

    it('takes a model back that dsh cannot serve, and stops offering such models', async () => {
      const dsh = registering({ router: ['a', 'new'] }, { router: ['a'] }, ['router']);
      await withHome(async (_root, manager) => {
        dsh.use(manager);
        await manager.connectProvider({ id: 'router' }, 'KEY');
        await expect(manager.useModel('router/new', true)).rejects.toThrow('dsh 还不能使用 new');
        expect((await stored(manager)).router).toEqual({ apiKeyEnv: 'KEY' });
        expect((await manager.listProviders())[0]?.models).toEqual([{ id: 'a' }]);
      }, dsh.source);
    });

    it('leaves a bare name to dsh when only a shipped provider is set up', async () => {
      await withHome(async (_root, manager) => {
        await manager.connectProvider({ id: 'opencode-go' }, 'KEY');
        expect(await manager.resolveRuntimeModelRoute('deepseek-v4-pro')).toEqual({ provider: 'opencode-go', model: 'deepseek-v4-pro' });
      }, async () => answer({ id: DEEPSEEK_PROVIDER, name: 'd', models: [] }, { id: 'opencode-go', name: 'o', models: [{ id: 'deepseek-v4-pro' }] }));
    });

    it('checks a key with DeepSeek only when dsh talks to DeepSeek', async () => {
      const source = vi.fn(async (_request: LarkModelsRequest) => answer(DEEPSEEK));
      const asked = () => source.mock.lastCall?.[0].endpoints[DEEPSEEK_PROVIDER]?.baseURL;
      await withHome(async (_root, manager) => {
        await manager.listProviders();
        expect(asked()).toBe('https://api.deepseek.com');
        await manager.upsertDeepseekProvider({ baseURL: 'https://proxy.example' });
        await manager.listProviders();
        expect(asked()).toBeUndefined();
      }, source);
      await withHome(async (_root, manager) => {
        await manager.listProviders();
        expect(asked()).toBeUndefined();
      }, source, { env: { DEEPSEEK_BASE_URL: 'https://proxy.example' } });
    });

    it('keeps a model dsh accepted although the provider fails at that moment', async () => {
      await withHome(async (_root, manager) => {
        await manager.upsertPiAiProvider(gateway('a'));
        await manager.listProviders();
        expect(await manager.useModel('gateway/b', true)).toEqual({ provider: 'gateway', model: 'b' });
      }, vi.fn()
        .mockResolvedValueOnce(answer({ id: 'gateway', name: 'g', models: [{ id: 'a' }, { id: 'b', unserved: true }, { id: 'c', unserved: true }] }))
        .mockResolvedValue(answer({ id: 'gateway', name: 'g', models: [{ id: 'a' }, { id: 'b' }], error: 'answered 500' })));
    });

    it('keeps a bare name on the account when the API was never set up on purpose', async () => {
      await withHome(async (root, manager) => {
        await mkdir(join(root, '.dsh'), { recursive: true });
        await writeFile(join(root, '.dsh', '.credentials.yaml'), stringify({
          version: 1, refs: { DEEPSEEK_API_KEY: 'k' }, records: { 'deepseek-account-platform/default': { kind: 'oauth' } },
        }));
        for (const model of ['deepseek-flash', 'deepseek-v4-pro']) {
          expect(await manager.resolveRuntimeModelRoute(model)).toEqual({ provider: DEEPSEEK_ACCOUNT_PROVIDER, model });
        }
        await manager.upsertPiAiProvider(gateway('deepseek-v4-pro'));
        await manager.upsertDeepseekProvider({ apiKeyEnv: 'DEEPSEEK_API_KEY' });
        expect(await manager.resolveRuntimeModelRoute('deepseek-v4-pro')).toEqual({ provider: DEEPSEEK_PROVIDER, model: 'deepseek-v4-pro' });
      });
    });

    it('routes a chosen model for a run without asking anyone', async () => {
      const source = vi.fn(async () => answer());
      await withHome(async (_root, manager) => {
        await manager.upsertPiAiProvider(gateway('written'));
        expect(await manager.resolveRuntimeModelRoute('gateway/any/model')).toEqual({ provider: 'gateway', model: 'any/model' });
        expect(await manager.resolveRuntimeModelRoute('deepseek-account/new')).toEqual({ provider: 'deepseek-account', model: 'new' });
        expect(await manager.resolveRuntimeModelRoute('written')).toEqual({ provider: 'gateway', model: 'written' });
        expect(source).not.toHaveBeenCalled();
        expect(await manager.resolveRuntimeModelRoute('removed/model')).toBeUndefined();
        expect(await manager.resolveRuntimeModelRoute('unlisted')).toEqual({ provider: DEEPSEEK_PROVIDER, model: 'unlisted' });
      }, source);
    });
  });

  it('normalizes base URLs: bare origin to /v1, full API endpoints trimmed', async () => {
    expect(normalizeBaseUrl('https://www.kingapi.xyz')).toBe('https://www.kingapi.xyz/v1');
    expect(normalizeBaseUrl('https://kingapi.xyz/')).toBe('https://kingapi.xyz/v1');
    expect(normalizeBaseUrl('https://kingapi.xyz/v1/chat/completions')).toBe(
      'https://kingapi.xyz/v1',
    );
    expect(normalizeBaseUrl('https://kingapi.xyz/chat/completions')).toBe(
      'https://kingapi.xyz/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1/messages')).toBe(
      'https://gateway.example/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1/responses')).toBe(
      'https://gateway.example/v1',
    );
    expect(normalizeBaseUrl('https://gateway.example/v1')).toBe('https://gateway.example/v1');
    expect(() => normalizeBaseUrl('not a url')).toThrow(/不是合法 URL/);
    expect(() => normalizeBaseUrl('https://user:pass@gateway.example')).toThrow(/不能带账号或密码/);
  });

  it('normalizes the deepseek official base URL without forcing /v1', async () => {
    expect(normalizeDeepseekBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com');
    expect(normalizeDeepseekBaseUrl('https://api.deepseek.com/v1/chat/completions')).toBe(
      'https://api.deepseek.com/v1',
    );
    expect(normalizeDeepseekBaseUrl('https://api.deepseek.com/chat/completions')).toBe(
      'https://api.deepseek.com',
    );
    expect(() => normalizeDeepseekBaseUrl('not a url')).toThrow(/不是合法 URL/);
  });

  it('links a credential ref to a same-named pi-ai provider missing apiKeyEnv', async () => {
    await withHome(async (_root, manager) => {
      await manager.upsertPiAiProvider({
        id: 'kingapi',
        api: 'openai-completions',
        baseURL: 'https://www.kingapi.xyz/v1',
        models: [
          {
            id: 'doubao-seed-2-0-lite-260428',
            name: undefined,
            contextWindow: undefined,
            maxTokens: undefined,
          },
        ],
      });
      // No credential yet -> no link.
      expect(await manager.linkCredentialRefIfMissing('kingapi')).toBe(false);
      await manager.setCredential('kingapi', 'sk-secret');
      expect(await manager.linkCredentialRefIfMissing('kingapi')).toBe(true);
      // Idempotent.
      expect(await manager.linkCredentialRefIfMissing('kingapi')).toBe(false);
      const settings = await manager.readSettings();
      const section = (
        (settings[PIAI_NAMESPACE] as { providers: Record<string, Record<string, unknown>> })
          .providers
      )['kingapi'];
      expect(section?.['apiKeyEnv']).toBe('kingapi');
      expect(section?.['baseURL']).toBe('https://www.kingapi.xyz/v1');
    });
  });

  it('adds a pi-ai custom provider matching the official schema and preserves exotic model fields', async () => {
    await withHome(async (root, manager) => {
      await manager.upsertPiAiProvider({
        id: 'acme-gateway',
        displayName: 'Acme Gateway',
        apiKeyEnv: 'ACME_API_KEY',
        api: 'openai-completions',
        baseURL: 'https://gateway.example/v1',
        models: [
          { id: 'acme-large', name: 'Acme Large', contextWindow: 65536, maxTokens: 4096 },
        ],
      });

      let settings = await manager.readSettings();
      const piAi = settings[PIAI_NAMESPACE] as {
        providers: Record<string, { api: string; baseURL: string; models: Array<Record<string, unknown>> }>;
      };
      expect(piAi.providers['acme-gateway']?.api).toBe('openai-completions');
      expect(piAi.providers['acme-gateway']?.models[0]?.id).toBe('acme-large');

      // The Web UI may write fields the bot does not model (input); a later
      // bot model operation must not drop them.
      const raw = (await manager.readSettings())[PIAI_NAMESPACE] as {
        providers: Record<string, { models: Array<Record<string, unknown>> }>;
      };
      raw.providers['acme-gateway']!.models.push({ id: 'vision-preview' });
      raw.providers['acme-gateway']!.models.push({ id: 'extra', input: ['text', 'image'] });
      await writeFile(
        join(root, '.dsh', 'cordis.patch.yml'),
        stringify([{ id: PIAI_NAMESPACE, config: raw }]),
      );
      await manager.removePiAiModel('acme-gateway', 'vision-preview');

      settings = await manager.readSettings();
      const models = (settings[PIAI_NAMESPACE] as {
        providers: Record<string, { models: Array<Record<string, unknown>> }>;
      }).providers['acme-gateway']!.models;
      expect(models.map((model) => model.id)).toEqual(['acme-large', 'extra']);
      expect(models[1]?.input).toEqual(['text', 'image']);
    });
  });

  describe('model capabilities (issue #209)', () => {
    async function withModels(
      models: Array<Record<string, unknown>>,
      run: (manager: DshProviderManager, written: () => Promise<unknown>) => Promise<void>,
    ): Promise<void> {
      await withHome(async (root, manager) => {
        await mkdir(join(root, '.dsh'), { recursive: true });
        await writeFile(join(root, '.dsh', 'cordis.patch.yml'), stringify([{
          id: PIAI_NAMESPACE,
          config: { providers: { kimi: { api: 'openai-responses', baseURL: 'https://api.kimi.example/coding/v1', models } } },
        }]));
        await run(manager, async () => (await stored(manager)).kimi?.models);
      });
    }

    it('tells dsh that a model reads images, and says nothing about the others', async () => {
      await withModels([{ id: 'k3.2-flash' }, { id: 'k3-text' }], async (manager, written) => {
        await manager.resolveRuntimeModelRoute('kimi/k3.2-flash');
        await manager.resolveRuntimeModelRoute('kimi/k3-text');
        expect(await written()).toEqual([{ id: 'k3.2-flash', input: ['text', 'image'] }, { id: 'k3-text' }]);
      });
    });

    it('never overrides what the configuration declares', async () => {
      const declared = [{ id: 'k3.2-flash', input: ['text'], contextWindow: 5_000 }];
      await withModels(declared, async (manager, written) => {
        await manager.resolveRuntimeModelRoute('kimi/k3.2-flash');
        expect(await written()).toEqual(declared);
      });
    });

    it('loses nothing when several changes arrive at once', async () => {
      await withModels([{ id: 'k3.2-flash' }, { id: 'k3.1-pro' }], async (manager, written) => {
        await Promise.all([
          manager.resolveRuntimeModelRoute('kimi/k3.2-flash'),
          manager.resolveRuntimeModelRoute('kimi/k3.1-pro'),
          manager.addPiAiModel('kimi', { id: 'added' }),
        ]);
        expect(await written()).toEqual([
          { id: 'k3.2-flash', input: ['text', 'image'] }, { id: 'k3.1-pro', input: ['text', 'image'] }, { id: 'added' },
        ]);
      });
    });

    it('keeps what is stored about a model when the list is edited, and lets image input be declared later', async () => {
      const kept = { id: 'private', input: ['text', 'image'], contextWindow: 32_000, maxTokens: 4_000, compat: { store: false } };
      await withModels([kept, { id: 'dropped' }, { id: 'plain' }], async (manager, written) => {
        await manager.upsertPiAiProvider({ id: 'kimi', models: [{ id: 'plain' }, { id: 'private' }, { id: 'new' }] });
        expect(await written()).toEqual([{ id: 'plain' }, kept, { id: 'new' }]);
        await expect(manager.addPiAiModel('kimi', { id: 'plain' })).rejects.toThrow('--input-modalities');
        await manager.addPiAiModel('kimi', { id: 'plain', inputModalities: ['text', 'image'] });
        expect(await written()).toEqual([{ id: 'plain', input: ['text', 'image'] }, kept, { id: 'new' }]);
      });
    });
  });

  it('persists and reports model input modalities added through the bot', async () => {
    await withHome(async (root, manager) => {
      await manager.addDeepseekModel({
        id: 'custom-vision',
        name: 'Custom Vision',
        contextWindow: undefined,
        maxTokens: undefined,
        inputModalities: ['text', 'image'],
      });

      const settings = await readFile(join(root, '.dsh', 'cordis.patch.yml'), 'utf8');
      expect(settings).toContain('inputModalities:');
      expect(settings).toContain('- image');
    });
  });

  it('persists the selected DeepSeek vision model in the runtime catalog idempotently', async () => {
    await withHome(async (root, manager) => {
      const patchFile = join(root, '.dsh', 'cordis.patch.yml');
      await mkdir(join(root, '.dsh'), { recursive: true });
      await writeFile(patchFile, [
        '# keep this deployment comment',
        '- id: other-plugin # keep unrelated row comment',
        '  config:',
        '    token: !!js process.env.OTHER_TOKEN',
        '- id: llm-deepseek',
        '  config:',
        '    baseURL: https://api.deepseek.com',
        '    models:',
        '      - id: deepseek-chat',
        '        description: keep this exotic field',
        '      - id: catalog-vision',
        '        name: Vision Preview',
        '- id: agent-default-model',
        '  config:',
        '    provider: deepseek-official',
        '    model: catalog-vision',
        '',
      ].join('\n'));

      expect(await manager.resolveRuntimeModelRoute(
        `${DEEPSEEK_PROVIDER}/catalog-vision`,
      )).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-vision',
      });
      const first = await readFile(patchFile, 'utf8');
      expect(first).toContain('# keep this deployment comment');
      expect(first).toContain('# keep unrelated row comment');
      expect(first).toContain('token: !!js process.env.OTHER_TOKEN');
      expect(first).toContain('description: keep this exotic field');
      const settings = await manager.readSettings();
      const models = (settings['llm-deepseek'] as {
        models: Array<Record<string, unknown>>;
      }).models;
      expect(models.find((model) => model.id === 'catalog-vision'))
        .toMatchObject({
          id: 'catalog-vision',
          name: 'Vision Preview',
          inputModalities: ['text', 'image'],
        });

      expect(await manager.resolveRuntimeModelRoute(
        `${DEEPSEEK_PROVIDER}/catalog-vision`,
      )).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-vision',
      });
      expect(await readFile(patchFile, 'utf8')).toBe(first);
    });
  });

  it('does not rewrite runtime catalogs for text models or unknown providers', async () => {
    await withHome(async (root, manager) => {
      await manager.resolveRuntimeModelRoute('catalog-text');
      await manager.resolveRuntimeModelRoute('deepseek-flash');
      await expect(readFile(join(root, '.dsh', 'cordis.patch.yml'), 'utf8')).rejects.toThrow();
    });
  });

  it('rejects a new pi-ai provider without api/base-url/models and rejects unknown protocols', async () => {
    await withHome(async (_root, manager) => {
      await expect(
        manager.upsertPiAiProvider({ id: 'bad-gateway' }),
      ).rejects.toThrow(/--api/);
      await expect(
        manager.upsertPiAiProvider({
          id: 'bad-gateway',
          api: 'chat-completions',
          baseURL: 'https://gateway.example/v1',
          models: [{ id: 'm', name: undefined, contextWindow: undefined, maxTokens: undefined }],
        }),
      ).rejects.toThrow(/不支持的 API 协议/);
    });
  });

  it('removes the last pi-ai provider and drops the whole namespace', async () => {
    await withHome(async (_root, manager) => {
      await manager.upsertPiAiProvider({
        id: 'only-gateway',
        api: 'openai-completions',
        baseURL: 'https://gateway.example/v1',
        models: [{ id: 'm', name: undefined, contextWindow: undefined, maxTokens: undefined }],
      });
      expect(await manager.removePiAiProvider('only-gateway')).toBe(true);
      const settings = await manager.readSettings();
      expect(settings[PIAI_NAMESPACE]).toBeUndefined();
    });
  });

  it('falls back to the model dsh itself starts with when nobody chose a default', async () => {
    await withHome(async (_root, manager) => {
      expect(await manager.defaultModelSelection()).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'deepseek-flash',
      });
    });
  });

  it('keeps the models dsh ships when adding the first custom one', async () => {
    await withHome(async (_root, manager) => {
      await manager.addDeepseekModel({
        id: 'custom', name: undefined, contextWindow: undefined, maxTokens: undefined,
      });
      // A configured list replaces dsh's built-in catalog, so it must repeat it.
      const { models } = (await manager.readSettings())['llm-deepseek'] as {
        models: Array<Record<string, unknown>>;
      };
      expect(models.map((model) => model.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'custom']);
      expect(models[0]).toMatchObject({ inputModalities: ['text', 'image'], contextWindow: 1_048_576 });
    });
  });

  it('starts with the DeepSeek account when that is the only way in', async () => {
    await withHome(async (root, manager) => {
      await mkdir(join(root, '.dsh'), { recursive: true });
      await writeFile(join(root, '.dsh', '.credentials.yaml'), stringify({
        version: 1, refs: {}, records: { 'deepseek-account-platform/default': { kind: 'oauth' } },
      }));
      expect(await manager.defaultModelSelection()).toEqual({ provider: DEEPSEEK_ACCOUNT_PROVIDER, model: 'deepseek-flash' });
      // Account records are not named references.
      expect(await manager.listCredentialRefs()).toEqual([]);
      await manager.setCredential('DEEPSEEK_API_KEY', 'k');
      expect(await manager.defaultModelSelection()).toEqual({ provider: DEEPSEEK_PROVIDER, model: 'deepseek-flash' });
    });
  });

  it('keeps signed-in records when references change', async () => {
    await withHome(async (root, manager) => {
      const file = join(root, '.dsh', '.credentials.yaml');
      const records = { 'deepseek-account-platform/default': { kind: 'oauth', token: 't' } };
      await mkdir(join(root, '.dsh'), { recursive: true });
      await writeFile(file, stringify({ version: 1, refs: { OLD_KEY: 'old' }, records }));
      await manager.setCredential('NEW_KEY', 'new');
      expect(await manager.removeCredential('OLD_KEY')).toBe(true);
      expect(await manager.removeCredential('OLD_KEY')).toBe(false);
      expect(parse(await readFile(file, 'utf8'))).toEqual({ version: 1, refs: { NEW_KEY: 'new' }, records });
    });
  });

  it('stores credentials with 0600 permissions, upgrades the flat layout and validates refs', async () => {
    await withHome(async (root, manager) => {
      await manager.setCredential('OPENAI_API_KEY', 'sk-test');
      const file = join(root, '.dsh', '.credentials.yaml');
      const mode = (await stat(file)).mode & 0o777;
      expect(mode).toBe(0o600);

      expect(parse(await readFile(file, 'utf8'))).toEqual({
        version: 1,
        refs: { OPENAI_API_KEY: 'sk-test' },
      });

      // dsh before 0.3 kept references at the top level; the next write nests
      // them, and a comment above an entry must survive.
      await writeFile(file, '# my key\nOPENAI_API_KEY: sk-test\n', { mode: 0o600 });
      await manager.setCredential('ANOTHER_KEY', 'v2');
      const text = await readFile(file, 'utf8');
      expect(text).toContain('# my key');
      expect(parse(text)).toEqual({
        version: 1,
        refs: { OPENAI_API_KEY: 'sk-test', ANOTHER_KEY: 'v2' },
      });

      expect(await manager.listCredentialRefs()).toEqual(
        expect.arrayContaining(['OPENAI_API_KEY', 'ANOTHER_KEY']),
      );
      expect(await manager.hasCredential('OPENAI_API_KEY')).toBe(true);
      expect(await manager.removeCredential('OPENAI_API_KEY')).toBe(true);
      expect(await manager.hasCredential('OPENAI_API_KEY')).toBe(false);

      await expect(manager.setCredential('not valid!', 'x')).rejects.toThrow(/非法凭据引用名/);
      // env wins for existence checks
      const envManager = new DshProviderManager({
        home: root,
        env: { DEEPSEEK_API_KEY: 'sk-env' },
      });
      expect(await envManager.hasCredential('DEEPSEEK_API_KEY')).toBe(true);
    });
  });
});
