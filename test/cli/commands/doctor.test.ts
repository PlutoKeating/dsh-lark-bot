import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../../src/adapters/types.js';
import { runDoctor as runDoctorCommand, type DoctorOptions } from '../../../src/cli/commands/doctor.js';
import { ConfigStore } from '../../../src/config/profile-store.js';
import { WorkspaceStore } from '../../../src/workspace/store.js';
import { guardianServiceFilePath } from '../../../src/guardian/install.js';

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.DSH_LARK_HOME;
  delete process.env.DSH_LARK_DSH_COMMAND;
  delete process.env.DSH_LARK_DSH_ARGS;
  delete process.env.DSH_LARK_UPGRADE_CHECK;
  delete process.env.DSH_LARK_GROUP_NO_AT;
  delete process.env.DSH_HOME;
  process.exitCode = 0;
});

const runDoctor = (options: DoctorOptions): Promise<void> => runDoctorCommand({
  buildAdapterFn: async () => ({
    checkAvailability: async () => ({ ok: true, error: undefined, version: 'test' }),
  }) as unknown as AgentAdapter,
  describePluginsFn: async () => ['plugin: ok example-plugin@1.0.0'],
  ...options,
});

describe('runDoctor', () => {
  it('reports an existing profile and local dsh availability', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '0';
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', {
      tenant: 'feishu',
      appId: 'cli_test',
      appSecret: 'secret',
      workspace: join(root, 'workspace'),
    });

    const outputChunks: string[] = [];
    try {
      await runDoctor({ version: 'test', output: (text) => outputChunks.push(text) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }

    const output = outputChunks.join('');
    expect(output).toContain('config: ok');
    expect(output).toContain('app_secret=present');
    expect(output).toContain('dsh: ok');
    expect(output).toContain('plugin: ok example-plugin@1.0.0');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('marks missing profiles as a critical diagnostic', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-empty-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '0';
    const outputChunks: string[] = [];

    try {
      await runDoctor({ version: 'test', output: (text) => outputChunks.push(text) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }

    expect(process.exitCode).toBe(1);
  });

  it('reports an update reminder when a newer version is available', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-upgrade-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '1';
    const probe = vi.fn().mockResolvedValue('9.9.9');
    const outputChunks: string[] = [];
    try {
      await runDoctor({
        version: '0.13.1',
        output: (text) => outputChunks.push(text),
        probeLatestFn: probe,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    const output = outputChunks.join('');
    expect(output).toContain('upgrade: 有新版本 9.9.9（当前 0.13.1）');
    expect(output).toContain('dsh-lark-bot@latest upgrade');
    expect(probe).toHaveBeenCalledWith('dsh-lark-bot');
  });

  it('skips the update reminder when disabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-no-upgrade-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '0';
    const probe = vi.fn().mockResolvedValue('9.9.9');
    const outputChunks: string[] = [];
    try {
      await runDoctor({
        version: '0.13.1',
        output: (text) => outputChunks.push(text),
        probeLatestFn: probe,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(outputChunks.join('')).not.toContain('upgrade:');
    expect(probe).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')(
    'warns when the guardian unit points into the npm cache',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-guardian-'));
      process.env.DSH_LARK_HOME = root;
      process.env.DSH_LARK_DSH_COMMAND = 'node';
      process.env.DSH_LARK_UPGRADE_CHECK = '0';
      const unitPath = guardianServiceFilePath(process.platform, root);
      await mkdir(dirname(unitPath), { recursive: true });
      await writeFile(
        unitPath,
        'ExecStart=/usr/bin/node /home/u/.npm/_npx/abc/node_modules/dsh-lark-bot/dist/cli.js guardian run\n',
        'utf8',
      );
      const outputChunks: string[] = [];
      try {
        await runDoctor({
          version: '0.13.1',
          output: (text) => outputChunks.push(text),
          guardianRoot: root,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
      expect(outputChunks.join('')).toContain('guardian: ⚠️ 服务单元指向 npx 缓存路径');
    },
  );

  it('surfaces a pending restart after an upgrade', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-restart-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '0';
    await writeFile(
      join(root, 'upgrade-state.json'),
      JSON.stringify({
        schemaVersion: 1,
        lastUpgrade: {
          at: '2026-08-17T00:00:00.000Z',
          fromVersion: '0.13.0',
          toVersion: '0.13.1',
          profile: 'dsh-lark',
          packageSpec: 'dsh-lark-bot@0.13.1',
          guardianInstalled: true,
          pendingRestart: true,
        },
      }),
      'utf8',
    );
    const outputChunks: string[] = [];
    try {
      await runDoctor({ version: '0.13.1', output: (text) => outputChunks.push(text) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(outputChunks.join('')).toContain('upgrade: 上次升级未自动重启');
  });

  it('reports whether groups are heard without a mention once a project has one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lark-doctor-group-'));
    process.env.DSH_LARK_HOME = root;
    process.env.DSH_LARK_DSH_COMMAND = 'node';
    process.env.DSH_LARK_UPGRADE_CHECK = '0';
    const store = new ConfigStore(join(root, 'config.json'));
    await store.load();
    await store.saveProfile('default', { tenant: 'feishu', appId: 'cli_test', appSecret: 'secret', workspace: root });
    const missingPermissionsFn = vi.fn().mockResolvedValue(['im:message.group_msg']);
    const report = async (): Promise<string> => {
      const output: string[] = [];
      await runDoctor({ version: 'test', output: (text) => output.push(text), missingPermissionsFn });
      return output.join('');
    };
    try {
      expect(await report()).not.toContain('app_permissions');
      const workspaces = new WorkspaceStore(join(root, 'profiles', 'default', 'workspaces.json'));
      workspaces.bindProject({ chatId: 'oc_group', name: 'shop', cwd: root, members: ['ou'], lastOpened: 1 });
      await workspaces.flush();
      expect(await report()).toContain('app_permissions: missing im:message.group_msg');
      missingPermissionsFn.mockRejectedValue(new Error('offline'));
      expect(await report()).toContain('app_permissions: unknown (offline)');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
