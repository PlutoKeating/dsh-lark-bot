import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isOwnPackageName } from '../adapters/dsh/own-package.js';
import { MANAGED_PROFILES, readPatchRows, stringifyRows, type PatchRow } from './dsh-settings-store.js';

/** A plugin the user installed with `dsh plugin add` and left enabled. */
export interface UserPlugin {
  name: string;
  version: string;
  /** User profile that has it installed. */
  profile: string;
  /** Package directory inside that profile. */
  directory: string;
}

export interface UserPlugins {
  plugins: UserPlugin[];
  /** Patch rows that repeat the user's own settings of these plugins and their MCP servers. */
  rows: string;
  /** Version exemptions the user granted, in dsh's `compatibility.json` form. */
  exemptions: Record<string, unknown>;
}

/** dsh row whose `servers` config holds the MCP servers added in its settings. */
const MCP_MANAGER = 'mcp-manager';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** A file dsh itself cannot read contributes nothing; dsh reports it in the profile that owns it. */
function readJson(path: string): Record<string, unknown> {
  try {
    return record(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return {};
  }
}

function insertedIds(rows: readonly PatchRow[]): string[] {
  return rows.flatMap((row) => {
    const { id, insert, config } = row;
    return [
      ...(insert === undefined && typeof id === 'string' ? [id] : []),
      ...insertedIds((Array.isArray(insert) ? insert : []) as PatchRow[]),
      ...(Array.isArray(config) ? insertedIds(config as PatchRow[]) : []),
    ];
  });
}

/** Ids of the rows a plugin adds; rows it merely overrides belong to dsh. */
function declaredIds(directory: string, manifest: Record<string, unknown>): string[] {
  const { patch } = record(record(manifest.dsh).bundle);
  const files = (Array.isArray(patch) ? patch : [patch]).filter((file) => typeof file === 'string');
  return files.flatMap((file) =>
    insertedIds(readPatchRows(join(directory, file)).filter((row) => row.insert !== undefined)));
}

/**
 * Plugins and MCP servers of the user's own dsh profiles.
 *
 * dsh installs both per profile, and the bridge runs its agent in a profile it
 * generates, so everything the user added elsewhere has to be carried over.
 * The most recently changed profile wins when two have the same plugin.
 */
export function readUserPlugins(dshHome: string): UserPlugins {
  const root = join(dshHome, 'profiles');
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    names = [];
  }
  const profiles = names
    .filter((name) => !MANAGED_PROFILES.includes(name))
    .flatMap((name) => {
      const stat = statSync(join(root, name, 'package.json'), { throwIfNoEntry: false });
      return stat ? [{ name, modified: stat.mtimeMs }] : [];
    })
    .sort((a, b) => a.modified - b.modified);

  const plugins = new Map<string, UserPlugin>();
  const overrides = new Map<string, PatchRow[]>();
  const exemptions = new Map<string, Record<string, unknown>>();
  let servers: Record<string, unknown> = {};
  for (const { name: profile } of profiles) {
    const directory = join(root, profile);
    const manifest = readJson(join(directory, 'package.json'));
    const dependencies = record(manifest.dependencies);
    const { bundles } = record(record(manifest.dsh).profile);
    const rows = readPatchRows(join(directory, 'cordis.patch.yml'));
    const granted = readJson(join(directory, 'compatibility.json'));
    servers = {
      ...servers,
      ...record(record(rows.findLast((row) => row.id === MCP_MANAGER && row.config !== undefined)?.config).servers),
    };
    for (const name of Array.isArray(bundles) ? bundles as string[] : []) {
      if (!Object.hasOwn(dependencies, name) || isOwnPackageName(name)) continue;
      const packageDirectory = join(directory, 'node_modules', name);
      const packageManifest = readJson(join(packageDirectory, 'package.json'));
      if (typeof packageManifest.version !== 'string') continue;
      const ids = declaredIds(packageDirectory, packageManifest);
      plugins.set(name, { name, version: packageManifest.version, profile, directory: packageDirectory });
      overrides.set(name, rows.filter((row) => row.insert === undefined && ids.includes(String(row.id))));
      exemptions.set(name, Object.fromEntries(
        Object.entries(granted).filter(([key]) => key.startsWith(`${name}@`)),
      ));
    }
  }
  const rows = [
    ...(Object.keys(servers).length > 0 ? [{ id: MCP_MANAGER, config: { servers } }] : []),
    ...[...overrides.values()].flat(),
  ];
  return {
    plugins: [...plugins.values()],
    rows: rows.length > 0 ? stringifyRows(rows) : '',
    exemptions: Object.assign({}, ...exemptions.values()) as Record<string, unknown>,
  };
}
