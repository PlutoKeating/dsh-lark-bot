import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SAFE_SDK_PROFILE,
  DEFAULT_SDK_PROFILE,
  ensureSdkProfile,
  SDK_BUNDLES,
  sdkProfileRoot,
} from '../../src/adapters/dsh/sdk-runtime.js';
import { readUserPlugins } from '../../src/config/dsh-user-plugins.js';
import { parsePatch } from '../adapters/dsh/patch-yaml.js';

let home: string;
let dshHome: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-user-plugins-'));
  dshHome = join(home, '.dsh');
});

afterEach(() => rm(home, { recursive: true, force: true }));

interface ProfileInput {
  bundles?: string[];
  dependencies?: string[];
  version?: string;
  patch?: string;
  exemptions?: Record<string, string[]>;
  modified?: number;
}

async function profile(name: string, input: ProfileInput): Promise<string> {
  const root = join(dshHome, 'profiles', name);
  const dependencies = input.dependencies ?? input.bundles ?? [];
  for (const plugin of dependencies) {
    const directory = join(root, 'node_modules', plugin);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify({
      name: plugin, version: input.version ?? '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
    }));
    await writeFile(join(directory, 'cordis.patch.yml'), `- insert:\n    - { id: ${plugin}-row, name: ./index.js }\n`);
  }
  await mkdir(root, { recursive: true });
  const manifest = join(root, 'package.json');
  await writeFile(manifest, JSON.stringify({
    dependencies: Object.fromEntries(dependencies.map((plugin) => [plugin, '^1.0.0'])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', ...(input.bundles ?? [])] } },
  }));
  if (input.modified !== undefined) await utimes(manifest, input.modified, input.modified);
  if (input.patch !== undefined) await writeFile(join(root, 'cordis.patch.yml'), input.patch);
  if (input.exemptions) await writeFile(join(root, 'compatibility.json'), JSON.stringify(input.exemptions));
  return root;
}

const names = () => readUserPlugins(dshHome).plugins.map(({ name }) => name);

describe('readUserPlugins', () => {
  it('finds nothing in a fresh dsh home', () => {
    expect(readUserPlugins(dshHome)).toEqual({ plugins: [], rows: '', exemptions: {} });
  });

  it('takes enabled plugins only: no dsh parts, no bridge, no disabled or managed ones', async () => {
    await profile('web', { bundles: ['alpha', 'dsh-lark-bot'], dependencies: ['alpha', 'dsh-lark-bot', 'switched-off'] });
    await profile(DEFAULT_SDK_PROFILE, { bundles: ['generated'] });
    expect(names()).toEqual(['alpha']);
  });

  it('prefers the profile the user changed last', async () => {
    await profile('new', { bundles: ['alpha'], version: '2.0.0', modified: 2_000 });
    await profile('old', { bundles: ['alpha', 'beta'], modified: 1_000 });
    expect(readUserPlugins(dshHome).plugins.map(({ name, version, profile: from }) => [name, version, from]))
      .toEqual([['alpha', '2.0.0', 'new'], ['beta', '1.0.0', 'old']]);
  });

  it('carries the settings of plugin rows and MCP servers, and nothing about other rows', async () => {
    await profile('web', {
      bundles: ['alpha'],
      patch: [
        '- { id: alpha-row, disabled: true }',
        '- { id: ui-theme, config: { fontSize: 14 } }',
        '- id: mcp-manager',
        '  config:',
        '    servers:',
        '      docs: { command: docs-mcp, env: { TOKEN: !!js process.env.DOCS_TOKEN } }',
      ].join('\n'),
    });
    const { rows } = readUserPlugins(dshHome);
    expect([...parsePatch(rows).rows.keys()].sort()).toEqual(['alpha-row', 'mcp-manager']);
    expect(rows).toMatch(/TOKEN: !!js process\.env\.DOCS_TOKEN/u);
  });
});

describe('ensureSdkProfile with user plugins', () => {
  const root = (name: string) => sdkProfileRoot(home, name);
  const bundles = async (name: string) =>
    (JSON.parse(await readFile(join(root(name), 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } };
    }).dsh.profile.bundles;

  it('loads them in the agent runtime with the granted exemptions', async () => {
    const web = await profile('web', {
      bundles: ['alpha'],
      exemptions: { 'alpha@1.0.0': ['0.3.0'], 'alphabet@1.0.0': ['0.3.0'] },
    });
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: true });
    expect(await bundles(DEFAULT_SDK_PROFILE)).toEqual([...SDK_BUNDLES, 'alpha']);
    expect(await realpath(join(root(DEFAULT_SDK_PROFILE), 'node_modules', 'alpha')))
      .toBe(await realpath(join(web, 'node_modules', 'alpha')));
    expect(JSON.parse(await readFile(join(root(DEFAULT_SDK_PROFILE), 'compatibility.json'), 'utf8')))
      .toEqual({ 'alpha@1.0.0': ['0.3.0'] });
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: false });
  });

  it('drops a plugin the user removed and leaves its files alone', async () => {
    const web = await profile('web', { bundles: ['alpha'] });
    await ensureSdkProfile({ home });
    await profile('web', { bundles: [], dependencies: ['alpha'] });
    expect(await ensureSdkProfile({ home })).toEqual({ ok: true, created: true });
    expect(await bundles(DEFAULT_SDK_PROFILE)).toEqual([...SDK_BUNDLES]);
    expect(await readFile(join(web, 'node_modules', 'alpha', 'package.json'), 'utf8')).toContain('alpha');
  });

  it('keeps the recovery profile free of user plugins', async () => {
    await profile('web', { bundles: ['alpha'] });
    await ensureSdkProfile({ home, profile: DEFAULT_SAFE_SDK_PROFILE, bridgeTools: false });
    expect(await bundles(DEFAULT_SAFE_SDK_PROFILE)).toEqual([...SDK_BUNDLES]);
  });
});
