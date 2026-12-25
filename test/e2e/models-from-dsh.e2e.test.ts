import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    expect(available.map(({ id }) => id)).toContain('openai');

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
    expect(await config.useModel('fresh/released-today')).toEqual({ provider: 'fresh', model: 'released-today' });
    const served = (await config.listProviders()).find(({ id }) => id === 'fresh');
    expect(served?.models).toEqual([{ id: 'listed' }, { id: 'released-today' }]);

    await config.setCredential('NEW', 'wrong');
    expect((await config.connectProvider({ id: 'fresh' }, 'NEW')).problem).toContain('check the API key');
  }, 120_000);
});
