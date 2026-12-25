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

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The models an endpoint advertises, in the first protocol it answers. */
async function readEndpoint(
  llm: LlmRuntime,
  { baseURL, api }: LarkEndpoint,
  auth: { provider?: string; apiKey?: string },
): Promise<string[]> {
  const protocols = api === undefined ? ['openai-completions', 'anthropic-messages'] : [api];
  let failure: unknown;
  for (const protocol of protocols) {
    try {
      const models = await llm.discoverModels(
        PI_AI,
        { ...auth, api: protocol, ...(baseURL === undefined ? {} : { baseURL }) },
        AbortSignal.timeout(LISTING_TIMEOUT_MS),
      );
      return models.map(({ id }) => id);
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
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
    // dsh follows DeepSeek's own list by itself; for the others it knows what it was built or configured with.
    if (served.length === 0 || entry?.declared === undefined || !endpoint.baseURL || !auth) return { id, name, models: served };
    try {
      const offered = await readEndpoint(llm, endpoint, auth);
      const more = offered
        .filter((model) => !served.some((other) => other.id === model))
        .map((model) => ({ id: model, unserved: true as const }));
      return { id, name, models: [...served, ...more] };
    } catch (error) {
      return { id, name, models: served, error: reasonOf(error) };
    }
  }));
  return {
    providers,
    available: directory
      .filter(({ declared, defaultBaseURL }) => declared === false && defaultBaseURL !== undefined)
      .map(({ provider, displayName }) => ({ id: provider, name: displayName })),
  };
}
