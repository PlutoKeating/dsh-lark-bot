import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DSH_COMPATIBILITY } from '../src/config/dsh-compat.js';

describe('dsh bundle manifest', () => {
  it('declares dsh.bundle.patch, runtime exports and cordis peer', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      dsh?: { bundle?: { patch?: string }; client?: { inject?: string[] } };
      dshWorkshop?: { compatibility?: { dshVersions?: string[] } };
      engines?: Record<string, string>;
      exports?: Record<string, unknown>;
      files?: string[];
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
      dependencies?: Record<string, string>;
    };
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml');
    expect(pkg.exports?.['./plugin']).toBeDefined();
    expect(pkg.exports?.['./invariant']).toBeUndefined();
    expect(pkg.exports?.['./sdk-server']).toBeDefined();
    expect(pkg.exports?.['./skill']).toBeDefined();
    expect(pkg.exports?.['./notify']).toBeDefined();
    expect(pkg.exports?.['./ask']).toBeDefined();
    expect(pkg.exports?.['./plan']).toBeDefined();
    expect(pkg.exports?.['./approval']).toBeDefined();
    expect(pkg.exports?.['./file']).toBeDefined();
    expect(pkg.exports?.['./secret']).toBeDefined();
    expect(pkg.files).toContain('cordis.patch.yml');
    expect(pkg.peerDependencies?.['@deepseek-ai/cordis']).toMatch(/^(\^|>=)/);
    // Tool plugins register raw JSON-Schema definitions against the host
    // registry; a direct dsh-tools dependency can create a second Symbol realm.
    expect(pkg.dependencies?.['@deepseek-ai/dsh-tools']).toBeUndefined();
    // The SDK server entry runs inside dsh and must share the host's copies.
    for (const name of ['dsh-agent', 'dsh-attachment', 'dsh-llm', 'dsh-sdk-jsonrpc-server', 'dsh-sdk-protocol']) {
      expect(pkg.dependencies?.[`@deepseek-ai/${name}`]).toBeUndefined();
      expect(pkg.peerDependencies?.[`@deepseek-ai/${name}`]).toBe('>=0.3.0-rc.1 <0.4.0');
      expect(pkg.peerDependenciesMeta?.[`@deepseek-ai/${name}`]?.optional).toBe(true);
    }
    // The settings page is built on the `configForms` service of this package.
    expect(pkg.dsh?.client?.inject).toEqual(['@deepseek-ai/dsh-client-ui-settings']);
    // One verified dsh release everywhere the bridge names one.
    expect(pkg.dependencies?.['@deepseek-ai/dsh-sdk-client']).toBe(DSH_COMPATIBILITY.sdkClient);
    expect(pkg.dshWorkshop?.compatibility?.dshVersions).toEqual([DSH_COMPATIBILITY.harness]);
    expect(pkg.engines?.node).toBe(DSH_COMPATIBILITY.node);
  });

  it('ships a bundle patch whose row references the plugin entry', async () => {
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
    expect(patch).toContain("name: 'dsh-lark-bot/plugin'");
    expect(patch).toContain('id: dsh-lark-bot');
    expect(patch).toContain('id: lark-notify');
    expect(patch).toContain("name: 'dsh-lark-bot/notify'");
    expect(patch).toContain("name: 'dsh-lark-bot/file'");
    expect(patch).toContain("name: 'dsh-lark-bot/approval'");
    expect(patch).toContain("name: 'dsh-lark-bot/secret'");
    expect(patch).toContain('DSH_LARK_DISABLED');
    expect(patch).toContain('permissionDefault: !!js process.env.DSH_LARK_PERMISSION_DEFAULT');
  });
});
