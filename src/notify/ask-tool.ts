import type { Context } from '@deepseek-ai/cordis';
import {
  objectArgs,
  optionalString,
  optionalStringArray,
  requiredString,
  type RawToolExecution,
  type ToolPluginContext,
} from './raw-tool.js';

/** Cordis plugin name; referenced by the runtime patch row. */
export const name = 'lark-ask';

/** Requires the dsh tool registry before registering. */
export const inject = ['tools'];

export interface Config {
  /** Localhost callback URL of the running bridge process (/ask). */
  endpoint?: string;
  /** Shared token authorizing the callback. */
  token?: string;
}

/** The user may take a while to answer a card; keep the tool well above the
 *  default run-timeout so the question itself is not what kills the task. */
export const ASK_TOOL_TIMEOUT_MS = 600_000;

/**
 * dsh tool that asks the user a question through a Feishu/Lark card when the
 * agent needs a decision, confirmation, or missing information before
 * proceeding. The bridge runs a localhost-only callback server; this plugin
 * is the runtime side of that channel: it posts the question and blocks until
 * the human answers the card.
 */
export function apply(ctx: Context, config: Config = {}) {
  (ctx as ToolPluginContext).tools.register({
      name: 'lark_ask_user',
      description:
        'Ask the user a question through a Feishu/Lark card when you need a decision, confirmation, or missing information before proceeding. The tool blocks until the user answers. Use it sparingly and only for choices or facts only the user can provide; resolve everything discoverable by inspection yourself first. The user follows several projects and may read only this card, hours later, without remembering this conversation: the card has to be enough to decide.',
      timeoutMs: ASK_TOOL_TIMEOUT_MS,
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task', 'background', 'question'],
        properties: {
          task: {
            type: 'string',
            minLength: 1,
            description: 'What you are working on, in one short line in the user’s language, e.g. "Fix the login page that logs people out". Name the goal, not the current step. The card shows the project itself.',
          },
          background: {
            type: 'string',
            minLength: 1,
            description: 'What came up that makes this question necessary, in one to three plain sentences: what you found or did, and what hangs on the answer. Explain names and terms the user has not used.',
          },
          question: {
            type: 'string',
            minLength: 1,
            description: 'The one decision or fact you need. No "as above" or "this approach". When you recommend an option, say which and why.',
          },
          kind: {
            type: 'string',
            enum: ['single', 'multi', 'text'],
            description:
              'single = one choice, multi = multiple choices, text = free text. Defaults to single when options are given, otherwise text.',
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: 'Choices for single / multi questions. Each says what happens when it is picked, in a few words.',
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['answered'],
          properties: {
            answered: { type: 'boolean' },
            answer: {
              oneOf: [
                { type: 'string' },
                { type: 'array', items: { type: 'string' } },
                { type: 'null' },
              ],
            },
            error: { type: 'string' },
          },
        },
        render: (_args, rawValue) => {
          const value = rawValue as { answered: boolean; answer?: unknown; error?: string };
          return [
            {
              type: 'text',
              text: value.answered
                ? `User answered: ${JSON.stringify(value.answer)}`
                : `Question failed: ${value.error ?? 'no answer'}`,
            },
          ];
        },
      },
      async execute(rawArgs, exec: RawToolExecution | undefined) {
        const args = objectArgs(rawArgs, 'lark_ask_user');
        const task = requiredString(args, 'task', 'lark_ask_user');
        const background = requiredString(args, 'background', 'lark_ask_user');
        const question = requiredString(args, 'question', 'lark_ask_user');
        const kindValue = optionalString(args, 'kind', 'lark_ask_user');
        if (kindValue !== undefined && !['single', 'multi', 'text'].includes(kindValue)) {
          throw new Error('lark_ask_user.kind must be single, multi, or text');
        }
        const options = optionalStringArray(args, 'options', 'lark_ask_user');
        // The callback endpoint/token may be configured by the patch row or
        // injected at runtime: the bridge process sets the env vars when its
        // notify server starts, so read them lazily at execute time.
        const endpoint = config.endpoint ?? process.env.DSH_LARK_ASK_URL;
        const token = config.token ?? process.env.DSH_LARK_NOTIFY_TOKEN;
        if (!endpoint || !token) {
          throw new Error('lark_ask_user is not configured (endpoint/token missing)');
        }
        const sessionId =
          exec?.agent?.session === undefined
            ? undefined
            : String(exec.agent.session.id);
        if (!sessionId) {
          throw new Error('lark_ask_user needs an active session to route the question');
        }
        const kind =
          kindValue ?? (options && options.length > 0 ? 'single' : 'text');
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token,
            sessionId,
            task,
            background,
            question,
            kind,
            ...(options && options.length > 0 ? { options } : {}),
          }),
          ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          answer?: string | string[] | null;
          error?: string;
        };
        if (!response.ok || body.ok !== true) {
          return {
            answered: false,
            ...(body.error === undefined ? {} : { error: body.error }),
          };
        }
        return {
          answered: true,
          ...(body.answer === undefined ? {} : { answer: body.answer ?? null }),
        };
      },
    });
}
