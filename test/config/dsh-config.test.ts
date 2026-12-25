import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  AGENT_DEFAULT_MODEL_NAMESPACE,
  DEEPSEEK_ACCOUNT_PROVIDER,
  DEEPSEEK_PROVIDER,
  PIAI_NAMESPACE,
  DshProviderManager,
  normalizeBaseUrl,
  normalizeDeepseekBaseUrl,
} from '../../src/config/dsh-config.js';
import type { CatalogProvider, ModelCatalog } from '../../src/config/model-catalog.js';

const catalog: ModelCatalog = {
  listProviders: async () => [{
    id: 'deepseek',
    name: 'Catalog Provider',
    api: 'https://api.catalog.example',
    models: [
      { id: 'catalog-text', name: 'Catalog Text', contextWindow: 1000, maxTokens: 100 },
      {
        id: 'catalog-vision',
        name: 'Catalog Vision',
        contextWindow: 2000,
        maxTokens: 200,
        inputModalities: ['text', 'image'],
      },
    ],
  }],
};

async function withHome(run: (root: string, manager: DshProviderManager) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lark-dsh-'));
  const manager = new DshProviderManager({ home: root, env: {}, catalog });
  try {
    await run(root, manager);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('DshProviderManager', () => {
  it('keeps the configured default route available when the first catalog refresh fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-dsh-offline-'));
    await mkdir(join(root, '.dsh'), { recursive: true });
    await writeFile(join(root, '.dsh', 'cordis.patch.yml'), stringify([{
      id: AGENT_DEFAULT_MODEL_NAMESPACE,
      config: { provider: DEEPSEEK_PROVIDER, model: 'deepseek-v4-flash-vision-exp' },
    }]));
    const manager = new DshProviderManager({
      home: root,
      env: {},
      catalog: {
        listProviders: async () => {
          throw new Error('catalog offline');
        },
      },
    });

    try {
      const providers = await manager.listProviders();
      expect(providers.find((provider) => provider.id === DEEPSEEK_PROVIDER)?.models)
        .toContainEqual(expect.objectContaining({ id: 'deepseek-v4-flash-vision-exp' }));
      expect(await manager.resolveModelRoute(
        `${DEEPSEEK_PROVIDER}/deepseek-v4-flash-vision-exp`,
      )).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'deepseek-v4-flash-vision-exp',
      });
      expect(await manager.resolveModelRoute(`${DEEPSEEK_PROVIDER}/unknown-model`))
        .toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('discovers provider names, models, and modalities from the runtime catalog', async () => {
    await withHome(async (_root, manager) => {
      const providers = await manager.listProviders();
      expect(providers.length).toBe(1);
      const deepseek = providers[0];
      expect(deepseek?.id).toBe(DEEPSEEK_PROVIDER);
      expect(deepseek?.displayName).toBe('Catalog Provider');
      expect(deepseek?.models.map((model) => model.id)).toEqual([
        // Models dsh ships come first, whatever the catalog lists.
        'deepseek-flash',
        'deepseek-v4-pro',
        'catalog-text',
        'catalog-vision',
      ]);
      expect(deepseek?.models[3]?.inputModalities).toEqual(['text', 'image']);
      expect(deepseek?.credentialRef).toBe('DEEPSEEK_API_KEY');
      expect(deepseek?.credentialReady).toBe(false);
    });
  });

  it('writes provider+model into the official agent-default-model section without touching other namespaces', async () => {
    await withHome(async (_root, manager) => {
      await manager.setDefaultModel('catalog-text');
      expect(await manager.defaultModelSelection()).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-text',
      });

      await manager.upsertDeepseekProvider({ baseURL: 'https://api.deepseek.com' });
      const settings = await manager.readSettings();
      expect(settings[AGENT_DEFAULT_MODEL_NAMESPACE]).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-text',
      });
      expect((settings['llm-deepseek'] as { baseURL: string }).baseURL).toBe('https://api.deepseek.com');
    });
  });

  it('rejects a default model that no configured provider owns', async () => {
    await withHome(async (_root, manager) => {
      await expect(manager.setDefaultModel('no-such-model')).rejects.toThrow(/未在任何已配置 provider 中找到/);
    });
  });

  it('resolves a model to its owning provider, preferring explicit pi-ai entries over deepseek defaults', async () => {
    await withHome(async (_root, manager) => {
      expect(await manager.resolveModelRoute('catalog-text')).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-text',
      });
      expect(await manager.resolveModelRoute('deepseek-official/catalog-text')).toEqual({
        provider: DEEPSEEK_PROVIDER,
        model: 'catalog-text',
      });
      expect(await manager.resolveModelRoute('missing/catalog-text')).toBeUndefined();

      await manager.upsertPiAiProvider({
        id: 'kingapi',
        api: 'openai-completions',
        baseURL: 'https://www.kingapi.xyz',
        models: [
          {
            id: 'doubao-seed-2-0-lite-260428',
            name: undefined,
            contextWindow: undefined,
            maxTokens: undefined,
          },
          {
            id: 'catalog-text',
            name: undefined,
            contextWindow: undefined,
            maxTokens: undefined,
          },
        ],
      });
      expect(await manager.resolveModelRoute('doubao-seed-2-0-lite-260428')).toEqual({
        provider: 'kingapi',
        model: 'doubao-seed-2-0-lite-260428',
      });
      // Explicitly configured model wins over the deepseek built-in catalog.
      expect(await manager.resolveModelRoute('catalog-text')).toEqual({
        provider: 'kingapi',
        model: 'catalog-text',
      });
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
    const gateway = { id: 'kimi', api: 'openai-responses', baseURL: 'https://api.kimi.example/coding/v1' };
    const provider = (id: string, api: string | undefined, ...models: CatalogProvider['models']): CatalogProvider =>
      ({ id, name: id, api, models });
    const model = (id: string, input: Array<'text' | 'image'>, contextWindow?: number): CatalogProvider['models'][number] =>
      ({ id, name: undefined, contextWindow, maxTokens: undefined, inputModalities: input });
    const published = [
      provider('kimi-code-plan', 'https://api.kimi.example/coding/v1',
        model('k3.2-flash', ['text', 'image'], 262_144), model('k3-text', ['text']), model('k3.1-pro', ['text', 'image'])),
      provider('vendor-a', undefined, model('agreed', ['text', 'image']), model('disputed', ['text', 'image'])),
      provider('vendor-b', undefined, model('agreed', ['text', 'image'], 1_000), model('disputed', ['text'])),
      provider('vendor-c', undefined, model('agreed', ['text'])),
      provider('togetherai', undefined, model('together-model', ['text'])),
      provider('plan-a', 'https://shared.example/v1', model('both', ['text'], 1_000)),
      provider('plan-b', 'https://shared.example/coding/v1', model('both', ['text', 'image'], 2_000)),
      provider('plan-c', 'https://shared.example/other/v1', model('only-c', ['text', 'image'])),
      provider('deepseek', 'https://api.deepseek.com', model('deepseek-new', ['text', 'image'])),
    ];

    async function withSettings(
      rows: Array<{ id: string; config: Record<string, unknown> }>,
      run: (manager: DshProviderManager) => Promise<void>,
      listProviders = async () => published,
    ): Promise<void> {
      await withHome(async (root) => {
        await mkdir(join(root, '.dsh'), { recursive: true });
        await writeFile(join(root, '.dsh', 'cordis.patch.yml'), stringify(rows));
        await run(new DshProviderManager({ home: root, env: {}, catalog: { listProviders } }));
      });
    }

    async function withModels(
      models: Array<Record<string, unknown>>,
      run: (manager: DshProviderManager, stored: () => Promise<unknown>) => Promise<void>,
      listProviders = async () => published,
    ): Promise<void> {
      await withHome(async (root) => {
        const manager = new DshProviderManager({ home: root, env: {}, catalog: { listProviders } });
        await mkdir(join(root, '.dsh'), { recursive: true });
        const { id, ...section } = gateway;
        await writeFile(join(root, '.dsh', 'cordis.patch.yml'), stringify([
          { id: PIAI_NAMESPACE, config: { providers: { [id]: { ...section, models } } } },
        ]));
        await run(manager, async () => ((await manager.readSettings())[PIAI_NAMESPACE] as {
          providers: Record<string, { models: unknown }>;
        }).providers.kimi!.models);
      });
    }

    it('tells dsh what the catalog knows about the model behind the same endpoint', async () => {
      await withModels([{ id: 'k3.2-flash' }, { id: 'k3-text' }], async (manager, stored) => {
        const shown = (await manager.listProviders()).find(({ id }) => id === 'kimi');
        expect(shown?.models.map(({ id, inputModalities }) => [id, inputModalities])).toEqual([
          ['k3.2-flash', ['text', 'image']], ['k3-text', ['text']],
        ]);
        await manager.resolveRuntimeModelRoute('kimi/k3.2-flash');
        await manager.resolveRuntimeModelRoute('kimi/k3-text');
        expect(await stored()).toEqual([
          { id: 'k3.2-flash', input: ['text', 'image'] }, { id: 'k3-text' },
        ]);
      });
    });

    it('offers only the models dsh would accept', async () => {
      await withModels([{ id: 'k3.2-flash' }], async (manager) => {
        expect(await manager.resolveModelRoute('kimi/k3.1-pro')).toBeUndefined();
      });
    });

    it('never overrides what the configuration declares', async () => {
      const declared = [{ id: 'k3.2-flash', input: ['text'], contextWindow: 5_000 }];
      await withModels(declared, async (manager, stored) => {
        const shown = (await manager.listProviders()).find(({ id }) => id === 'kimi');
        expect(shown?.models[0]).toMatchObject({ inputModalities: ['text'], contextWindow: 5_000 });
        await manager.resolveRuntimeModelRoute('kimi/k3.2-flash');
        expect(await stored()).toEqual(declared);
      });
    });

    it('takes image input from other providers when most of them say so, and never from the name', async () => {
      const models = [{ id: 'agreed' }, { id: 'disputed' }, { id: 'acme-vision-4o' }];
      await withModels(models, async (manager, stored) => {
        for (const { id } of models) await manager.resolveRuntimeModelRoute(`kimi/${id}`);
        expect(await stored()).toEqual([{ id: 'agreed', input: ['text', 'image'] }, { id: 'disputed' }, { id: 'acme-vision-4o' }]);
      });
    });

    it('tells plans that share a host apart by their path, and finds a model in any of them', async () => {
      const shared = { api: 'openai-responses', baseURL: 'https://shared.example/coding/v1', models: [{ id: 'both' }, { id: 'only-c' }] };
      await withSettings([{ id: PIAI_NAMESPACE, config: { providers: { mine: shared } } }], async (manager) => {
        const mine = (await manager.listProviders()).find(({ id }) => id === 'mine');
        expect(mine).toMatchObject({ displayName: 'plan-b' });
        expect(mine?.models.map(({ contextWindow, inputModalities }) => [contextWindow, inputModalities])).toEqual([
          [2_000, ['text', 'image']], [undefined, ['text', 'image']],
        ]);
      });
    });

    it('serves a provider dsh ships without a model list of its own', async () => {
      const row = { id: PIAI_NAMESPACE, config: { providers: { together: { apiKeyEnv: 'TOGETHER_API_KEY' } } } };
      await withSettings([row], async (manager) => {
        expect((await manager.listProviders()).find(({ id }) => id === 'together')?.models.map(({ id }) => id)).toEqual(['together-model']);
      });
      // Without the catalog only dsh can tell which models exist.
      await withSettings([row], async (manager) => {
        expect(await manager.resolveRuntimeModelRoute('together/any/model')).toEqual({ provider: 'together', model: 'any/model' });
      }, async () => { throw new Error('offline'); });
    });

    it('leaves the model list to dsh on the official DeepSeek endpoint', async () => {
      await withSettings([{ id: 'llm-deepseek', config: { apiKeyEnv: 'KEY' } }], async (manager) => {
        expect(await manager.resolveRuntimeModelRoute('deepseek-new')).toEqual({ provider: DEEPSEEK_PROVIDER, model: 'deepseek-new' });
        expect((await manager.readSettings())['llm-deepseek']).toEqual({ apiKeyEnv: 'KEY' });
      });
    });

    it('loses nothing when several changes arrive at once', async () => {
      await withModels([{ id: 'k3.2-flash' }, { id: 'k3.1-pro' }], async (manager, stored) => {
        await Promise.all([
          manager.resolveRuntimeModelRoute('kimi/k3.2-flash'),
          manager.resolveRuntimeModelRoute('kimi/k3.1-pro'),
          manager.addPiAiModel('kimi', { id: 'added' }),
        ]);
        expect(await stored()).toEqual([
          { id: 'k3.2-flash', input: ['text', 'image'] }, { id: 'k3.1-pro', input: ['text', 'image'] }, { id: 'added' },
        ]);
      });
    });

    it('keeps what is stored about a model when the list is edited, and lets image input be declared later', async () => {
      const kept = { id: 'private', input: ['text', 'image'], contextWindow: 32_000, maxTokens: 4_000, compat: { store: false } };
      await withModels([kept, { id: 'dropped' }, { id: 'plain' }], async (manager, stored) => {
        await manager.upsertPiAiProvider({ id: 'kimi', models: [{ id: 'plain' }, { id: 'private' }, { id: 'new' }] });
        expect(await stored()).toEqual([{ id: 'plain' }, kept, { id: 'new' }]);
        await expect(manager.addPiAiModel('kimi', { id: 'plain' })).rejects.toThrow('--input-modalities');
        await manager.addPiAiModel('kimi', { id: 'plain', inputModalities: ['text', 'image'] });
        expect(await stored()).toEqual([{ id: 'plain', input: ['text', 'image'] }, kept, { id: 'new' }]);
      }, async () => { throw new Error('offline'); });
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
      const provider = (await manager.listProviders())[0];
      expect(provider?.models.find((model) => model.id === 'custom-vision')?.inputModalities)
        .toEqual(['text', 'image']);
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
      expect(await manager.resolveRuntimeModelRoute('custom-provider/custom-vision')).toBeUndefined();
      await expect(readFile(join(root, '.dsh', 'cordis.patch.yml'), 'utf8')).rejects.toThrow();
    });
  });

  it('leaves unknown model modalities unset', async () => {
    await withHome(async (_root, manager) => {
      await manager.addDeepseekModel({
        id: 'deepseek-chat',
        name: 'Chat',
        contextWindow: undefined,
        maxTokens: undefined,
        inputModalities: undefined,
      });
      const provider = (await manager.listProviders())[0];
      expect(
        provider?.models.find((model) => model.id === 'deepseek-chat')?.inputModalities,
      ).toBeUndefined();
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

  it('keeps every DeepSeek model removed once the last one is gone', async () => {
    await withHome(async (_root, manager) => {
      expect(await manager.removeDeepseekModel('deepseek-flash')).toBe(true);
      expect(await manager.removeDeepseekModel('deepseek-v4-pro')).toBe(true);
      // dsh offers nothing for an explicit empty list; the bridge must agree.
      const deepseek = (await manager.listProviders())[0];
      expect(deepseek?.models.map((model) => model.id)).toEqual(['catalog-text', 'catalog-vision']);
    });
  });

  it('offers the DeepSeek account route only while an account is signed in', async () => {
    await withHome(async (root, manager) => {
      expect((await manager.listProviders()).map((provider) => provider.id)).toEqual([DEEPSEEK_PROVIDER]);
      await mkdir(join(root, '.dsh'), { recursive: true });
      await writeFile(join(root, '.dsh', '.credentials.yaml'), stringify({
        version: 1,
        refs: {},
        records: { 'deepseek-account-platform/default': { kind: 'oauth' } },
      }));
      const account = (await manager.listProviders())
        .find((provider) => provider.id === DEEPSEEK_ACCOUNT_PROVIDER);
      expect(account).toMatchObject({ credentialReady: true, managed: false });
      expect(await manager.resolveModelRoute(`${DEEPSEEK_ACCOUNT_PROVIDER}/deepseek-flash`)).toEqual({
        provider: DEEPSEEK_ACCOUNT_PROVIDER,
        model: 'deepseek-flash',
      });
      // Account records are not named references.
      expect(await manager.listCredentialRefs()).toEqual([]);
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
