import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodeLaunchCommand, sanitizeServicePath } from '../../src/platform/path.js';

describe('sanitizeServicePath', () => {
  it('prepends the node bin dir and drops transient npm/npx bins', () => {
    const path = sanitizeServicePath('/opt/node/bin/node', [
      '/tmp/guardian/update-worker/npm-cache/request/_npx/hash/node_modules/.bin',
      '/workspace/node_modules/.bin',
      '/opt/node/bin',
      '/home/user/.local/bin',
      '/usr/bin',
      '/home/user/.local/bin',
    ].join(':'));

    expect(path).toBe('/opt/node/bin:/home/user/.local/bin:/usr/bin');
    expect(path).not.toContain('_npx');
    expect(path).not.toContain('node_modules/.bin');
  });

  it('leaves a clean path intact (only the bin dir is prepended)', () => {
    expect(sanitizeServicePath('/usr/local/bin/node', '/usr/local/bin:/usr/bin')).toBe(
      '/usr/local/bin:/usr/bin',
    );
  });

  it('defaults to process.env.PATH when no inherited path is given', () => {
    const previous = process.env.PATH;
    process.env.PATH = '/custom/bin:/usr/bin';
    try {
      expect(sanitizeServicePath('/opt/node/bin/node')).toBe('/opt/node/bin:/custom/bin:/usr/bin');
    } finally {
      process.env.PATH = previous;
    }
  });
});

describe.skipIf(process.platform === 'win32')('nodeLaunchCommand', () => {
  it('starts the installing Node, and the next one on PATH once that is gone', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-node-'));
    const fakeNode = async (version: string): Promise<string> => {
      const bin = join(root, version, 'bin');
      await mkdir(bin, { recursive: true });
      await writeFile(join(bin, 'node'), `#!/bin/sh\necho ${version} "$1"\n`);
      await chmod(join(bin, 'node'), 0o755);
      return bin;
    };
    try {
      const old = await fakeNode('old');
      const current = await fakeNode('current');
      const [command = '', ...args] = nodeLaunchCommand(join(old, 'node'), `${current}:/usr/bin:/bin`);
      const start = (): string => execFileSync(command, [...args, 'cli.js'], { encoding: 'utf8' }).trim();
      expect(start()).toBe('old cli.js');
      await rm(join(root, 'old'), { recursive: true });
      expect(start()).toBe('current cli.js');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
