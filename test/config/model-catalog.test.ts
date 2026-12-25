import { describe, expect, it, vi } from 'vitest';
import { ModelsDevCatalog } from '../../src/config/model-catalog.js';

const model = (...input: string[]) => ({ modalities: { input } });

function answering(body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body)));
}

describe('ModelsDevCatalog', () => {
  it('asks the provider at the same address first, then most of the others, and never guesses from a name', async () => {
    const fetcher = answering({
      kimi: { api: 'https://api.kimi.example/coding/v1', models: { mine: model('text', 'image'), disputed: model('text', 'image') } },
      a: { models: { mine: model('text'), agreed: model('text', 'image'), disputed: model('text', 'image') } },
      b: { models: { mine: model('text'), agreed: model('text', 'image'), disputed: model('text') } },
      c: { models: { agreed: model('text'), disputed: model('text'), unknown: {} } },
    });
    const catalog = new ModelsDevCatalog({ fetcher });
    expect(await catalog.readsImages('mine', 'https://api.kimi.example/other')).toBe(true);
    expect(await catalog.readsImages('mine')).toBe(false);
    expect(await catalog.readsImages('agreed', 'https://elsewhere.example/v1')).toBe(true);
    expect(await catalog.readsImages('disputed')).toBe(false);
    expect(await catalog.readsImages('unknown')).toBe(false);
    expect(await catalog.readsImages('acme-vision-4o')).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the last answer when a refresh fails', async () => {
    const fetcher = answering({ a: { models: { m: model('image') } } });
    const catalog = new ModelsDevCatalog({ fetcher, ttlMs: 0 });
    expect(await catalog.readsImages('m')).toBe(true);
    fetcher.mockRejectedValue(new Error('offline'));
    expect(await catalog.readsImages('m')).toBe(true);
  });

  it('does not hold up every message while it is unreachable', async () => {
    let now = 0;
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    const catalog = new ModelsDevCatalog({ fetcher, now: () => now });
    expect(await catalog.readsImages('m')).toBe(false);
    expect(await catalog.readsImages('m')).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 60_000;
    await catalog.readsImages('m');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
