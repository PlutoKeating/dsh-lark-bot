import { renderExecutionModePreamble, renderRolePreamble } from '../bridge/run-flow.js';
import { renderAgentCommandUsage } from './catalog.js';
import { consoleSettings } from './console.js';
import { tryHandleCommand, type CommandContext } from './index.js';

/** Everything the agent needs to choose a change: what is set now, what can be chosen, and how. */
export async function describeSettings(ctx: CommandContext): Promise<string> {
  const settings = await consoleSettings(ctx);
  const providers = await ctx.dshConfig.listProviders();
  const models = providers.flatMap(({ id, models: offered }) => offered.map((model) => `${id}/${model.id}`));
  const { permission } = settings;
  return [
    '[This conversation]',
    `model: ${settings.model}${ctx.models.get(ctx.scope) === undefined ? ' (default)' : ' (set for this conversation)'}`,
    `permission: ${permission.current}${permission.inherits ? ' (from the global default)' : ''}`,
    `effort (/mode): ${settings.executionMode}`,
    `role: ${settings.role ?? 'none'}`,
    `directory: ${settings.cwd}`,
    `idle timeout: ${settings.timeoutMinutes === 0 ? 'off' : `${String(settings.timeoutMinutes)} min`}`,
    `parallel tasks: ${String(settings.concurrency)}`,
    `messages during a task (/replies busy): ${settings.busyMode}`,
    `card density: ${settings.density}`,
    `notifications: ${settings.notifications}`,
    ...(settings.group ? [`group isolation: ${settings.isolation}`] : []),
    '',
    '[Global]',
    `permission: ${permission.global}`,
    `default model: ${await ctx.resolveDefaultModel?.() ?? ctx.defaultModel}`,
    `notice language: ${settings.language}`,
    '',
    '[Choices]',
    `models: ${models.join(', ') || 'none'}`,
    `roles: ${settings.roles.map(({ id }) => id).join(', ') || 'none'}`,
    `workspaces: ${settings.workspaces.map(({ name, cwd }) => `${name}=${cwd}`).join(', ') || 'none'}`,
    '',
    '[Commands for lark_configure]',
    ...renderAgentCommandUsage(),
  ].join('\n');
}

/** Prompt text that settings contribute to a turn; a change in the middle of one has to be handed over. */
export function settingsGuidance(ctx: CommandContext): string[] {
  const role = ctx.roleStore.roleForScope(ctx.scope);
  return [
    renderExecutionModePreamble(ctx.executionModes?.get(ctx.scope) ?? 'balanced'),
    role ? renderRolePreamble(role) : '[Role instructions]\nNo role is set; drop any earlier role instructions.',
  ];
}

/** Run a command and return its reply instead of posting it; cards, files and other chats still get theirs. */
export async function runCommandQuietly(line: string, ctx: CommandContext): Promise<string> {
  const replies: string[] = [];
  await tryHandleCommand(line, {
    ...ctx,
    channel: {
      ...ctx.channel,
      sendMarkdown: async (chatId, markdown, options) => {
        if (options?.replyTo !== ctx.messageId) return ctx.channel.sendMarkdown(chatId, markdown, options);
        // Bilingual replies repeat the same text.
        replies.push(markdown.split('\n\n---\n\n')[0]!);
      },
    },
  });
  return replies.join('\n') || 'Done; the reply was sent to the chat.';
}
