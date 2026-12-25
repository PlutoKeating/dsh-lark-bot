import { describe, expect, it, vi } from 'vitest';
import { ModelsDevCatalog } from '../../src/config/model-catalog.js';

describe('ModelsDevCatalog', () => {
  it('loads provider/model metadata and caches it', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      vendor: {
        name: 'Vendor Display',
        api: 'https://api.vendor.example/v1',
        env: ['VENDOR_KEY'],
        models: {
          'vision-current': {
            name: 'Vision Current',
            modalities: { input: ['text', 'image'], output: ['text'] },
            limit: { context: 123_000, output: 8_000 },
          },
        },
      },
    })));
    const catalog = new ModelsDevCatalog({ fetcher, ttlMs: 60_000 });

    const first = await catalog.listProviders();
    const second = await catalog.listProviders();

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(first).toEqual([{
      id: 'vendor',
      name: 'Vendor Display',
      api: 'https://api.vendor.example/v1',
      models: [{
        id: 'vision-current',
        name: 'Vision Current',
        contextWindow: 123_000,
        maxTokens: 8_000,
        inputModalities: ['text', 'image'],
      }],
    }]);
  });

  it('keeps the last successful snapshot when refresh fails', async () => {
    let fail = false;
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error('offline');
      return new Response(JSON.stringify({ vendor: { name: 'Vendor', models: {} } }));
    });
    const catalog = new ModelsDevCatalog({ fetcher, ttlMs: 0 });
    expect(await catalog.listProviders()).toHaveLength(1);
    fail = true;
    expect(await catalog.listProviders()).toHaveLength(1);
  });

  it('does not hold up every reader while the catalog is unreachable', async () => {
    let now = 0;
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    const catalog = new ModelsDevCatalog({ fetcher, now: () => now });
    await expect(catalog.listProviders()).rejects.toThrow('offline');
    await expect(catalog.listProviders()).rejects.toThrow('offline');
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 60_000;
    await expect(catalog.listProviders()).rejects.toThrow('offline');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('treats a limit of zero as unknown', async () => {
    const body = { poe: { name: 'Poe', models: { m: { limit: { context: 0, output: 0 } } } } };
    const catalog = new ModelsDevCatalog({ fetcher: vi.fn().mockResolvedValue(new Response(JSON.stringify(body))) });
    expect((await catalog.listProviders())[0]?.models[0]).toMatchObject({ contextWindow: undefined, maxTokens: undefined });
  });
});
