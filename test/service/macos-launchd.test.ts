import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLaunchdPlist, LaunchdServiceController } from '../../src/service/macos-launchd.js';
import type { CommandRunner, ServiceSpec } from '../../src/service/types.js';

function makeSpec(): ServiceSpec {
  return {
    serviceName: 'dsh-lark-bot',
    label: 'io.dsh-lark-bot',
    profile: 'default',
    nodePath: '/usr/local/bin/node',
    cliJsPath: '/usr/local/lib/node_modules/dsh-lark-bot/dist/cli.js',
    dshBin: '/usr/local/lib/node_modules/@deepseek-ai/dsh/dist/cli.js',
    envFile: '/Users/me/.dsh-lark/service/service.env',
    logFile: '/Users/me/.dsh-lark/profiles/default/logs/bot.log',
    env: { DEEPSEEK_API_KEY: 'sk-secret', PATH: '/usr/local/bin' },
  };
}

function fakeRunner(
  handler: (command: string, args: readonly string[]) => { code: number; stdout?: string },
): { run: CommandRunner; calls: Array<{ command: string; args: string[] }> } {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: CommandRunner = async (command, args) => {
    calls.push({ command, args: [...args] });
    const result = handler(command, args);
    return { code: result.code, stdout: result.stdout ?? '', stderr: '' };
  };
  return { run, calls };
}

describe('buildLaunchdPlist', () => {
  it('renders a LaunchAgent with KeepAlive without embedding private environment', () => {
    const plist = buildLaunchdPlist(makeSpec());
    expect(plist).toContain('<key>Label</key>');
    expect(plist).toContain('<string>io.dsh-lark-bot</string>');
    expect(plist).toContain('<key>RunAtLoad</key>');
    expect(plist).toContain('<true/>');
    expect(plist).toContain('<key>KeepAlive</key>');
    expect(plist).not.toContain('<key>EnvironmentVariables</key>');
    expect(plist).not.toContain('sk-secret');
    expect(plist).toContain('<key>StandardOutPath</key>');
    expect(plist).toContain('<string>PATH=/usr/local/bin</string>\n    <string>node</string>');
    expect(plist).toContain('dsh-lark-bot/dist/cli.js');
    expect(plist).toContain('/Users/me/.dsh-lark/profiles/default/logs/bot.log');
  });

  it('escapes XML special characters', () => {
    const plist = buildLaunchdPlist(
      {
        ...makeSpec(),
        label: 'io.dsh-lark-bot.a&b',
        logFile: '/Users/me/a <b>/bot.log',
        env: { DSH_LARK_WORKSPACE: '/x & y' },
      },
    );
    expect(plist).toContain('io.dsh-lark-bot.a&amp;b');
    expect(plist).toContain('/Users/me/a &lt;b&gt;/bot.log');
    expect(plist).not.toContain('/x &amp; y');
  });
});

describe('LaunchdServiceController', () => {
  it.each(['installAndStart', 'restart'] as const)('%s loads the rewritten plist once the old agent is gone', async (action) => {
    const agentDir = await mkdtemp(join(tmpdir(), 'dsh-lark-agents-'));
    const plist = join(agentDir, 'io.dsh-lark-bot.plist');
    await writeFile(plist, '<plist/>');
    let prints = 0;
    const { run, calls } = fakeRunner((_command, args) => ({ code: args[0] === 'print' && ++prints > 1 ? 113 : 0 }));
    try {
      await new LaunchdServiceController({ runCommand: run, launchAgentDir: agentDir, uid: 501 })[action](makeSpec());
      expect(await readFile(plist, 'utf8')).toBe(buildLaunchdPlist(makeSpec()));
      expect(calls.map((call) => call.args.join(' '))).toEqual([
        'bootout gui/501/io.dsh-lark-bot',
        'print gui/501/io.dsh-lark-bot',
        'print gui/501/io.dsh-lark-bot',
        `bootstrap gui/501 ${plist}`,
      ]);
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it('reports running status parsed from launchctl print output', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'dsh-lark-agents-'));
    await writeFile(
      join(agentDir, 'io.dsh-lark-bot.plist'),
      buildLaunchdPlist(makeSpec()),
    );
    const { run } = fakeRunner((command, args) => {
      if (command === 'launchctl' && args[0] === 'print') {
        return { code: 0, stdout: 'state = running\npid = 777' };
      }
      return { code: 0 };
    });
    const controller = new LaunchdServiceController({
      runCommand: run,
      launchAgentDir: agentDir,
      uid: 501,
    });

    try {
      const status = await controller.status(makeSpec());
      expect(status.state).toBe('running');
      expect(status.pid).toBe(777);
      expect(status.autostartEnabled).toBe(true);
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it('stops by booting out the agent while keeping the plist installed', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'dsh-lark-agents-'));
    await writeFile(
      join(agentDir, 'io.dsh-lark-bot.plist'),
      buildLaunchdPlist(makeSpec()),
    );
    const { run, calls } = fakeRunner(() => ({ code: 0 }));
    const controller = new LaunchdServiceController({
      runCommand: run,
      launchAgentDir: agentDir,
      uid: 501,
    });

    try {
      await controller.stop(makeSpec());
      expect(calls.map((call) => call.args.join(' '))).toContain(
        'bootout gui/501/io.dsh-lark-bot',
      );
      await expect(
        import('node:fs/promises').then((fs) => fs.stat(join(agentDir, 'io.dsh-lark-bot.plist'))),
      ).resolves.toBeDefined();
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });
});
