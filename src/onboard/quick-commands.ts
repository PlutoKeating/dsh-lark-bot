import type { LarkChannel } from '@larksuite/channel';
import { log } from '../core/logger.js';

export interface QuickCommand {
  /** Command name without the leading slash. */
  name: string;
  zh: string;
  en: string;
}

/** The commands offered when a user types `/` in Feishu; everything else is in the console. */
export const QUICK_COMMANDS: readonly QuickCommand[] = [
  { name: 'menu', zh: '打开控制台', en: 'Open the console' },
  { name: 'stop', zh: '停止当前任务', en: 'Stop the running task' },
  { name: 'new', zh: '开始新会话', en: 'Start a new session' },
  { name: 'status', zh: '查看状态', en: 'Show status' },
  { name: 'config', zh: '模型和密钥', en: 'Models and credentials' },
  { name: 'permission', zh: '查看权限', en: 'Show permissions' },
];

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
    for (const { name, zh, en } of missing) {
      expectOk(await client.request<SlashCommandsResponse>({
        method: 'POST',
        url: ENDPOINT,
        data: { command: name, description: { default_value: zh, i18n: { zh_cn: zh, en_us: en } } },
      }));
    }
    return { registered: missing.map(({ name }) => name) };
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
