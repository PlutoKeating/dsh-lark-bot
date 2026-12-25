import { homedir } from 'node:os';
import type { RuntimeEnv } from '../config/env.js';
import { DshProviderManager, type DshModelSelection } from '../config/dsh-config.js';
import { resolveDshHome } from '../config/dsh-runtime.js';
import { DshSettingsStore } from '../config/dsh-settings-store.js';
import { readUserPlugins } from '../config/dsh-user-plugins.js';
import { SdkDshAdapter } from './dsh/sdk-adapter.js';
import { ensureSdkProfile, resolveSdkLaunch } from './dsh/sdk-runtime.js';
import { resolveModelChoice } from './model-choice.js';
import type { AgentAdapter } from './types.js';

export interface AdapterPreferences {
  stopGraceMs: number | undefined;
  model: string | undefined;
}

type AdapterRouteSource = Pick<
  DshProviderManager,
  'defaultModelSelection' | 'resolveModelRoute'
>;

/** Resolve the startup route before provisioning the managed runtime. */
export async function resolveAdapterRoute(
  input: { provider: string | undefined; model: string | undefined },
  source: Pick<AdapterRouteSource, 'defaultModelSelection'> &
    Partial<Pick<AdapterRouteSource, 'resolveModelRoute'>>,
): Promise<DshModelSelection | undefined> {
  const provider = input.provider?.trim() || undefined;
  const model = input.model?.trim() || undefined;
  if (provider && model) return { provider, model };
  if (model && source.resolveModelRoute) {
    const resolved = await source.resolveModelRoute(model);
    if (resolved) return resolved;
  }
  const fallback = await source.defaultModelSelection();
  if (!provider && !model) return fallback;
  if (provider && !model && fallback?.provider === provider) {
    return { provider, model: fallback.model };
  }
  if (!provider && model && fallback?.model === model) {
    return { provider: fallback.provider, model };
  }
  return undefined;
}

/** Build the adapter that runs tasks on the official `@deepseek-ai/dsh-sdk-client` runtime. */
export async function buildAgentAdapter(
  env: RuntimeEnv,
  preferences: AdapterPreferences = { stopGraceMs: undefined, model: undefined },
): Promise<AgentAdapter> {
  // A blank `preferences.model` (the fresh-install default) must be treated as
  // unset so it falls back to `env.model` (DSH_LARK_MODEL) instead of producing
  // an empty AgentOptions.model that fails startup (issue #112 Bug C).
  const configuredModel = resolveModelChoice(preferences.model, env.model);
  const config = new DshProviderManager({ env: process.env });
  const route = await resolveAdapterRoute(
    { provider: env.provider, model: configuredModel },
    { defaultModelSelection: () => config.defaultModelSelection(), resolveModelRoute: (model) => config.routeOf(model) },
  );
  if (!route) {
    throw new Error(
      'The dsh runtime requires a provider/model route. Set DSH_LARK_PROVIDER and ' +
        'DSH_LARK_MODEL, or configure object-form dsh agent-default-model { provider, model }.',
    );
  }
  const runtimeOptions = {
    home: homedir(),
    env: process.env,
    ...(env.dshExplicit ? { command: env.dshCommand, args: env.dshArgs } : {}),
  };
  const prepare = async (): Promise<void> => {
    const ensured = await ensureSdkProfile(runtimeOptions);
    if (!ensured.ok) throw new Error(`SDK runtime profile setup failed: ${ensured.error}`);
  };
  await prepare();
  const dshHome = resolveDshHome(homedir(), process.env);
  const settings = new DshSettingsStore(dshHome);
  return new SdkDshAdapter({
    launch: resolveSdkLaunch(runtimeOptions),
    revision: () => `${settings.revision()}${JSON.stringify(readUserPlugins(dshHome))}`,
    prepare,
    provider: route.provider,
    model: route.model,
    ...(env.maxTokens === undefined ? {} : { maxTokens: env.maxTokens }),
  });
}
