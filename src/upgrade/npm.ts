import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { captureOutput } from '../guardian/process.js';
import { fetchNpmLatestVersionOnce, OFFICIAL_REGISTRY, parseVersion, registryOverride } from './versions.js';

/** Node refuses to spawn npm's `.cmd` shims, so on Windows run the scripts behind them. */
export function npmCommand(
  tool: 'npm' | 'npx',
  platform: NodeJS.Platform = process.platform,
  nodeBin: string = process.execPath,
): { command: string; prefix: string[] } {
  return platform === 'win32'
    ? { command: nodeBin, prefix: [join(dirname(nodeBin), 'node_modules', 'npm', 'bin', `${tool}-cli.js`)] }
    : { command: tool, prefix: [] };
}

/**
 * Settings for npm and for the pnpm it leads to, which reads `npm_config_*` up
 * to version 10 and `pnpm_config_*` since. Unlike `HTTPS_PROXY`, these do not
 * reach the Feishu connection of a bot restarted from this environment.
 */
function packageManagerEnv(settings: Record<string, string>): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(settings).flatMap(([key, value]) =>
    [[`npm_config_${key}`, value], [`pnpm_config_${key}`, value]]));
}

export interface NpmRoute {
  registryArgs: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Ways to reach a package, best first: the user's own npm configuration, the
 * official registry for a mirror that is down or behind, and once more without
 * the proxy remembered from installation, which may no longer be running.
 */
export function npmRoutes(env: NodeJS.ProcessEnv = process.env): NpmRoute[] {
  const override = registryOverride(env);
  const proxy = env.DSH_LARK_UPGRADE_PROXY;
  const proxied = proxy ? { ...env, ...packageManagerEnv({ https_proxy: proxy, proxy }) } : env;
  const route = (registry: string | undefined, base: NodeJS.ProcessEnv): NpmRoute => registry
    ? { registryArgs: ['--registry', registry], env: { ...base, ...packageManagerEnv({ registry }) } }
    : { registryArgs: [], env: base };
  return [
    route(override, proxied),
    route(override ?? OFFICIAL_REGISTRY, proxied),
    route(override, env),
  ];
}

/** The latest version, asking npm itself when the official registry does not answer directly. */
export async function latestPublishedVersion(
  packageName: string,
  probe: (packageName: string) => Promise<string | undefined> = fetchNpmLatestVersionOnce,
  run: typeof captureOutput = captureOutput,
): Promise<string | undefined> {
  const direct = await probe(packageName);
  if (direct !== undefined) return direct;
  const { command, prefix } = npmCommand('npm');
  const { registryArgs, env } = npmRoutes()[0]!;
  const result = await run(
    command,
    [...prefix, 'view', `${packageName}@latest`, 'version', ...registryArgs],
    30_000,
    { cwd: homedir(), env },
  );
  const version = result.stdout.trim();
  return result.code === 0 && parseVersion(version) ? version : undefined;
}
