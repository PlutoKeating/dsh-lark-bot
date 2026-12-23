import type { LarkChannel } from '@larksuite/channel';
import { COMMAND_CATALOG } from '../commands/catalog.js';
import { log } from '../core/logger.js';

export interface QuickCommand {
  /** Command name without the leading slash. */
  name: string;
  zh: string;
  en: string;
}

/** Offered when a user types `/` in Feishu: every command, under its first name. Feishu takes up to 100. */
export const QUICK_COMMANDS: readonly QuickCommand[] = COMMAND_CATALOG
  .map(({ names, title }) => ({ name: names[0]!.slice(1), ...title }));

const ENDPOINT = '/open-apis/application/v7/app_slash_commands';

interface SlashCommandsResponse {
  code?: number;
  msg?: string;
  data?: { items?: Array<{ command?: string }>; commands?: Array<{ command?: string }> };
}

/**
 * Add the bot's commands to the `/` panel. The API is still rolling out and
 * needs its own scope, so apps without it keep working through the console.
 */
export async function registerQuickCommands(
  client: Pick<LarkChannel['rawClient'], 'request'>,
): Promise<{ registered: string[] } | { unavailable: string }> {
  try {
    const listed = expectOk(await client.request<SlashCommandsResponse>({ method: 'GET', url: ENDPOINT }));
    const known = new Set((listed.data?.items ?? listed.data?.commands ?? [])
      .map(({ command }) => command?.replace(/^\//u, '')));
    const missing = QUICK_COMMANDS.filter(({ name }) => !known.has(name));
    const registered: string[] = [];
    for (const { name, zh, en } of missing) {
      try {
        expectOk(await client.request<SlashCommandsResponse>({
          method: 'POST',
          url: ENDPOINT,
          data: { command: name, description: { default_value: zh, i18n: { zh_cn: zh, en_us: en } } },
        }));
        registered.push(name);
      } catch (error) {
        // One refused name must not hide the commands after it; the next start tries again.
        log.warn('quick-commands', 'refused', { name, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { registered };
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
