import { describe, expect, it, vi } from 'vitest';
import { listModels } from '../../../src/adapters/dsh/sdk-models.js';

type Answer = string[] | Error;

/** dsh with one provider, whose endpoint answers each protocol as given. */
function dsh(entry: { id: string; declared?: boolean; served: string[] }, answers: Record<string, Answer>) {
  const { id, declared, served } = entry;
  const llm = {
    listConfigurableProviders: () => [{ provider: id, displayName: id, ...(declared === undefined ? {} : { declared }), defaultBaseURL: 'https://p.example' }],
    listProviders: () => [{ id, name: id }],
    listModels: async () => served.map((model) => ({ id: model })),
    discoverModels: vi.fn(async (_adapter: string, { api }: { api: string }) => {
      const answer = answers[api] ?? new Error('answered 404');
      if (answer instanceof Error) throw answer;
      // The preferred protocol is the slow one.
      if (api === 'openai-completions') await new Promise((resolve) => { setTimeout(resolve, 5); });
      return answer.map((model) => ({ id: model }));
    }),
  };
  const services: Record<string, unknown> = { llm, credentials: { resolve: async () => ({ value: 'key' }) } };
  return async (api?: string) => (await listModels(
    { get: (name: string) => services[name] } as never,
    { endpoints: { [id]: { apiKeyEnv: 'KEY', ...(api === undefined ? {} : { api }) } } },
  )).providers[0]!;
}

const refused = new Error('https://p.example/models answered 401; check the API key');

describe('listModels', () => {
  it('prefers one protocol over a faster one that answers with other names or nothing', async () => {
    const shipped = { id: 'router', declared: false, served: ['a'] };
    expect((await dsh(shipped, { 'openai-completions': ['a', 'b'], 'anthropic-messages': ['vendor/a'] })()).models)
      .toEqual([{ id: 'a' }, { id: 'b', unserved: true }]);
    expect((await dsh(shipped, { 'openai-completions': refused, 'anthropic-messages': [], 'google-generative-ai': ['c'] })()).models)
      .toEqual([{ id: 'a' }, { id: 'c', unserved: true }]);
  });

  it('reports a refused key rather than the wrong protocols, without a password from the address', async () => {
    const shipped = { id: 'router', declared: false, served: ['a'] };
    expect((await dsh(shipped, { 'anthropic-messages': refused })()).error).toBe(refused.message);
    expect((await dsh(shipped, { 'openai-completions': new Error('https://u:secret@p.example failed') })()).error).toBe('https://p.example failed');
  });

  it('leaves the DeepSeek list to dsh and adds only that the key is refused', async () => {
    const deepseek = { id: 'deepseek-official', served: ['a'] };
    const api = 'openai-completions';
    expect(await dsh(deepseek, { [api]: ['a', 'b'] })(api)).toEqual({ id: deepseek.id, name: deepseek.id, models: [{ id: 'a' }] });
    expect((await dsh(deepseek, { [api]: refused })(api)).error).toContain('check the API key');
    expect((await dsh(deepseek, { [api]: new Error('answered 500') })(api)).error).toBeUndefined();
  });
});
