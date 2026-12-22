import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRuntimeEnv } from '../../src/config/env.js';
import {
  installGuardian,
  launchdPlist,
  readGuardianUnit,
  resolveGuardianCliEntry,
  stableGuardianServicePath,
  systemdUnit,
  windowsStartupCmd,
} from '../../src/guardian/install.js';
import { loadGuardianState, newGuardianState } from '../../src/guardian/state.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('guardian service units', () => {
  it('renders a systemd user unit', () => {
    const unit = systemdUnit('/usr/bin/node', '/home/u/dsh-lark-bot/dist/cli.js', {
      DSH_LARK_GUARDIAN_DISABLED: '0',
    });
    expect(unit).toContain('ExecStart=/usr/bin/node /home/u/dsh-lark-bot/dist/cli.js guardian run');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).toContain('Environment=PATH=/usr/bin');
  });

  it('removes transient npm/npx bins from the resident service PATH', () => {
    const path = stableGuardianServicePath(
      '/opt/node/bin/node',
      [
        '/tmp/guardian/update-worker/npm-cache/request/_npx/hash/node_modules/.bin',
        '/workspace/node_modules/.bin',
        '/opt/node/bin',
        '/home/user/.local/bin',
        '/usr/bin',
        '/home/user/.local/bin',
      ].join(':'),
    );

    expect(path).toBe('/opt/node/bin:/home/user/.local/bin:/usr/bin');
    expect(path).not.toContain('_npx');
    expect(path).not.toContain('node_modules/.bin');
  });

  it('renders a launchd plist and a Windows startup script', () => {
    const plist = launchdPlist('/usr/local/bin/node', '/app/dist/cli.js');
    expect(plist).toContain('<key>Label</key><string>io.dsh-lark.dsh-lark-guardian</string>');
    expect(plist).toContain('<string>guardian</string>');
    expect(plist).toContain('<key>KeepAlive</key><true/>');

    const cmd = windowsStartupCmd('node.exe', 'C:\\app\\dist\\cli.js');
    expect(cmd).toContain('start "" /b "node.exe" "C:\\app\\dist\\cli.js" guardian run');
  });

  it('keeps a user name outside ASCII out of the Windows startup script', () => {
    const cmd = windowsStartupCmd(
      'C:\\Users\\测试\\node\\node.exe', 'c:\\users\\测试\\.dsh\\cli.js', 'C:\\Users\\测试',
    );
    expect(cmd).toContain('"%USERPROFILE%\\node\\node.exe" "%USERPROFILE%\\.dsh\\cli.js"');
    expect(Buffer.from(cmd).every((byte) => byte < 128)).toBe(true);
  });

  it('persists the profile mapping without touching the service manager (dry run)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-install-dry-'));
    tempDirs.push(dir);
    const env = loadRuntimeEnv({ DSH_LARK_HOME: dir });
    const result = await installGuardian({
      env,
      dshProfile: 'dsh-lark',
      bridgeProfile: 'default',
      rootOverride: dir,
      dryRun: true,
    });
    expect(result.ok).toBe(true);
    const state = await loadGuardianState(
      join(dir, '.dsh-lark', 'guardian.json'),
      newGuardianState({}),
    );
    expect(state.dshProfile).toBe('dsh-lark');
    expect(state.safeProfile).toBe('dsh-lark-safe');
  });

  it('prefers the profile-installed package for the service CLI entry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-install-entry-'));
    tempDirs.push(dir);
    const dshHome = join(dir, '.dsh');
    const cliPath = join(
      dshHome,
      'profiles',
      'dsh-lark',
      'node_modules',
      'dsh-lark-bot',
      'dist',
      'cli.js',
    );
    process.env.DSH_HOME = dshHome;
    try {
      await mkdir(join(cliPath, '..'), { recursive: true });
      await writeFile(cliPath, '// placeholder\n', 'utf8');
      expect(resolveGuardianCliEntry('dsh-lark', dir)).toBe(cliPath);

      // Without a profile package the running package is used as fallback.
      const other = await mkdtemp(join(tmpdir(), 'dsh-install-entry-empty-'));
      tempDirs.push(other);
      process.env.DSH_HOME = join(other, '.dsh');
      expect(resolveGuardianCliEntry('dsh-lark', other)).toContain('dist/cli.js');
    } finally {
      delete process.env.DSH_HOME;
    }
  });

  it('writes and removes the systemd unit on Linux', async () => {
    if (process.platform !== 'linux') return;
    const dir = await mkdtemp(join(tmpdir(), 'dsh-install-linux-'));
    tempDirs.push(dir);
    const env = loadRuntimeEnv({ DSH_LARK_HOME: dir });
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const result = await installGuardian({
      env,
      dshProfile: 'demo',
      rootOverride: dir,
      run,
    });
    expect(result.ok).toBe(true);
    const unit = await readGuardianUnit('linux', dir);
    expect(unit).toContain('guardian run');
    expect(run).toHaveBeenCalledWith('systemctl', expect.arrayContaining(['--user', 'enable']));
    const { uninstallGuardian } = await import('../../src/guardian/install.js');
    const removed = await uninstallGuardian({ env, rootOverride: dir, run });
    expect(removed.ok).toBe(true);
    expect(await readGuardianUnit('linux', dir)).toBeUndefined();
  });
});
