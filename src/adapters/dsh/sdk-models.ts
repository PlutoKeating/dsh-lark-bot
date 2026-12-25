import type { Context } from '@deepseek-ai/cordis';
import type { LlmRuntime } from '@deepseek-ai/dsh-llm';
import type {
  LarkEndpoint,
  LarkModel,
  LarkModelsRequest,
  LarkModelsResult,
  LarkProvider,
} from './sdk-extension.js';

const PI_AI = 'llm-pi-ai';
/** One provider that does not answer must not hide the others. */
const LISTING_TIMEOUT_MS = 10_000;

/** The part of dsh's credential service used here; its package is not a dependency of the bridge. */
interface Credentials {
  resolve(reference: string): Promise<{ value: string } | undefined>;
}

/** How dsh words a key that an endpoint refuses. */
const KEY_REFUSED = 'check the API key';

/** The reason ends up in logs and chats, so an address loses the password written into it. */
function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replaceAll(/\/\/[^/@\s]+@/g, '//');
}

/** The models an endpoint advertises. Several protocols can answer with different names, so their order decides. */
async function readEndpoint(
  llm: LlmRuntime,
  { baseURL, api }: LarkEndpoint,
  auth: { provider?: string; apiKey?: string },
): Promise<string[]> {
  const protocols = api === undefined ? ['openai-completions', 'anthropic-messages', 'google-generative-ai'] : [api];
  const signal = AbortSignal.timeout(LISTING_TIMEOUT_MS);
  // Asked at the same time, so that a slow endpoint costs one timeout.
  const attempts = protocols.map((protocol) => llm.discoverModels(
    PI_AI, { ...auth, api: protocol, ...(baseURL === undefined ? {} : { baseURL }) }, signal,
  ).then((models) => ({ models: models.map(({ id }) => id) }), (error: unknown) => ({ failure: reasonOf(error) })));
  const failures: string[] = [];
  for (const attempt of attempts) {
    const outcome = await attempt;
    if ('failure' in outcome) failures.push(outcome.failure);
    else if (outcome.models.length > 0) return outcome.models;
  }
  if (failures.length < protocols.length) return [];
  if (signal.aborted) throw new Error(`no answer within ${String(LISTING_TIMEOUT_MS / 1000)} seconds`);
  // The wrong protocols fail as well; a refused key says more than their "not found".
  throw new Error(failures.find((reason) => reason.includes(KEY_REFUSED)) ?? failures[0]);
}

/** Ask dsh itself which providers work and what they offer, so that the bridge keeps no list of its own. */
export async function listModels(ctx: Context, request: LarkModelsRequest): Promise<LarkModelsResult> {
  const llm = ctx.get('llm') as LlmRuntime;
  const credentials = ctx.get('credentials') as Credentials | undefined;
  const directory = llm.listConfigurableProviders();

  const keyOf = async (reference: string | undefined) => {
    const apiKey = reference === undefined ? undefined : (await credentials?.resolve(reference))?.value;
    return apiKey ? { apiKey } : undefined;
  };
  if (request.probe) {
    const models = await readEndpoint(llm, request.probe, await keyOf(request.probe.apiKeyEnv) ?? {});
    return { providers: [{ id: '', name: '', models: models.map((id) => ({ id })) }], available: [] };
  }

  const providers = await Promise.all(llm.listProviders().map(async ({ id, name }): Promise<LarkProvider> => {
    const entry = directory.find(({ provider }) => provider === id);
    let served: LarkModel[];
    try {
      served = (await llm.listModels(id)).map((model) => ({ id: model.id }));
    } catch (error) {
      return { id, name, models: [], error: reasonOf(error) };
    }
    const custom = entry?.declared === true;
    const endpoint = { baseURL: entry?.defaultBaseURL, ...request.endpoints[id] } as LarkEndpoint;
    const auth = custom ? { provider: id } : await keyOf(endpoint.apiKeyEnv);
    if (served.length === 0 || !endpoint.baseURL || !auth) return { id, name, models: served };
    try {
      const offered = await readEndpoint(llm, endpoint, auth);
      // dsh follows DeepSeek's own list by itself, but does not say when the key is refused.
      if (entry?.declared === undefined) return { id, name, models: served };
      const more = offered
        .filter((model) => !served.some((other) => other.id === model))
        .map((model) => ({ id: model, unserved: true as const }));
      return { id, name, models: [...served, ...more] };
    } catch (error) {
      const reason = reasonOf(error);
      if (entry?.declared === undefined && !reason.includes(KEY_REFUSED)) return { id, name, models: served };
      return { id, name, models: served, error: reason };
    }
  }));
  return {
    providers,
    available: directory
      // Some routes take only a sign-in, which a key cannot replace.
      .filter(({ declared, defaultBaseURL, nativeAuth }) =>
        declared === false && defaultBaseURL !== undefined
        && (!nativeAuth || nativeAuth.env.some((name) => name.endsWith('_KEY') || !nativeAuth.oauth)))
      .map(({ provider, displayName }) => ({ id: provider, name: displayName })),
  };
}
