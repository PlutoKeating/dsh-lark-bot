import type { Context } from '@deepseek-ai/cordis';
import { ASK_TOOL_TIMEOUT_MS } from './ask-tool.js';
import {
  objectArgs,
  optionalStringArray,
  requiredString,
  type RawToolDefinition,
  type RawToolExecution,
  type ToolPluginContext,
} from './raw-tool.js';

/** Cordis plugin name; referenced by the runtime patch row. */
export const name = 'lark-configure';
export const inject = ['tools'];

export interface Config {
  /** Localhost callback URL of the running bridge process (/configure). */
  endpoint?: string;
  /** Shared token authorizing the callback. */
  token?: string;
}

const output: RawToolDefinition['output'] = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['ok'],
    properties: { ok: { type: 'boolean' }, result: { type: 'string' }, error: { type: 'string' } },
  },
  render: (_args, raw) => {
    const value = raw as { ok: boolean; result?: string; error?: string };
    return [{ type: 'text', text: value.ok ? value.result ?? '' : `Failed: ${value.error ?? 'unknown error'}` }];
  },
};

/**
 * Tools that let the agent read and change the settings of the Feishu/Lark
 * channel it is working in. The bridge owns approval and execution.
 */
export function apply(ctx: Context, config: Config = {}) {
  const call = async (
    tool: string,
    request: { commands?: string[]; description?: string },
    exec: RawToolExecution | undefined,
  ): Promise<unknown> => {
    const endpoint = config.endpoint ?? process.env.DSH_LARK_CONFIGURE_URL;
    const token = config.token ?? process.env.DSH_LARK_NOTIFY_TOKEN;
    const sessionId = exec?.agent?.session === undefined ? undefined : String(exec.agent.session.id);
    if (!endpoint || !token || !sessionId) throw new Error(`${tool} is not configured`);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, sessionId, ...request }),
      ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
    });
    return response.json();
  };
  const { tools } = ctx as ToolPluginContext;
  tools.register({
    name: 'lark_settings',
    description:
      'Read the settings of the Feishu/Lark channel you are working in: model, permissions, effort, role, directory, timeouts, notifications and global defaults, plus the available models, roles and workspaces and every command lark_configure accepts.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output,
    execute: (_args, exec) => call('lark_settings', {}, exec),
  });
  tools.register({
    name: 'lark_configure',
    description:
      'Change the settings of the Feishu/Lark channel you are working in, for this conversation or globally: switch model, permissions, effort, role, directory, timeouts, notifications, providers and everything else a slash command can set. Use it when the user asks for such a change, or when the task clearly needs one. Changes take effect at once, in this turn where possible. Depending on the permission policy the user first approves a card; put related changes in one call. Read lark_settings first when unsure of a value. Never put a secret in a command: /key set and /secret set open a secure form for the user.',
    timeoutMs: ASK_TOOL_TIMEOUT_MS,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['commands', 'description'],
      properties: {
        commands: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 2 },
          description: 'Command lines run in order, e.g. ["/model use provider/model", "/mode deep"]. Add "global" to /permission for the global default; use "/model default <id>" for the default model.',
        },
        description: {
          type: 'string',
          minLength: 1,
          description: 'What changes, why now, and what the user will notice, in one or two sentences in the user’s language. The approval card shows it to someone who may not remember this conversation.',
        },
      },
    },
    output,
    execute: (rawArgs, exec) => {
      const args = objectArgs(rawArgs, 'lark_configure');
      const commands = optionalStringArray(args, 'commands', 'lark_configure');
      if (!commands || commands.length === 0) throw new Error('lark_configure.commands must not be empty');
      return call('lark_configure', { commands, description: requiredString(args, 'description', 'lark_configure') }, exec);
    },
  });
}
