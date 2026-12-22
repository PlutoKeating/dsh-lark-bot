import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SAFE_SDK_PROFILE,
  DEFAULT_SDK_PROFILE,
  ensureSdkProfile,
  patchYamlFor,
  resolveSdkLaunch,
  SDK_BUNDLES,
  sdkProfileRoot,
} from '../../../src/adapters/dsh/sdk-runtime.js';
import { parsePatch } from './patch-yaml.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-home-'));
  tempDirs.push(home);
  return home;
}

describe('patchYamlFor', () => {
  it('replaces the official server and mounts the bridge tools', () => {
    const { rows, inserted } = parsePatch(patchYamlFor());
    expect(rows.get('sdk-jsonrpc-server')?.disabled).toBe(true);
    expect(inserted.get('lark-sdk-server')).toEqual({
      id: 'lark-sdk-server',
      name: 'dsh-lark-bot/sdk-server',
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: true, startupWaitMs: 5000 },
    });
    expect(Object.fromEntries([...inserted].map(([id, row]) => [id, row.name]))).toEqual({
      'lark-sdk-server': 'dsh-lark-bot/sdk-server',
      // Regression guard (channel-skill bug): the model-invocable channel skill
      // must be mounted on the agent runtime context, not only the bridge engine.
      'lark-skill': 'dsh-lark-bot/skill',
      'lark-notify': 'dsh-lark-bot/notify',
      'lark-file': 'dsh-lark-bot/file',
      'lark-secret': 'dsh-lark-bot/secret',
      'lark-configure': 'dsh-lark-bot/configure',
      'lark-ask': 'dsh-lark-bot/ask',
      'lark-plan-approval': 'dsh-lark-bot/plan',
      'lark-approval-answerer': 'dsh-lark-bot/approval',
    });
    expect(inserted.get('lark-plan-approval')?.config).toEqual({
      endpoint: 'process.env.DSH_LARK_PLAN_URL',
      policyEndpoint: 'process.env.DSH_LARK_APPROVAL_URL',
      mode: 'process.env.DSH_LARK_PLAN_GATE',
      token: 'process.env.DSH_LARK_NOTIFY_TOKEN',
    });

    const persona = rows.get('system-prompt')?.config?.personaPrefix;
    expect(persona).toContain('use lark_request_plan_approval');
    expect(persona).toContain('The bridge policy treats one uncomposed shell call as read-only');
    expect(persona).toContain('do not try an equivalent command, tool, or path');
    expect(persona).toContain('use lark_ask_user and wait for the answer');
    expect(persona).toContain('[policy-denial layer=...]');
  });

  it.each([true, false])('disables rows an IM surface cannot show (bridgeTools: %s)', (bridgeTools) => {
    const { rows } = parsePatch(patchYamlFor({ bridgeTools }));
    for (const id of ['tool-ask-user', 'present', 'action-cards', 'schedule', 'tool-schedule', 'tool-plugin-manager']) {
      expect(rows.get(id), id).toEqual({ id, disabled: true });
    }
  });

  it('keeps the official server and no callback tools in the core-only safe overlay', () => {
    const { rows, inserted } = parsePatch(patchYamlFor({ bridgeTools: false }));
    expect(rows.has('sdk-jsonrpc-server')).toBe(false);
    // The channel skill is not a bridge callback tool, so it stays mounted in
    // the core-only safe overlay too (guardian recovery guidance).
    expect([...inserted.keys()]).toEqual(['lark-skill']);
  });

  it('gives the core-only safe overlay a persona without bridge tools', () => {
    const { rows } = parsePatch(patchYamlFor({ bridgeTools: false }));
    expect(rows.get('system-prompt')?.config?.personaPrefix)
      .toBe('You are a coding agent powered by the {{model}} model.');
  });
});

describe('resolveSdkLaunch', () => {
  it('uses the discovered bin with the SDK profile', () => {
    const launch = resolveSdkLaunch({ home: '/home/x', bin: '/home/x/bin.js' });
    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual(['/home/x/bin.js', '--profile', DEFAULT_SDK_PROFILE]);
  });

  it('honours explicit command overrides', () => {
    const launch = resolveSdkLaunch({ home: '/home/x', command: 'dsh', args: ['--profile', 'custom'] });
    expect(launch).toMatchObject({ command: 'dsh', args: ['--profile', 'custom'] });
  });
});

describe('ensureSdkProfile', () => {
  it('creates the managed profile on the official SDK composition', async () => {
    const home = await tempHome();
    const profileRoot = sdkProfileRoot(home, DEFAULT_SDK_PROFILE);
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: true });
    expect(JSON.parse(await readFile(join(profileRoot, 'package.json'), 'utf8')).dsh.profile.bundles)
      .toEqual([...SDK_BUNDLES]);
    const { rows, inserted } = parsePatch(await readFile(join(profileRoot, 'cordis.patch.yml'), 'utf8'));
    expect(inserted.has('lark-sdk-server')).toBe(true);
    expect(rows.get('settings')?.disabled).toBe(true);
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: false });
  });

  it('provisions the core-only safe profile beside the default one', async () => {
    const home = await tempHome();
    const safe = { profile: DEFAULT_SAFE_SDK_PROFILE, bridgeTools: false };
    await ensureSdkProfile({ home });
    expect(await ensureSdkProfile({ home, ...safe })).toEqual({ ok: true, created: true });
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: false });
    const patch = await readFile(join(sdkProfileRoot(home, DEFAULT_SAFE_SDK_PROFILE), 'cordis.patch.yml'), 'utf8');
    expect([...parsePatch(patch).inserted.keys()]).toEqual(['lark-skill']);
  });

  it('follows model settings the user changes in another profile', async () => {
    const home = await tempHome();
    const userProfile = join(home, '.dsh', 'profiles', 'web');
    const profileRoot = sdkProfileRoot(home, DEFAULT_SDK_PROFILE);
    await ensureSdkProfile({ home });
    await mkdir(userProfile, { recursive: true });
    await writeFile(
      join(userProfile, 'cordis.patch.yml'),
      '- id: agent-default-model\n  config: { provider: gateway, model: model-a }\n',
    );
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: true });
    const { rows } = parsePatch(await readFile(join(profileRoot, 'cordis.patch.yml'), 'utf8'));
    expect(rows.get('agent-default-model')?.config).toEqual({ provider: 'gateway', model: 'model-a' });
  });

  it('reports a dsh configuration it cannot read as a failed result', async () => {
    const home = await tempHome();
    const settings = join(home, '.dsh', 'settings.yaml');
    await mkdir(join(home, '.dsh'), { recursive: true });
    await writeFile(settings, 'llm-pi-ai: [unclosed\n');
    let thrown: unknown;
    const result = await Promise.resolve().then(() => ensureSdkProfile({ home })).catch((error: unknown) => {
      thrown = error;
      return undefined;
    });
    expect(thrown).toBeUndefined();
    expect(result).toMatchObject({ ok: false, created: false, error: expect.stringContaining(settings) });
  });
});
