import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

export interface DshRuntimeSpec {
  command: string;
  args: string[];
  bin?: string;
}

const DS_HARNESS_RELATIVE = join('@deepseek-ai', 'dsh', 'lib', 'bin.js');

export function resolveDshHome(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env.DSH_HOME?.trim() || join(home, '.dsh');
}

function firstExisting(...paths: string[]): string | undefined {
  return paths.find((path) => existsSync(path));
}

function children(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(root, entry.name));
  } catch {
    return [];
  }
}

/**
 * A globally installed dsh found through PATH: npm links `dsh` to the package's
 * `lib/bin.js` on POSIX and writes `dsh.cmd` beside `node_modules` on Windows.
 */
function globalDshBin(env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    if (existsSync(join(dir, 'dsh.cmd'))) {
      const bin = join(dir, 'node_modules', DS_HARNESS_RELATIVE);
      if (existsSync(bin)) return bin;
    }
    const link = join(dir, 'dsh');
    if (!existsSync(link)) continue;
    const target = realpathSync(link);
    if (target.endsWith('.js')) return target;
    const bin = join(dirname(dir), 'lib', 'node_modules', DS_HARNESS_RELATIVE);
    if (existsSync(bin)) return bin;
  }
  return undefined;
}

export function discoverDshBin(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const dshHome = resolveDshHome(home, env);

  const candidates = [
    join(dshHome, 'profiles', 'node_modules', DS_HARNESS_RELATIVE),
    // Multi-bot instances use an isolated DSH_HOME for settings, credentials
    // and runtime profiles while reusing the user's canonical dsh CLI.
    join(home, '.dsh', 'profiles', 'node_modules', DS_HARNESS_RELATIVE),
    join(home, '.npm', '_npx', 'node_modules', DS_HARNESS_RELATIVE),
    join(home, '.cache', 'pnpm', 'dlx', 'node_modules', DS_HARNESS_RELATIVE),
    join(home, '.local', 'share', 'pnpm', 'node_modules', DS_HARNESS_RELATIVE),
  ];

  const direct = firstExisting(...candidates) ?? globalDshBin(env);
  if (direct) return direct;

  for (const root of [join(home, '.npm', '_npx'), join(home, '.cache', 'pnpm', 'dlx')]) {
    for (const child of children(root)) {
      const path = join(child, 'node_modules', DS_HARNESS_RELATIVE);
      if (existsSync(path)) return path;
    }
  }

  return undefined;
}

export function resolveDshRuntime(
  input: {
    command?: string;
    args?: string[];
    home: string;
    env?: NodeJS.ProcessEnv;
  },
): DshRuntimeSpec {
  if (input.command || input.args) {
    return {
      command: input.command ?? 'node',
      args: input.args ?? ['--profile', 'headless'],
    };
  }

  const bin = discoverDshBin(input.home, input.env);
  if (bin) {
    return {
      command: 'node',
      args: [bin, '--profile', 'headless'],
      bin,
    };
  }

  return {
    command: 'dsh',
    args: ['--profile', 'headless'],
  };
}
