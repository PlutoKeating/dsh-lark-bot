import { readFile } from 'node:fs/promises';
import type { LarkChannel } from '@larksuite/channel';
import { COMMAND_CATALOG } from '../commands/catalog.js';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';

export interface QuickCommand {
  /** Command name without the leading slash. */
  name: string;
  zh: string;
  en: string;
}

/** Offered when a user types `/` in Feishu: every command the bot has, under its first name. */
export const QUICK_COMMANDS: readonly QuickCommand[] = COMMAND_CATALOG
  .map(({ names, title }) => ({ name: names[0].slice(1), ...title }));

const ENDPOINT = '/open-apis/application/v7/app_slash_commands';

interface SlashCommandsResponse {
  code?: number;
  msg?: string;
  data?: { items?: RegisteredCommand[]; command_id?: string };
}

interface RegisteredCommand {
  command_id: string;
  command: string;
  description?: { default_value?: string; i18n?: { zh_cn?: string; en_us?: string } };
}

export interface QuickCommandChanges {
  registered: string[];
  updated: string[];
  removed: string[];
}

/**
 * Make the `/` panel match `commands`: add what is missing, update changed
 * descriptions, remove what the bot no longer has. `stateFile` keeps the ids of
 * the bot's own entries, so a command the app's owner added is never removed.
 * The API needs its own scope; apps without it keep working through the console.
 */
export async function syncQuickCommands(
  client: Pick<LarkChannel['rawClient'], 'request'>,
  stateFile: string,
  commands: readonly QuickCommand[] = QUICK_COMMANDS,
): Promise<QuickCommandChanges | { unavailable: string }> {
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, data?: object) =>
    expectOk(await client.request<SlashCommandsResponse>({ method, url, ...(data && { data }) }));
  const changes: QuickCommandChanges = { registered: [], updated: [], removed: [] };
  // One refused command must not hold up the others; the next start tries again.
  const attempt = async (
    kind: keyof QuickCommandChanges,
    name: string,
    change: () => Promise<SlashCommandsResponse>,
  ): Promise<SlashCommandsResponse | undefined> => {
    try {
      const response = await change();
      changes[kind].push(name);
      return response;
    } catch (error) {
      log.warn('quick-commands', 'refused', { name, reason: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  };
  try {
    const listed = (await call('GET', ENDPOINT)).data?.items ?? [];
    const recorded = new Set(await readOwnIds(stateFile));
    const wanted = new Map(commands.map((command) => [command.name, command]));
    const own: string[] = [];
    // Removals come first: an app holds at most 100 commands.
    for (const { command_id: id, command } of listed) {
      if (wanted.has(command) || !recorded.has(id)) continue;
      if (!await attempt('removed', command, () => call('DELETE', `${ENDPOINT}/${id}`))) own.push(id);
    }
    const existing = new Map(listed.map((item) => [item.command, item]));
    for (const command of commands) {
      const description = {
        default_value: command.zh,
        i18n: { zh_cn: command.zh, en_us: command.en },
      };
      const item = existing.get(command.name);
      if (!item) {
        const id = (await attempt('registered', command.name,
          () => call('POST', ENDPOINT, { command: command.name, description })))?.data?.command_id;
        if (id) own.push(id);
        continue;
      }
      own.push(item.command_id);
      const { default_value: current, i18n } = item.description ?? {};
      if (current === command.zh && i18n?.zh_cn === command.zh && i18n.en_us === command.en) continue;
      await attempt('updated', command.name, () => call('PATCH', `${ENDPOINT}/${item.command_id}`, { description }));
    }
    await writeFileAtomic(stateFile, `${JSON.stringify({ schemaVersion: 1, commandIds: own }, null, 2)}\n`, { mode: 0o600 });
    log.info('quick-commands', 'synced', {
      registered: changes.registered.length, updated: changes.updated.length, removed: changes.removed.length,
    });
    return changes;
  } catch (error) {
    const unavailable = error instanceof Error ? error.message : String(error);
    log.info('quick-commands', 'unavailable', { reason: unavailable });
    return { unavailable };
  }
}

async function readOwnIds(stateFile: string): Promise<string[]> {
  try {
    return (JSON.parse(await readFile(stateFile, 'utf8')) as { commandIds: string[] }).commandIds;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
}

function expectOk(response: SlashCommandsResponse): SlashCommandsResponse {
  if (response.code !== undefined && response.code !== 0) {
    throw new Error(`Feishu slash commands failed (${response.code}): ${response.msg ?? 'unknown error'}`);
  }
  return response;
}
