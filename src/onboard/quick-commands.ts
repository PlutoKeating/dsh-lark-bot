import type { LarkChannel } from '@larksuite/channel';
import { COMMAND_CATALOG } from '../commands/catalog.js';
import { log } from '../core/logger.js';

export interface QuickCommand {
  /** Command name without the leading slash. */
  name: string;
  zh: string;
  en: string;
}

/**
 * Offered when a user types `/` in Feishu. Kept short, as Feishu's guide
 * advises: core commands only, the rest are typed or reached from the console.
 */
const ESSENTIAL: readonly string[] = [
  'menu', 'new', 'stop', 'status', 'compact', 'permission', 'config', 'upgrade', 'restart',
];

const CATALOG_COMMANDS: readonly QuickCommand[] = COMMAND_CATALOG
  .map(({ names, title }) => ({ name: names[0]!.slice(1), ...title }));

export const QUICK_COMMANDS = CATALOG_COMMANDS.filter(({ name }) => ESSENTIAL.includes(name));

const ENDPOINT = '/open-apis/application/v7/app_slash_commands';

interface SlashCommandsResponse {
  code?: number;
  msg?: string;
  data?: { items?: RegisteredCommand[] };
}

interface RegisteredCommand {
  command_id: string;
  command: string;
  description?: { default_value?: string };
}

/**
 * Make the `/` panel offer exactly the quick commands. Entries the bot itself
 * registered earlier and no longer offers are removed; anything else in the
 * app's list belongs to its owner and stays. The API needs its own scope, so
 * apps without it keep working through the console.
 */
export async function syncQuickCommands(
  client: Pick<LarkChannel['rawClient'], 'request'>,
): Promise<{ registered: string[]; removed: string[] } | { unavailable: string }> {
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, data?: object) =>
    expectOk(await client.request<SlashCommandsResponse>({ method, url, ...(data && { data }) }));
  // One refused command must not hold up the others; the next start tries again.
  const attempt = async (name: string, change: () => Promise<unknown>): Promise<boolean> => {
    try {
      await change();
      return true;
    } catch (error) {
      log.warn('quick-commands', 'refused', { name, reason: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };
  try {
    const listed = (await call('GET', ENDPOINT)).data?.items ?? [];
    const removed: string[] = [];
    for (const { command_id: id, command, description } of listed) {
      const ours = CATALOG_COMMANDS.some(({ name, zh }) => name === command && zh === description?.default_value);
      if (!ours || ESSENTIAL.includes(command)) continue;
      if (await attempt(command, () => call('DELETE', `${ENDPOINT}/${id}`))) removed.push(command);
    }
    const known = new Set(listed.map(({ command }) => command));
    const registered: string[] = [];
    for (const { name, zh, en } of QUICK_COMMANDS.filter((command) => !known.has(command.name))) {
      const data = { command: name, description: { default_value: zh, i18n: { zh_cn: zh, en_us: en } } };
      if (await attempt(name, () => call('POST', ENDPOINT, data))) registered.push(name);
    }
    log.info('quick-commands', 'synced', { registered: registered.length, removed: removed.length });
    return { registered, removed };
  } catch (error) {
    const unavailable = error instanceof Error ? error.message : String(error);
    log.info('quick-commands', 'unavailable', { reason: unavailable });
    return { unavailable };
  }
}

function expectOk(response: SlashCommandsResponse): SlashCommandsResponse {
  if (response.code !== undefined && response.code !== 0) {
    throw new Error(`Feishu slash commands failed (${response.code}): ${response.msg ?? 'unknown error'}`);
  }
  return response;
}
