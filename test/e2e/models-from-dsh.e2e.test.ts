import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureSdkProfile, resolveSdkLaunch } from '../../src/adapters/dsh/sdk-runtime.js';
import { SdkDshAdapter } from '../../src/adapters/dsh/sdk-adapter.js';
import { DshProviderManager } from '../../src/config/dsh-config.js';

/** A real dsh process and a local gateway; needs a dsh installation and a fresh build, no account. */
const enabled = process.env.DSH_LARK_E2E === '1';

describe.skipIf(!enabled)('models as dsh reports them (DSH_LARK_E2E=1)', () => {
  let root: string;
  let gateway: Server;
  let baseURL: string;
  let offered = ['listed', 'gpt-4o'];
  let adapter: SdkDshAdapter;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-lark-models-'));
    gateway = createServer((request, response) => {
      const allowed = request.headers.authorization === 'Bearer right';
      response.writeHead(allowed ? 200 : 401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: offered.map((id) => ({ id })) }));
    });
    await new Promise<void>((resolve) => { gateway.listen(0, '127.0.0.1', resolve); });
    baseURL = `http://127.0.0.1:${String((gateway.address() as AddressInfo).port)}/v1`;
    vi.stubEnv('HOME', root);
    vi.stubEnv('DSH_HOME', join(root, '.dsh'));
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const config = new DshProviderManager({ home: root });
    await config.upsertPiAiProvider({ id: 'gw', api: 'openai-completions', apiKeyEnv: 'GW', baseURL, models: [{ id: 'listed' }] });
    await config.upsertPiAiProvider({ id: 'nokey', api: 'openai-completions', apiKeyEnv: 'NOKEY', baseURL, models: [{ id: 'x' }] });
    await config.setCredential('GW', 'right');
    await config.setCredential('BAD', 'wrong');
    const options = { home: root, env: process.env };
    adapter = new SdkDshAdapter({
      launch: resolveSdkLaunch(options), provider: 'gone', model: 'gone',
      prepare: async () => {
        const ensured = await ensureSdkProfile(options);
        if (!ensured.ok) throw new Error(ensured.error);
      },
    });
  }, 60_000);

  afterAll(async () => {
    await adapter?.dispose();
    gateway?.closeAllConnections();
    gateway?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const endpoints = () => ({ gw: { baseURL, api: 'openai-completions', apiKeyEnv: 'GW' }, nokey: { baseURL, api: 'openai-completions', apiKeyEnv: 'NOKEY' } });

  it('lists what each provider offers now and nothing for one without a credential', async () => {
    const { providers, available } = await adapter.listModels({ endpoints: endpoints() });
    const of = (id: string) => providers.find((provider) => provider.id === id)?.models;
    expect(of('gw')).toEqual([{ id: 'listed' }, { id: 'gpt-4o', unserved: true }]);
    expect(of('nokey')).toEqual([]);
    expect(of('deepseek-official')).toEqual([]);
    expect(of('deepseek-account')).toEqual([]);
    const withKey = available.map(({ id }) => id);
    expect(withKey).toEqual(expect.arrayContaining(['openai', 'anthropic', 'google', 'huggingface', 'openrouter']));
    expect(withKey).not.toContain('openai-codex');
    expect(withKey).not.toContain('github-copilot');

    offered = ['listed', 'released-today'];
    const later = await adapter.listModels({ endpoints: endpoints() });
    expect(later.providers.find(({ id }) => id === 'gw')?.models.map(({ id }) => id)).toEqual(['listed', 'released-today']);
  }, 120_000);

  it('checks an address and a key before anything is configured', async () => {
    const { providers } = await adapter.listModels({ endpoints: {}, probe: { baseURL, apiKeyEnv: 'GW' } });
    expect(providers[0]?.models.map(({ id }) => id)).toEqual(['listed', 'released-today']);
    await expect(adapter.listModels({ endpoints: {}, probe: { baseURL, apiKeyEnv: 'BAD' } })).rejects.toThrow('check the API key');
  }, 120_000);

  it('goes from an address and a key to a model that dsh serves', async () => {
    const config = new DshProviderManager({
      home: root, catalog: { readsImages: async () => false },
      listModels: (request, fresh) => adapter.listModels(request, fresh),
    });
    expect((await config.listProviders()).map(({ id }) => id)).toEqual(['gw', 'nokey']);
    await config.setCredential('NEW', 'right');
    const connected = await config.connectProvider({ id: 'fresh', baseURL }, 'NEW');
    expect(connected.problem).toBeUndefined();
    expect(connected.models).toEqual([{ id: 'listed' }, { id: 'released-today', unserved: true }]);
    expect(await config.useModel('fresh/released-today', true)).toEqual({ provider: 'fresh', model: 'released-today' });
    const served = (await config.listProviders()).find(({ id }) => id === 'fresh');
    expect(served?.models).toEqual([{ id: 'listed' }, { id: 'released-today' }]);

    await config.setCredential('NEW', 'wrong');
    expect((await config.connectProvider({ id: 'fresh' }, 'NEW')).problem).toContain('check the API key');
  }, 120_000);

  it('says when DeepSeek refuses a key, and takes back a model that dsh cannot place', async () => {
    const config = new DshProviderManager({
      home: root, catalog: { readsImages: async () => false },
      listModels: (request, fresh) => adapter.listModels(request, fresh),
    });
    const patch = join(root, '.dsh', 'cordis.patch.yml');
    const rows = parse(await readFile(patch, 'utf8')) as Array<{ id: string; config: { providers: Record<string, unknown> } }>;
    // OpenRouter's models use more than one protocol, so dsh cannot tell which one a new model needs.
    const openrouter = { apiKeyEnv: 'GW', baseURL };
    rows.find(({ id }) => id === 'llm-pi-ai')!.config.providers.openrouter = openrouter;
    await writeFile(patch, stringify(rows));
    await expect(config.useModel('openrouter/released-today', true)).rejects.toThrow('dsh 还不能使用');
    const { providers } = (await config.readSettings())['llm-pi-ai'] as { providers: Record<string, unknown> };
    expect(providers.openrouter).toEqual(openrouter);

    await config.upsertDeepseekProvider({ baseURL });
    expect((await config.connectProvider({ id: 'deepseek-official' }, 'BAD')).problem).toContain('check the API key');
    expect((await config.connectProvider({ id: 'deepseek-official' }, 'GW')).problem).toBeUndefined();
  }, 120_000);
});
