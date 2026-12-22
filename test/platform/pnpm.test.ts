import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_PNPM_VERSION, ensurePnpm } from '../../src/platform/pnpm.js';

const executable = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

describe('ensurePnpm', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-lark-pnpm-'));
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it('keeps the environment when PATH already has pnpm', async () => {
    await writeFile(join(root, executable), '');
    const env = { PATH: root };
    const installFn = vi.fn();
    expect(await ensurePnpm(env, { larkHome: root, installFn })).toBe(env);
    expect(installFn).not.toHaveBeenCalled();
  });

  it('installs a private copy once and puts it first on PATH', async () => {
    const env = { PATH: join(root, 'empty') };
    const binDir = join(root, 'tools', 'node_modules', '.bin');
    const installFn = vi.fn(async () => {
      await mkdir(binDir, { recursive: true });
      await writeFile(join(binDir, executable), '');
    });
    const first = await ensurePnpm(env, { larkHome: root, installFn });
    const second = await ensurePnpm(env, { larkHome: root, installFn });
    expect(first.PATH).toBe(`${binDir}${delimiter}${env.PATH}`);
    expect(second.PATH).toBe(first.PATH);
    expect(installFn).toHaveBeenCalledTimes(1);
    expect(installFn).toHaveBeenCalledWith(
      join(root, 'tools'),
      `pnpm@${BUNDLED_PNPM_VERSION}`,
      env,
    );
  });

  it('extends the Windows-style Path variable instead of adding a second one', async () => {
    const result = await ensurePnpm(
      { Path: 'C:\\Windows' },
      { larkHome: root, installFn: async () => undefined },
    );
    expect(Object.keys(result)).toEqual(['Path']);
  });
});
