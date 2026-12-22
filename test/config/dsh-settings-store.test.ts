import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { modelRows } from '../../src/adapters/dsh/managed-profile.js';
import { DshSettingsStore } from '../../src/config/dsh-settings-store.js';

let dshHome: string;
let store: DshSettingsStore;

beforeEach(async () => {
  dshHome = await mkdtemp(join(tmpdir(), 'dsh-settings-store-'));
  store = new DshSettingsStore(dshHome);
});

afterEach(async () => {
  await rm(dshHome, { recursive: true, force: true });
});

function defaultModelRow(model: string): string {
  return `- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: ${model}\n`;
}

async function writeProfilePatch(profile: string, text: string, modifiedSeconds = 1_000): Promise<void> {
  const file = join(dshHome, 'profiles', profile, 'cordis.patch.yml');
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, text);
  await utimes(file, modifiedSeconds, modifiedSeconds);
}

const selectedModel = () => store.effective()['agent-default-model']?.model;

describe('DshSettingsStore', () => {
  it('resolves settings.yaml, then profile patches, then the home patch', async () => {
    expect(store.effective()).toEqual({});

    await writeFile(join(dshHome, 'settings.yaml'), 'agent-default-model:\n  model: legacy\n');
    expect(selectedModel()).toBe('legacy');

    await writeProfilePatch('web', defaultModelRow('from-web'));
    expect(selectedModel()).toBe('from-web');

    await writeFile(store.homePatch, defaultModelRow('from-home'));
    expect(selectedModel()).toBe('from-home');
    // The home layer applies to managed profiles by itself.
    expect(store.inherited()['agent-default-model']?.model).toBe('from-web');
  });

  it('prefers the most recently edited user profile and ignores profiles the bridge generates', async () => {
    await writeProfilePatch('a-newer', defaultModelRow('newer'), 3_000);
    await writeProfilePatch('z-older', defaultModelRow('older'), 2_000);
    await writeProfilePatch('dsh-lark-sdk', defaultModelRow('generated'), 9_000);
    expect(selectedModel()).toBe('newer');
  });

  it('replaces a whole row instead of merging fields across layers', async () => {
    await writeProfilePatch('web', '- id: llm-deepseek\n  config:\n    baseURL: https://web.example\n    apiKeyEnv: WEB_KEY\n');
    await store.write('llm-deepseek', { baseURL: 'https://home.example' });
    expect(store.effective()['llm-deepseek']).toEqual({ baseURL: 'https://home.example' });
  });

  it('treats an empty patch as no overrides and starts a list on the first write', async () => {
    await writeFile(store.homePatch, '[]\n');
    expect(store.effective()).toEqual({});
    await store.write('agent-default-model', { provider: 'p', model: 'm' });
    expect(parse(await readFile(store.homePatch, 'utf8'))).toEqual([
      { id: 'agent-default-model', config: { provider: 'p', model: 'm' } },
    ]);
  });

  it('drops a cleared row, or hides the value a weaker layer still supplies', async () => {
    await store.write('llm-pi-ai', { providers: {} });
    await store.clear('llm-pi-ai');
    expect(parse(await readFile(store.homePatch, 'utf8'))).toEqual([]);

    await writeProfilePatch('web', '- id: llm-pi-ai\n  config:\n    providers:\n      gateway: {}\n');
    await store.clear('llm-pi-ai');
    expect(store.effective()['llm-pi-ai']).toEqual({});
  });

  it('refuses to edit a broken or unexpected home patch and leaves the file alone', async () => {
    for (const text of ['- id: [unclosed\n', 'llm-deepseek: {}\n']) {
      await writeFile(store.homePatch, text);
      await expect(store.write('llm-deepseek', {})).rejects.toThrow(store.homePatch);
      expect(await readFile(store.homePatch, 'utf8')).toBe(text);
    }
  });

  it('changes its revision only when the effective settings change', async () => {
    await writeFile(store.homePatch, defaultModelRow('home'));
    const before = store.revision();
    await writeProfilePatch('web', defaultModelRow('hidden-by-home'));
    expect(store.revision()).toBe(before);
    await store.write('agent-default-model', { provider: 'p', model: 'next' });
    expect(store.revision()).not.toBe(before);
  });

  it('carries environment expressions into managed profiles as expressions', async () => {
    await writeProfilePatch('web', '- id: llm-deepseek\n  config:\n    baseURL: !!js process.env.DEEPSEEK_GATEWAY\n');
    // Without the tag dsh would use the text "process.env.DEEPSEEK_GATEWAY" as the URL.
    expect(modelRows(dshHome)).toContain('baseURL: !!js process.env.DEEPSEEK_GATEWAY');
  });
});
