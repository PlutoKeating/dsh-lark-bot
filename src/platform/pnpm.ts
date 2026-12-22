import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { spawn } from 'cross-spawn';
import { defaultHome } from '../config/app-paths.js';

/** pnpm release fetched when the machine has none; matches this repo's own toolchain. */
export const BUNDLED_PNPM_VERSION = '10.33.0';

export interface EnsurePnpmOptions {
  /** Bot home that holds the private copy (tests; default `~/.dsh-lark`). */
  larkHome?: string;
  /** Injectable installer (tests). */
  installFn?: (prefix: string, spec: string, env: NodeJS.ProcessEnv) => Promise<void>;
}

/** Windows environments usually spell the variable `Path`. */
function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
}

function hasPnpm(dirs: readonly string[]): boolean {
  const names = process.platform === 'win32' ? ['pnpm.cmd', 'pnpm.exe'] : ['pnpm'];
  return dirs.some((dir) => dir !== '' && names.some((name) => existsSync(join(dir, name))));
}

/**
 * Environment in which `dsh plugin add` can find `pnpm`.
 *
 * dsh runs a bare `pnpm` from PATH and ships none, while Node only brings npm.
 * When PATH has no pnpm, npm installs a pinned copy under the bot's own home
 * and only the returned environment points at it; the user's global tools and
 * shell configuration stay untouched.
 */
export async function ensurePnpm(
  env: NodeJS.ProcessEnv,
  options: EnsurePnpmOptions = {},
): Promise<NodeJS.ProcessEnv> {
  const key = pathKey(env);
  const current = env[key] ?? '';
  if (hasPnpm(current.split(delimiter))) return env;

  const prefix = join(options.larkHome ?? defaultHome(), 'tools');
  const binDir = join(prefix, 'node_modules', '.bin');
  if (!hasPnpm([binDir])) {
    process.stdout.write(
      `本机没有 pnpm（dsh 安装插件需要它），正在准备一份供本插件使用：${prefix}\n` +
        `pnpm not found (dsh needs it to install plugins); preparing a private copy in ${prefix}\n`,
    );
    await mkdir(prefix, { recursive: true });
    await (options.installFn ?? npmInstall)(prefix, `pnpm@${BUNDLED_PNPM_VERSION}`, env);
  }
  return { ...env, [key]: current ? `${binDir}${delimiter}${current}` : binDir };
}

function npmInstall(prefix: string, spec: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'npm',
      ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--loglevel=error', spec],
      { stdio: 'inherit', env, cwd: prefix },
    );
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else {
        reject(
          new Error(
            `准备 pnpm 失败（npm 退出码 ${String(code)}）。请检查网络后重试，或先运行 npm install -g pnpm。\n` +
              `Could not prepare pnpm (npm exit code ${String(code)}). Check the network and retry, or run npm install -g pnpm first.`,
          ),
        );
      }
    });
  });
}
