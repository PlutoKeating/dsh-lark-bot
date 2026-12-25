import { log } from '../core/logger.js';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ActiveRuns } from '../bot/active-runs.js';
import type { ApprovalRegistry } from '../bot/approvals.js';
import type { DensityStore } from '../bot/density-store.js';
import type { PermissionControl } from '../bot/permission-control.js';
import { isPermissionPolicy, type PermissionPolicy } from '../bot/permission-policy-store.js';
import type {
  NotificationPreference,
  NotificationPreferenceStore,
} from '../bot/notification-preference-store.js';
import type { NotificationChannelStore, OutboundSinkRegistry } from '../notify/sinks/index.js';
import type { ConcurrencyStore } from '../bot/concurrency-store.js';
import type { QuestionRegistry } from '../bot/questions.js';
import type { RunPolicyStore } from '../bot/run-policy.js';
import type { RetentionStore } from '../bot/retention-store.js';
import type { RoleStore } from '../bot/role-store.js';
import type { IsolationStore, ScopeIsolationMode } from '../bot/isolation-store.js';
import type { PlanApprovalRegistry } from '../bot/plan-approvals.js';
import type { AccessManager } from '../config/access-manager.js';
import type { SessionStore } from '../session/store.js';
import type { SessionArchive } from '../session/archive.js';
import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';
import type { WorkspaceStore } from '../workspace/store.js';
import {
  renderStatusCard,
  type StatusCardInput,
} from '../card/status-card.js';
import { parseCardDensity, type CardDensity } from '../card/density.js';
import { questionHandlerFor } from '../bridge/run-flow.js';
import type { ModelStore } from '../bot/model-store.js';
import type { WizardStore } from '../bot/wizard-store.js';
import type { DshProviderManager } from '../config/dsh-config.js';
import {
  handleKey,
  handleModel,
  handleProvider,
} from './models.js';
import {
  showConfigHub,
  type ConfigWizardContext,
} from './config-wizard.js';
import { handleArchive, handleRetention } from './archive.js';
import { handleRole } from './roles.js';
import { handleNotify } from './notify.js';
import { handleNotifications } from './notifications.js';
import { handleChannels } from './channels.js';
import { handleReplies } from './replies.js';
import type { ReplyPolicyStore } from '../bot/reply-policy-store.js';
import {
  currentVersion,
  isNewer,
  latestVersion,
  upgradeCheckEnabled,
} from '../upgrade/update-check.js';
import { reachableScopes } from '../bridge/scope-isolation.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { JobLedger, JobRecord } from '../bot/job-ledger.js';
import { redactSecrets, truncateUtf8Safe } from '../config/security.js';
import type {
  DiagnosticFile,
  DiagnosticRequestSnapshot,
} from '../diagnostics/bundle.js';
import type { ExecutionMode, ExecutionModeStore } from '../bot/execution-mode-store.js';
import { renderExecutionModeCard } from '../card/execution-mode-card.js';
import { renderUpdateCard, updateProgressText } from '../card/update-card.js';
import type { LanguagePolicyStore } from '../bot/language-policy-store.js';
import type { SecretTargetType } from '../secret/registry.js';
import { handleMenu } from './console.js';
import { assertCommandCatalogMatches, renderCommandHelp } from './catalog.js';
import type { NativeCommandResult } from '../adapters/types.js';
import { taskOf } from '../bot/running-tasks.js';
import { renderRestartCard } from '../card/restart-card.js';
import type { ChannelRestart } from '../service/channel-restart.js';
import { handleCompact, handleGoal } from './native.js';
import type { ChannelUpdateController } from '../upgrade/channel-update.js';

export interface CommandChannel {
  sendMarkdown(
    chatId: string,
    markdown: string,
    options?: SendOptions,
  ): Promise<void>;
  sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
  updateCard(messageId: string, card: object): Promise<void>;
  sendFile(
    chatId: string,
    fileName: string,
    content: Buffer,
    options?: SendOptions,
  ): Promise<void>;
  /** Upload a raw image buffer (PNG/JPEG) as an image message (for QR binds). */
  sendImage(chatId: string, content: Buffer, options?: SendOptions): Promise<void>;
  /** Create a group chat and seed it with members (Feishu `im.v1.chat.create`). */
  createChat(opts: {
    name: string;
    description?: string;
    inviteUserIds?: string[];
    userIdType?: 'open_id' | 'user_id' | 'union_id';
    chatMode?: 'group';
    chatType?: 'private' | 'public';
  }): Promise<{ chatId: string }>;
}

export interface CommandContext {
  scope: string;
  chatId: string;
  messageId: string;
  threadId: string | undefined;
  chatMode: 'p2p' | 'group' | 'topic';
  sessions: SessionStore;
  workspaces: WorkspaceStore;
  activeRuns: ActiveRuns;
  runPolicies: RunPolicyStore;
  concurrencyStore: ConcurrencyStore;
  defaultScopeConcurrency: number;
  retentionStore: RetentionStore;
  roleStore: RoleStore;
  isolationStore?: Pick<IsolationStore, 'get' | 'set'>;
  isolationMode?: ScopeIsolationMode;
  scopeDirectory: ScopeDirectory;
  archiver: SessionArchive;
  defaultRetention: number;
  archiveMax: number;
  archiveMaxAgeDays: number;
  approvals: ApprovalRegistry | undefined;
  questions: QuestionRegistry | undefined;
  plans?: PlanApprovalRegistry;
  densityStore: DensityStore | undefined;
  permissions?: PermissionControl;
  notificationPreferences?: NotificationPreferenceStore;
  defaultNotificationPreference?: NotificationPreference;
  notificationChannels?: NotificationChannelStore;
  notificationSinks?: OutboundSinkRegistry;
  replyPolicies?: ReplyPolicyStore;
  executionModes?: ExecutionModeStore;
  models: ModelStore;
  wizardStore: WizardStore;
  dshConfig: DshProviderManager;
  defaultRunTimeoutMs: number;
  defaultModel: string;
  /** Resolve role/profile/dsh/env precedence without a per-scope override. */
  resolveDefaultModel?: () => Promise<string | undefined>;
  /** Persist the admin default into the bridge profile preferences. */
  setDefaultModelPreference?: (model: string) => Promise<void>;
  senderId: string | undefined;
  accessManager: AccessManager;
  /** Verify current-chat owner/manager membership through Feishu/Lark. */
  isChatAdministrator?: (chatId: string, userId: string) => Promise<boolean>;
  channel: CommandChannel;
  defaultWorkspace: string;
  jobs?: Pick<JobLedger, 'list' | 'get' | 'counts'>;
  requeueJob?: (messageId: string, scope: string, workspaceCwd: string) => Promise<boolean>;
  createDiagnosticBundle?: (request: DiagnosticRequestSnapshot) => Promise<DiagnosticFile>;
  diagnosticTimeoutMs?: { generate: number; upload: number };
  languagePolicies?: Pick<LanguagePolicyStore, 'get' | 'set' | 'reset'>;
  secretService?: {
    request(input: { scope: string; chatId: string; threadId?: string; ownerId: string; target: SecretTargetType; reference: string; purpose: string }): Promise<{ saved: Promise<boolean> }>;
    configured(target: SecretTargetType, reference: string): Promise<boolean>;
    remove(target: SecretTargetType, reference: string): Promise<boolean>;
  };
  channelUpdates?: Pick<ChannelUpdateController, 'check'>;
  restarts?: Pick<ChannelRestart, 'profile' | 'installed' | 'offer' | 'start'>;
  /** Pause the goals of these scopes, also between two of their turns. */
  pauseGoals?: (scopes: readonly string[]) => Promise<number>;
  /**
   * Run one of dsh's own slash commands in this conversation's session. Undefined when the
   * user already heard why it cannot run.
   */
  nativeCommand?: (line: string, options: { create: boolean }) => Promise<NativeCommandResult | undefined>;
}

type Handler = (args: string, ctx: CommandContext) => Promise<void>;

const execFileAsync = promisify(execFile);
const DOCTOR_GENERATE_TIMEOUT_MS = 15_000;
const DOCTOR_UPLOAD_TIMEOUT_MS = 30_000;

class OperationTimeoutError extends Error {}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new OperationTimeoutError('operation timed out')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function reply(ctx: CommandContext, zhCn: string, enUs?: string): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, enUs === undefined ? zhCn : bilingualMarkdown(zhCn, enUs, ctx.languagePolicies?.get().plain), {
    replyTo: ctx.messageId,
  });
}

async function handleNew(_args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const interrupted = await ctx.activeRuns.interruptWorkspace(ctx.scope, cwd);
  ctx.sessions.clear(ctx.scope, cwd);
  await reply(
    ctx,
    interrupted > 0 ? `已中断 ${String(interrupted)} 个任务并开始新会话。` : '已开始新会话。',
    interrupted > 0 ? `Interrupted ${String(interrupted)} task(s) and started a new session.` : 'Started a new session.',
  );
  void mentionUpdate(ctx);
}

/** A new session is a good moment to mention an update; the lookup must not hold up what comes next. */
async function mentionUpdate(ctx: CommandContext): Promise<void> {
  try {
    const current = currentVersion();
    const latest = await latestVersion({ cacheMs: 0 });
    if (!isNewer(latest, current)) return;
    await ctx.channel.sendMarkdown(
      ctx.chatId,
      bilingualMarkdown(
        `⬆️ dsh-lark-bot 可更新：\`${current} → ${latest}\`。管理员可发送 \`/upgrade\`。`,
        `⬆️ dsh-lark-bot update available: \`${current} → ${latest}\`. An admin can send \`/upgrade\`.`,
        ctx.languagePolicies?.get().plain,
      ),
      { replyTo: ctx.messageId },
    );
  } catch {
    // Without the registry there is simply nothing to mention.
  }
}

const MAX_GROUP_NAME_LENGTH = 60;

/** Open a chat via the Feishu applink (client-side deep link). */
function groupAppLink(chatId: string): string {
  return `https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(chatId)}`;
}

/**
 * `/newg <群名>` — create a new group chat via the Feishu API, invite the
 * requesting user, and reply with a link. Because each scope (chat) owns an
 * independent session, chatting in the new group automatically starts a fresh
 * session there while the current session stays untouched.
 */
async function handleNewGroup(args: string, ctx: CommandContext): Promise<void> {
  const name = args.trim();
  if (!name) {
    await reply(ctx, '用法：`/newg <群名>` — 自动新建群聊并开始新会话', 'Usage: `/newg <name>` — create a group and start a new session');
    return;
  }
  if (name.length > MAX_GROUP_NAME_LENGTH) {
    await reply(
      ctx,
      `群名过长（上限 ${String(MAX_GROUP_NAME_LENGTH)} 字符，当前 ${String(name.length)}）。`,
      `The group name is too long (limit ${String(MAX_GROUP_NAME_LENGTH)} characters; received ${String(name.length)}).`,
    );
    return;
  }
  if (!ctx.senderId) {
    await reply(ctx, '无法识别发送者 open_id，不能自动建群。', 'The sender open_id is unavailable, so the group cannot be created automatically.');
    return;
  }
  try {
    const { chatId } = await ctx.channel.createChat({
      name,
      chatType: 'private',
      chatMode: 'group',
      inviteUserIds: [ctx.senderId],
      userIdType: 'open_id',
    });
    await reply(
      ctx,
      [
        `✅ 已创建群聊：**${name}**`,
        `- 群 ID：\`${chatId}\``,
        `- 已将你加入群聊，新会话将在群里自动开始（当前会话不受影响）`,
        '',
        `👉 [打开群聊](${groupAppLink(chatId)})`,
      ].join('\n'),
      [
        `✅ Created group: **${name}**`,
        `- Group ID: \`${chatId}\``,
        '- You were added to the group. A separate session starts there; this session is unchanged.',
        '',
        `👉 [Open group](${groupAppLink(chatId)})`,
      ].join('\n'),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await reply(ctx, `❌ 建群失败：\`${message}\``, `❌ Failed to create the group: \`${message}\``);
  }
}

async function handleCd(args: string, ctx: CommandContext): Promise<void> {
  const path = args.trim();
  if (!path) {
    await reply(ctx, '用法：`/cd <path>`', 'Usage: `/cd <path>`');
    return;
  }
  const normalized = path.replace(/^～/u, '~');
  const expanded = normalized === '~'
    ? homedir()
    : normalized.startsWith('~/')
      ? join(homedir(), normalized.slice(2))
      : normalized;
  const cwd = resolve(expanded);
  const target = await stat(cwd).catch(() => undefined);
  if (!target?.isDirectory()) {
    await reply(ctx, `目录不存在或不是目录：\`${cwd}\`。`, `The path does not exist or is not a directory: \`${cwd}\`.`);
    return;
  }
  const previous = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const interrupted = cwd === previous
    ? 0
    : await ctx.activeRuns.interruptWorkspace(ctx.scope, previous);
  ctx.workspaces.setCwd(ctx.scope, cwd);
  await reply(
    ctx,
    `已切换工作目录：\`${cwd}\`；该工作区的会话会独立恢复。${interrupted > 0 ? `已中断原工作区 ${String(interrupted)} 个运行中任务（会话数据保留）。` : ''}`,
    `Switched workspace to \`${cwd}\`; its independent session will resume.${interrupted > 0 ? ` Interrupted ${String(interrupted)} running task(s) in the previous workspace (session data was preserved).` : ''}`,
  );
}

async function handleWs(args: string, ctx: CommandContext): Promise<void> {
  const [sub, ...rest] = args.trim().split(/\s+/);
  const name = rest.join(' ').trim();

  if (!sub || sub === 'list') {
    await handleMenu('workspace', ctx);
    return;
  }

  if (sub === 'save') {
    if (!name) {
      await reply(ctx, '用法：`/ws save <name>`', 'Usage: `/ws save <name>`');
      return;
    }
    const current = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
    ctx.workspaces.saveNamed(name, current);
    await reply(ctx, `已保存工作空间：**${name}** → \`${current}\``, `Saved workspace: **${name}** → \`${current}\``);
    return;
  }

  if (sub === 'use') {
    if (!name) {
      await reply(ctx, '用法：`/ws use <name>`', 'Usage: `/ws use <name>`');
      return;
    }
    const cwd = ctx.workspaces.getNamed(name);
    if (!cwd) {
      await reply(ctx, `未找到工作空间：**${name}**`, `Workspace not found: **${name}**`);
      return;
    }
    const previous = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
    const interrupted = cwd === previous
      ? 0
      : await ctx.activeRuns.interruptWorkspace(ctx.scope, previous);
    ctx.workspaces.setCwd(ctx.scope, cwd);
    ctx.workspaces.touchNamed(name);
    await reply(
      ctx,
      `已切换到工作空间：**${name}** → \`${cwd}\`；该工作区的会话会独立恢复。${interrupted > 0 ? `已中断原工作区 ${String(interrupted)} 个运行中任务（会话数据保留）。` : ''}`,
      `Switched to workspace **${name}** → \`${cwd}\`; its independent session will resume.${interrupted > 0 ? ` Interrupted ${String(interrupted)} running task(s) in the previous workspace (session data was preserved).` : ''}`,
    );
    return;
  }

  if (sub === 'remove') {
    if (!name) {
      await reply(ctx, '用法：`/ws remove <name>`', 'Usage: `/ws remove <name>`');
      return;
    }
    const removed = ctx.workspaces.removeNamed(name);
    await reply(ctx, removed ? `已删除工作空间：**${name}**` : `未找到工作空间：**${name}**`, removed ? `Removed workspace: **${name}**` : `Workspace not found: **${name}**`);
    return;
  }

  await reply(ctx, '未知 `/ws` 子命令，请使用 list / save / use / remove。', 'Unknown `/ws` subcommand. Use list / save / use / remove.');
}

export type StatusContext = Pick<
  CommandContext,
  | 'scope'
  | 'chatMode'
  | 'sessions'
  | 'workspaces'
  | 'activeRuns'
  | 'roleStore'
  | 'isolationMode'
  | 'approvals'
  | 'questions'
  | 'plans'
  | 'permissions'
  | 'models'
  | 'dshConfig'
  | 'resolveDefaultModel'
  | 'defaultModel'
  | 'defaultWorkspace'
  | 'jobs'
>;

/** Which session the conversation is in and what is going on there. */
function conversationStateFor(ctx: StatusContext) {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const sessionId = ctx.sessions.getRaw(ctx.scope, cwd)?.sessionId;
  const activeRunIds = ctx.activeRuns.listWorkspace(ctx.scope, cwd).map((run) => run.runId);
  const owners = new Set([...(sessionId ? [sessionId] : []), `workspace:${cwd}`, ...activeRunIds]);
  const waiting = (registry: { pendingCount(scope: string, sessionId?: string): number } | undefined): number =>
    registry ? [...owners].reduce((count, owner) => count + registry.pendingCount(ctx.scope, owner), 0) : 0;
  return {
    cwd,
    sessionId,
    activeRunIds,
    pending: {
      approvals: waiting(ctx.approvals),
      questions: waiting(ctx.questions),
      plans: waiting(ctx.plans),
    },
    ...(ctx.jobs ? { jobs: ctx.jobs.counts(ctx.scope, cwd) } : {}),
  };
}

async function effectiveModel(ctx: StatusContext): Promise<string> {
  return ctx.models.get(ctx.scope) ?? await ctx.resolveDefaultModel?.() ?? ctx.defaultModel;
}

export async function statusCardInputFor(ctx: StatusContext): Promise<StatusCardInput> {
  const { cwd, sessionId, activeRunIds, pending, jobs } = conversationStateFor(ctx);
  const [branch, model] = await Promise.all([
    currentBranch(cwd),
    effectiveModel(ctx).then((selection) => describeModel(ctx.dshConfig, selection)),
  ]);
  const metrics = ctx.sessions.metricsFor(ctx.scope, cwd, { sessionId, model: model.identity });
  const used = metrics?.contextUsedTokens;
  const limit = metrics?.contextWindow;
  const role = ctx.roleStore.roleForScope(ctx.scope);
  return {
    scope: ctx.scope,
    isolation: ctx.chatMode === 'p2p' ? 'p2p' : (ctx.isolationMode ?? 'topic'),
    directory: homeRelative(cwd),
    ...(branch ? { branch } : {}),
    ...(model.provider ? { provider: model.provider } : {}),
    model: model.name,
    running: activeRunIds.length,
    queued: jobs?.queued ?? 0,
    pending,
    ...(used !== undefined && limit ? { contextPercent: Math.round((used / limit) * 100) } : {}),
    permission: ctx.permissions?.get(ctx.scope) ?? 'ask',
    ...(role ? { role: role.name } : {}),
  };
}

function homeRelative(path: string): string {
  const inside = relative(homedir(), path);
  if (inside === '') return '~';
  return inside.startsWith('..') || isAbsolute(inside) ? path : join('~', inside);
}

/** Undefined outside a Git repository and on a detached HEAD. */
async function currentBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['branch', '--show-current'], { cwd, timeout: 2_000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

interface ModelDescription {
  /** `provider/model`, the key usage is stored under. */
  identity: string;
  provider?: string;
  name: string;
}

async function describeModel(dshConfig: DshProviderManager, selection: string): Promise<ModelDescription> {
  const route = await dshConfig.routeOf(selection).catch(() => undefined);
  return route
    ? { identity: `${route.provider}/${route.model}`, provider: dshConfig.providerName(route.provider), name: route.model }
    : { identity: selection, name: selection };
}

async function handleStatus(_args: string, ctx: CommandContext): Promise<void> {
  await ctx.channel.sendCard(ctx.chatId, renderStatusCard(await statusCardInputFor(ctx)), {
    replyTo: ctx.messageId,
  });
}

async function handleIsolation(args: string, ctx: CommandContext): Promise<void> {
  if (ctx.chatMode === 'p2p') {
    await reply(ctx, '当前是私聊，scope 已按会话天然隔离，无需设置。', 'This is a direct chat; its scope is already isolated, so no setting is needed.');
    return;
  }
  const mode = args.trim().toLowerCase();
  if (!mode) {
    await reply(
      ctx,
      `当前群会话隔离模式：**${ctx.isolationStore?.get(ctx.chatId) ?? 'topic'}**。可用 \`/isolation group|topic|member\` 切换。`,
      `Current group isolation mode: **${ctx.isolationStore?.get(ctx.chatId) ?? 'topic'}**. Use \`/isolation group|topic|member\` to switch.`,
    );
    return;
  }
  if (mode !== 'group' && mode !== 'topic' && mode !== 'member') {
    await reply(ctx, '用法：`/isolation group|topic|member`', 'Usage: `/isolation group|topic|member`');
    return;
  }
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.isolationStore) {
    await reply(ctx, '当前运行环境未启用群聊隔离策略存储。', 'Group isolation policy storage is not enabled in this runtime.');
    return;
  }
  ctx.isolationStore.set(ctx.chatId, mode);
  await reply(
    ctx,
    `已将本群隔离模式设为 **${mode}**，从下一条消息起生效。已有 group / topic / member scope 与会话数据均保留，切回后可继续使用。`,
    `Set this group’s isolation mode to **${mode}**. It takes effect on the next message; existing group/topic/member scopes and session data are preserved.`,
  );
}

async function handleVersion(_args: string, ctx: CommandContext): Promise<void> {
  const current = currentVersion();
  const lines = [`🔖 **版本**: \`${current}\``];
  const english = [`🔖 **Version**: \`${current}\``];
  try {
    const latest = await latestVersion();
    if (latest !== undefined) {
      lines.push(
        isNewer(latest, current)
          ? `⬆️ **最新**: \`${latest}\` — 有新版本；管理员可执行 \`dsh-lark-bot upgrade\` 一键更新`
          : `✅ **最新**: \`${latest}\`（已是最新）`,
      );
      english.push(
        isNewer(latest, current)
          ? `⬆️ **Latest**: \`${latest}\` — an update is available; an admin can run \`dsh-lark-bot upgrade\``
          : `✅ **Latest**: \`${latest}\` (up to date)`,
      );
    } else if (upgradeCheckEnabled()) {
      lines.push('最新版本查询暂不可用（网络 / registry 异常）。');
      english.push('Latest-version lookup is unavailable (network or registry error).');
    }
  } catch {
    lines.push('最新版本查询暂不可用（网络 / registry 异常）。');
    english.push('Latest-version lookup is unavailable (network or registry error).');
  }
  await reply(ctx, lines.join('\n'), english.join('\n'));
}

async function handleUpgrade(_args: string, ctx: CommandContext): Promise<void> {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.senderId || !ctx.channelUpdates) {
    await reply(ctx, '当前运行方式不支持飞书内更新。', 'In-chat updates are unavailable in this runtime.');
    return;
  }
  const result = await ctx.channelUpdates.check({ scope: ctx.scope, actorId: ctx.senderId });
  if (result.kind === 'running') {
    const progress = updateProgressText(result.targetVersion, result.startedAt);
    await reply(ctx, progress.zh, progress.en);
    return;
  }
  if (result.kind === 'unavailable') {
    await reply(ctx, '暂时无法查询 npm 最新版本，请稍后重试。', 'The latest npm version is temporarily unavailable. Try again later.');
    return;
  }
  if (result.kind === 'current') {
    await reply(ctx, `✅ 当前已是最新版本：\`${result.current}\`。`, `✅ Already up to date: \`${result.current}\`.`);
    return;
  }
  await ctx.channel.sendCard(ctx.chatId, renderUpdateCard({
    scope: ctx.scope,
    actorId: ctx.senderId,
    offerId: result.offerId,
    current: result.current,
    latest: result.latest,
  }), {
    ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
    replyTo: ctx.messageId,
  });
}

async function handleRestart(args: string, ctx: CommandContext): Promise<void> {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.senderId || !ctx.restarts) return;
  if (!await ctx.restarts.installed()) {
    const { profile } = ctx.restarts;
    await reply(
      ctx,
      `机器人没有装成后台服务，重启后没有人能把它拉起来。请在电脑上运行 \`npx dsh-lark-bot@latest service install --profile ${profile}\`。`,
      `The bot is not installed as a background service, so nothing would start it again. Run \`npx dsh-lark-bot@latest service install --profile ${profile}\` on the computer.`,
    );
    return;
  }
  if (args.trim() === 'now') {
    await reply(ctx, '🔄 正在重启，好了告诉你。', '🔄 Restarting; you will hear back when it is done.');
    await ctx.restarts.start({ chatId: ctx.chatId, messageId: ctx.messageId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}) });
    return;
  }
  const runs = ctx.activeRuns.entries();
  // A group must not read what somebody asked for in another chat.
  const visible = ctx.chatMode === 'p2p' ? runs : runs.filter(([scope]) => scope === ctx.scope);
  await ctx.channel.sendCard(ctx.chatId, renderRestartCard({
    scope: ctx.scope,
    actorId: ctx.senderId,
    offerId: ctx.restarts.offer(ctx.scope, ctx.senderId),
    running: visible.map(([, run]) => taskOf(run)),
    elsewhere: runs.length - visible.length,
  }), {
    ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
    replyTo: ctx.messageId,
  });
}

async function handleDoctor(_args: string, ctx: CommandContext): Promise<void> {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.createDiagnosticBundle) {
    await reply(ctx, '诊断文件暂时不可用。', 'Diagnostics are unavailable.');
    return;
  }
  let file: DiagnosticFile;
  try {
    const state = conversationStateFor(ctx);
    file = await withTimeout(ctx.createDiagnosticBundle({
      scope: ctx.scope,
      chatMode: ctx.chatMode,
      workspace: state.cwd,
      model: await effectiveModel(ctx),
      ...(state.sessionId ? { sessionId: state.sessionId } : {}),
      activeRunIds: state.activeRunIds,
      pending: state.pending,
      ...(state.jobs ? { jobs: state.jobs } : {}),
    }), ctx.diagnosticTimeoutMs?.generate ?? DOCTOR_GENERATE_TIMEOUT_MS);
  } catch {
    await reply(
      ctx,
      '⚠️ 诊断包生成失败。请稍后重试；若持续失败，请在本机运行 `dsh-lark-bot doctor`。',
      '⚠️ Failed to generate the diagnostic bundle. Retry later; if it keeps failing, run `dsh-lark-bot doctor` locally.',
    );
    return;
  }
  try {
    await withTimeout(ctx.channel.sendFile(ctx.chatId, file.fileName, file.content, {
      replyTo: ctx.messageId,
      ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
    }), ctx.diagnosticTimeoutMs?.upload ?? DOCTOR_UPLOAD_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof OperationTimeoutError) {
      await reply(
        ctx,
        '⚠️ 诊断包上传等待超时，结果未知：文件仍可能稍后到达。请先检查当前聊天，不要立即重试。',
        '⚠️ Diagnostic upload timed out with an unknown result: the file may still arrive later. Check this chat before retrying.',
      );
      return;
    }
    await reply(
      ctx,
      '⚠️ 诊断包发送失败。请稍后重试；若持续失败，请在本机运行 `dsh-lark-bot doctor`。',
      '⚠️ Failed to send the diagnostic bundle. Retry later; if it keeps failing, run `dsh-lark-bot doctor` locally.',
    );
    return;
  }
  await reply(
    ctx,
    '✅ 脱敏诊断包已生成并发送，可直接下载转发给维护者。',
    '✅ The redacted diagnostic bundle was generated and sent. You can download and forward it to a maintainer.',
  ).catch(() => undefined);
}

async function handleResume(_args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const history = ctx.sessions.historyFor(ctx.scope, cwd);
  if (history.length === 0) {
    await reply(ctx, '当前会话没有历史上下文。', 'This session has no conversation history.');
    return;
  }

  const recent = history.slice(-6).map((message) => {
    const speaker = message.role === 'user' ? '👤' : '🤖';
    return `${speaker} ${message.content.slice(0, 300)}`;
  });

  await reply(ctx, [`当前 scope：\`${ctx.scope}\``, '', ...recent].join('\n'), [`Current scope: \`${ctx.scope}\``, '', ...recent].join('\n'));
}

async function handleJobs(args: string, ctx: CommandContext): Promise<void> {
  if (!ctx.jobs) {
    await reply(ctx, '当前运行环境未启用持久任务账本。', 'The durable job ledger is not enabled in this runtime.');
    return;
  }
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const [sub, id] = args.trim().split(/\s+/, 2);
  const records = ctx.jobs.list(ctx.scope, cwd, 20);

  if (sub === 'retry') {
    if (!id) {
      await reply(ctx, '用法：`/jobs retry <消息ID>`', 'Usage: `/jobs retry <message-id>`');
      return;
    }
    const queued = await ctx.requeueJob?.(id, ctx.scope, cwd);
    await reply(
      ctx,
      queued
        ? `♻️ 已将任务 **${id}** 重新入队。重复执行可能重复外部副作用，请留意原任务 checkpoint。`
        : `无法重试 **${id}**：只允许重试当前 workspace 内的 failed / interrupted 任务。`,
      queued
        ? `♻️ Requeued job **${id}**. Retrying may repeat external side effects; review the original checkpoint.`
        : `Cannot retry **${id}**: only failed or interrupted jobs in the current workspace are eligible.`,
    );
    return;
  }

  if (sub === 'show') {
    const record = id ? ctx.jobs.get(id, ctx.scope, cwd) : undefined;
    if (!record) {
      await reply(ctx, `当前 workspace 未找到任务：**${id ?? ''}**`, `Job not found in this workspace: **${id ?? ''}**`);
      return;
    }
    await reply(ctx, jobDetail(record, 'zh'), jobDetail(record, 'en'));
    return;
  }

  if (sub && sub !== 'list') {
    await reply(ctx, '用法：`/jobs [list|show <消息ID>|retry <消息ID>]`', 'Usage: `/jobs [list|show <message-id>|retry <message-id>]`');
    return;
  }

  const counts = ctx.jobs.counts(ctx.scope, cwd);
  const rows = records.slice(0, 10);
  await reply(
    ctx,
    [
      '**任务对账**',
      `- queued ${counts.queued} · running ${counts.running} · interrupted ${counts.interrupted} · failed ${counts.failed} · completed ${counts.completed}`,
      '',
      ...(rows.length > 0 ? rows.map((record) => jobLine(record, 'zh')) : ['暂无任务记录。']),
      '',
      '用 `/jobs show <消息ID>` 查看 checkpoint；只对 failed / interrupted 使用 `/jobs retry <消息ID>`。',
    ].join('\n'),
    [
      '**Job reconciliation**',
      `- queued ${counts.queued} · running ${counts.running} · interrupted ${counts.interrupted} · failed ${counts.failed} · completed ${counts.completed}`,
      '',
      ...(rows.length > 0 ? rows.map((record) => jobLine(record, 'en')) : ['No job records.']),
      '',
      'Use `/jobs show <message-id>` for its checkpoint; `/jobs retry <message-id>` is limited to failed/interrupted jobs.',
    ].join('\n'),
  );
}

function jobLine(record: JobRecord, locale: 'zh' | 'en'): string {
  const preview = jobPreview(record.message.content);
  const stage = jobPreview(record.checkpoint?.detail ?? record.checkpoint?.stage ?? '-');
  return locale === 'zh'
    ? `- **${record.message.messageId}** · **${record.state}** · ${stage} · ${preview}`
    : `- **${record.message.messageId}** · **${record.state}** · ${stage} · ${preview}`;
}

function jobDetail(record: JobRecord, locale: 'zh' | 'en'): string {
  const lines = locale === 'zh'
    ? ['**任务详情**', `- 消息 ID：\`${record.message.messageId}\``, `- 状态：**${record.state}**`, `- 尝试次数：${record.attempts}`]
    : ['**Job details**', `- Message ID: \`${record.message.messageId}\``, `- State: **${record.state}**`, `- Attempts: ${record.attempts}`];
  if (record.runId) lines.push(`- run: \`${record.runId}\``);
  if (record.checkpoint) {
    lines.push(`- checkpoint: **${record.checkpoint.stage}**${record.checkpoint.detail ? ` · ${jobPreview(record.checkpoint.detail)}` : ''}`);
  }
  if (record.error) lines.push(`- ${locale === 'zh' ? '错误' : 'Error'}: ${jobPreview(record.error)}`);
  lines.push('', `${locale === 'zh' ? '消息摘要' : 'Message preview'}: ${jobPreview(record.message.content)}`);
  return lines.join('\n');
}

function jobPreview(text: string): string {
  return truncateUtf8Safe(redactSecrets(text), 240)
    .replaceAll('`', '\\`')
    .replaceAll(/\s+/gu, ' ');
}

async function handleStop(_args: string, ctx: CommandContext): Promise<void> {
  const scopes = reachableScopes({
    chatId: ctx.chatId,
    chatMode: ctx.chatMode,
    ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
    ...(ctx.senderId ? { senderId: ctx.senderId } : {}),
  });
  // Side by side: a dsh that no longer answers must not keep the tasks from being stopped.
  const pausing = ctx.pauseGoals?.(scopes).catch((error: unknown) => {
    log.warn('goal', 'pause-failed', { reason: error instanceof Error ? error.message : String(error) });
    return 0;
  });
  let stopped = 0;
  for (const scope of scopes) stopped += await ctx.activeRuns.interrupt(scope);
  if (await pausing) {
    await reply(ctx, '已停止，目标已暂停。发 `/goal resume` 继续。', 'Stopped, and the goal is paused. Send `/goal resume` to continue.');
    return;
  }
  await reply(
    ctx,
    stopped > 0
      ? `已请求终止当前及切换前隔离 scope 的全部 ${String(stopped)} 个任务。`
      : '当前及切换前隔离 scope 均没有运行中的任务。',
    stopped > 0
      ? `Requested termination of all ${String(stopped)} task(s) in the current and previously selected isolation scopes.`
      : 'No tasks are running in the current or previously selected isolation scopes.',
  );
}

async function handleTimeout(args: string, ctx: CommandContext): Promise<void> {
  const input = args.trim();
  const effectiveMs = ctx.runPolicies.get(ctx.scope) ?? ctx.defaultRunTimeoutMs;

  if (!input) {
    const minutes = effectiveMs > 0 ? Math.round(effectiveMs / 60_000) : 0;
    await reply(
      ctx,
      minutes > 0
        ? `当前会话空闲超时：持续无活动事件 ${minutes} 分钟才终止。可用 \`/timeout <N|off|default>\` 调整。`
        : '当前会话空闲超时：关闭。',
      minutes > 0
        ? `Session idle timeout: stop after ${minutes} minutes without activity events. Use \`/timeout <N|off|default>\` to change it.`
        : 'Session idle timeout: off.',
    );
    return;
  }

  if (input === 'off') {
    ctx.runPolicies.set(ctx.scope, 0);
    await reply(ctx, '已关闭当前会话空闲超时。', 'Disabled the session idle timeout.');
    return;
  }

  if (input === 'default') {
    ctx.runPolicies.clear(ctx.scope);
    await reply(ctx, '已恢复默认空闲超时。', 'Restored the default idle timeout.');
    return;
  }

  const minutes = Number(input);
  if (!Number.isInteger(minutes) || minutes <= 0) {
    await reply(ctx, '用法：`/timeout <N|off|default>`，N 为大于 0 的分钟数。', 'Usage: `/timeout <N|off|default>`, where N is a positive number of minutes.');
    return;
  }

  ctx.runPolicies.set(ctx.scope, minutes * 60_000);
  await reply(ctx, `已设置当前会话空闲超时：持续无活动事件 ${minutes} 分钟才终止。`, `Set the session idle timeout to ${minutes} minutes without activity events.`);
}

async function handleConcurrency(args: string, ctx: CommandContext): Promise<void> {
  const input = args.trim();
  const effective = ctx.concurrencyStore.get(ctx.scope) ?? ctx.defaultScopeConcurrency;

  if (!input) {
    await reply(
      ctx,
      `当前 scope 的并行任务数：**${String(effective)}**。可用 \`/concurrency <N|default>\` 调整（N ≥ 1）。`,
      `Parallel tasks for this scope: **${String(effective)}**. Use \`/concurrency <N|default>\` to change it (N ≥ 1).`,
    );
    return;
  }

  if (input === 'default') {
    ctx.concurrencyStore.clear(ctx.scope);
    await reply(ctx, `已恢复默认并行任务数（${String(ctx.defaultScopeConcurrency)}）。`, `Restored the default parallel-task limit (${String(ctx.defaultScopeConcurrency)}).`);
    return;
  }

  const n = Number(input);
  if (!Number.isInteger(n) || n < 1) {
    await reply(ctx, '用法：`/concurrency <N|default>`，N 为大于等于 1 的整数。', 'Usage: `/concurrency <N|default>`, where N is an integer of at least 1.');
    return;
  }

  ctx.concurrencyStore.set(ctx.scope, n);
  await reply(ctx, `已设置当前 scope 的并行任务数：**${String(n)}**。`, `Set parallel tasks for this scope to **${String(n)}**.`);
}

const PERMISSION_LABELS: Record<PermissionPolicy, { zh: string; en: string; effectZh: string; effectEn: string }> = {
  ask: {
    zh: '每次询问', en: 'ask every time',
    effectZh: '高风险操作会先发卡片等你批准。', effectEn: 'High-risk actions wait for your approval card.',
  },
  allow: {
    zh: '自动放行工具', en: 'auto-allow tools',
    effectZh: '工具审批自动通过；计划确认和 dsh 文件沙箱仍然有效。',
    effectEn: 'Tool approvals pass automatically; plan approval and the dsh file sandbox still apply.',
  },
  deny: {
    zh: '直接拒绝', en: 'always deny',
    effectZh: '高风险操作会被直接拒绝。', effectEn: 'High-risk actions are refused.',
  },
  bypass: {
    zh: '全部放行', en: 'bypass all permissions',
    effectZh: '⚠️ 所有命令直接执行：不发计划确认、不发工具审批、不受 dsh 文件沙箱限制。能给机器人发消息的人都能让它在这台主机上执行任意操作。',
    effectEn: '⚠️ Every command runs directly: no plan approval, no tool approval, no dsh file sandbox. Anyone who can message the bot can make it run anything on this host.',
  },
};

async function handlePermission(args: string, ctx: CommandContext): Promise<void> {
  const [rawPolicy = '', rawTarget = '', ...extra] = args.trim().split(/\s+/);
  const input = rawPolicy.toLowerCase();
  const permissions = ctx.permissions;
  if (!permissions) {
    await reply(ctx, '当前运行环境未启用工具权限策略存储。', 'Tool permission policy storage is not enabled in this runtime.');
    return;
  }
  if (!input) {
    const current = permissions.get(ctx.scope);
    const label = PERMISSION_LABELS[current];
    const global = PERMISSION_LABELS[permissions.global()];
    const inherits = permissions.inherits(ctx.scope);
    await reply(
      ctx,
      `当前会话的权限：**${label.zh}**（\`${current}\`${inherits ? '，跟随全局' : ''}）。${label.effectZh}\n全局默认：**${global.zh}**。`,
      `Permissions here: **${label.en}** (\`${current}\`${inherits ? ', from the global default' : ''}). ${label.effectEn}\nGlobal default: **${global.en}**.`,
    );
    return;
  }
  const follow = input === 'default';
  if ((!follow && !isPermissionPolicy(input)) || extra.length > 0 || (follow && rawTarget === 'global')) {
    await reply(
      ctx,
      '用法：`/permission [ask|allow|deny|bypass|default] [global|scope]`',
      'Usage: `/permission [ask|allow|deny|bypass|default] [global|scope]`',
    );
    return;
  }
  if (!(await requireAdmin(ctx))) return;
  if (rawTarget.toLowerCase() === 'global') {
    const policy = input as PermissionPolicy;
    await permissions.setGlobal(policy);
    const label = PERMISSION_LABELS[policy];
    await reply(
      ctx,
      `全局权限已设为 **${label.zh}**，对所有没有单独设置的会话立即生效。${label.effectZh}`,
      `Global permissions are now **${label.en}**, effective immediately in every conversation without its own setting. ${label.effectEn}`,
    );
    return;
  }
  const targetScope = rawTarget || ctx.scope;
  if (targetScope !== ctx.chatId && !targetScope.startsWith(`${ctx.chatId}:`)) {
    await reply(ctx, '只能修改当前聊天内的 scope。请从目标会话 `/status` 复制完整 scope。', 'You can only modify a scope in the current chat. Copy the full scope from the target session’s `/status`.');
    return;
  }
  await permissions.set(targetScope, follow ? undefined : input as PermissionPolicy);
  const label = PERMISSION_LABELS[permissions.get(targetScope)];
  const where = targetScope === ctx.scope
    ? { zh: '当前会话', en: 'This conversation' }
    : { zh: `scope \`${targetScope}\``, en: `Scope \`${targetScope}\`` };
  await reply(
    ctx,
    `${where.zh}的权限已设为 **${label.zh}**${follow ? '（跟随全局）' : ''}，立即生效。${label.effectZh}`,
    `${where.en} now uses **${label.en}**${follow ? ' (global default)' : ''}, effective immediately. ${label.effectEn}`,
  );
}

async function handleDensity(args: string, ctx: CommandContext): Promise<void> {
  const input = args.trim().toLowerCase();
  if (!input) {
    const current = ctx.densityStore?.get(ctx.scope) ?? 'standard';
    await reply(
      ctx,
      `当前卡片密度：**${current}**。可用 \`/density compact|standard|detailed\` 调整。`,
      `Current card density: **${current}**. Use \`/density compact|standard|detailed\` to change it.`,
    );
    return;
  }
  if (input === 'default') {
    ctx.densityStore?.clear(ctx.scope);
    await reply(ctx, '已恢复默认卡片密度。', 'Restored the default card density.');
    return;
  }
  const density: CardDensity | undefined = parseCardDensity(input);
  if (!density) {
    await reply(ctx, '用法：`/density [compact|standard|detailed|default]`', 'Usage: `/density [compact|standard|detailed|default]`');
    return;
  }
  ctx.densityStore?.set(ctx.scope, density);
  await reply(ctx, `已设置当前会话卡片密度：**${density}**。`, `Set this session’s card density to **${density}**.`);
}

async function handleExecutionMode(args: string, ctx: CommandContext): Promise<void> {
  const input = args.trim().toLowerCase();
  if (!ctx.executionModes) {
    await reply(ctx, '当前运行环境未启用执行模式存储。', 'Execution mode storage is unavailable in this runtime.');
    return;
  }
  if (!input) {
    const current = ctx.executionModes.get(ctx.scope);
    const actorId = ctx.senderId;
    if (ctx.channel.sendCard && actorId) {
      try {
        await ctx.channel.sendCard(ctx.chatId, renderExecutionModeCard({
          scope: ctx.scope,
          current,
          actorId,
        }), { replyTo: ctx.messageId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}) });
        return;
      } catch {
        // Preserve a complete text path when interactive cards are unavailable.
      }
    }
    await reply(ctx,
      `当前执行模式：**${current}**。可用 \`/mode quick|balanced|deep\` 切换；下一轮生效。`,
      `Current execution mode: **${current}**. Use \`/mode quick|balanced|deep\`; changes apply next turn.`);
    return;
  }
  if (input !== 'quick' && input !== 'balanced' && input !== 'deep') {
    await reply(ctx, '用法：`/mode [quick|balanced|deep]`', 'Usage: `/mode [quick|balanced|deep]`');
    return;
  }
  await ctx.executionModes.set(ctx.scope, input as ExecutionMode);
  await reply(ctx,
    `已将当前会话执行模式设为 **${input}**，从下一轮生效；正在运行的任务与现有上下文不受影响。`,
    `Set this session’s execution mode to **${input}** for the next turn. Active work and existing context are unchanged.`);
}

async function handleEffortAlias(args: string, ctx: CommandContext): Promise<void> {
  await reply(
    ctx,
    '`/effort` 是 `/mode` 的兼容别名，只控制任务执行强度；模型推理档位由模型适配器决定。',
    '`/effort` is a compatibility alias for `/mode`; it controls task execution intensity, not the model reasoning-effort setting.',
  );
  await handleExecutionMode(args, ctx);
}

async function handleAsk(args: string, ctx: CommandContext): Promise<void> {
  const question = args.trim();
  if (!question) {
    await reply(ctx, '用法：`/ask <问题>`', 'Usage: `/ask <question>`');
    return;
  }
  if (!ctx.questions) {
    await reply(ctx, '问答卡未启用（请确认 questions 已接线）。', 'Question cards are disabled (check the questions integration).');
    return;
  }
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const answer = await questionHandlerFor({
    questions: ctx.questions,
    channel: ctx.channel,
    chatId: ctx.chatId,
    scope: ctx.scope,
    ownerSessionId: ctx.sessions.getRaw(ctx.scope, cwd)?.sessionId ?? `workspace:${cwd}`,
    sendOptions: {
      replyTo: ctx.messageId,
      ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
    },
  })({
    kind: 'text',
    task: { cwd },
    question,
    id: '',
  });
  if (answer !== undefined) {
    const text = Array.isArray(answer) ? answer.join('、') : answer;
    // The question belongs to the workspace selected when its card was sent.
    // A later /cd must not redirect the answer into another project's history.
    ctx.sessions.recordExchange(ctx.scope, cwd, [text], undefined);
    await reply(ctx, '已记录你的回答，并写入会话上下文。', 'Recorded your answer in the session context.');
  } else {
    await reply(ctx, '未收到回答（卡片可能已超时或被忽略）。', 'No answer was received (the card may have expired or been ignored).');
  }
}

async function handleInvite(args: string, ctx: CommandContext): Promise<void> {
  const [kind, ...rest] = args.trim().split(/\s+/);
  const id = rest.join(' ').trim();

  // `/invite list` 为只读，保持开放；其余均为白名单写操作，仅管理员可执行
  // （首个扫码绑定的 operator 自动成为管理员）。未鉴权时 `/invite admin <自己的
  // open_id>` 即可自我提权并解锁 /key set、/provider、/notify，因此写操作必须
  // 与其他特权命令（/role、/notify、/model、/provider、/key）使用同一守卫。
  if (kind !== 'list' && !(await requireAdmin(ctx))) return;

  if (kind === 'list') {
    const snapshot = ctx.accessManager.snapshot();
    await reply(
      ctx,
      [
        '**访问白名单**',
        `users: ${snapshot.allowedUsers.join(', ') || '(空)'}`,
        `chats: ${snapshot.allowedChats.join(', ') || '(空)'}`,
        `admins: ${snapshot.admins.join(', ') || '(空)'}`,
      ].join('\n'),
      [
        '**Access allowlists**',
        `users: ${snapshot.allowedUsers.join(', ') || '(empty)'}`,
        `chats: ${snapshot.allowedChats.join(', ') || '(empty)'}`,
        `admins: ${snapshot.admins.join(', ') || '(empty)'}`,
      ].join('\n'),
    );
    return;
  }

  if (!kind || !id) {
    await reply(
      ctx,
      '用法：`/invite user|admin|group <id>`、`/invite list`、`/invite remove user|group <id>`',
      'Usage: `/invite user|admin|group <id>`, `/invite list`, or `/invite remove user|group <id>`',
    );
    return;
  }

  if (kind === 'user') {
    await ctx.accessManager.addUser(id);
    await reply(ctx, `已允许用户：\`${id}\``, `Allowed user: \`${id}\``);
    return;
  }

  if (kind === 'admin') {
    await ctx.accessManager.addAdmin(id);
    await reply(ctx, `已设为管理员：\`${id}\``, `Granted admin access to: \`${id}\``);
    return;
  }

  if (kind === 'group') {
    await ctx.accessManager.addChat(id);
    await reply(ctx, `已允许群聊：\`${id}\``, `Allowed group chat: \`${id}\``);
    return;
  }

  if (kind === 'remove') {
    const [sub, target] = rest;
    if (sub === 'user' && target) {
      await ctx.accessManager.removeUser(target);
      await reply(ctx, `已移除用户：\`${target}\``, `Removed user: \`${target}\``);
      return;
    }
    if (sub === 'group' && target) {
      await ctx.accessManager.removeChat(target);
      await reply(ctx, `已移除群聊：\`${target}\``, `Removed group chat: \`${target}\``);
      return;
    }
    await reply(ctx, '用法：`/invite remove user <id>` 或 `/invite remove group <chatId>`', 'Usage: `/invite remove user <id>` or `/invite remove group <chatId>`');
    return;
  }

  await reply(ctx, '未知 `/invite` 类型，请使用 user / admin / group / list / remove。', 'Unknown `/invite` type. Use user / admin / group / list / remove.');
}

async function requireAdmin(ctx: CommandContext): Promise<boolean> {
  if (!ctx.accessManager.isAdmin(ctx.senderId)) {
    await reply(ctx, '仅管理员可执行该操作。', 'Only admins can perform this operation.');
    return false;
  }
  return true;
}

/** Build the interactive config-wizard context from a command context. */
export function wizardContext(ctx: CommandContext): ConfigWizardContext {
  return {
    scope: ctx.scope,
    chatId: ctx.chatId,
    ...(ctx.threadId ? { thread: { threadId: ctx.threadId, replyTo: ctx.messageId } } : {}),
    senderId: ctx.senderId ?? '',
    channel: ctx.channel,
    dshConfig: ctx.dshConfig,
    accessManager: ctx.accessManager,
    models: ctx.models,
    wizards: ctx.wizardStore,
    defaultModel: ctx.defaultModel,
    ...(ctx.resolveDefaultModel ? { resolveDefaultModel: ctx.resolveDefaultModel } : {}),
    ...(ctx.setDefaultModelPreference ? { setDefaultModelPreference: ctx.setDefaultModelPreference } : {}),
    ...(ctx.secretService && ctx.senderId
      ? { requestSecret: (reference: string) => ctx.secretService!.request({
          scope: ctx.scope, chatId: ctx.chatId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
          ownerId: ctx.senderId!, target: 'dsh-credential', reference, purpose: '',
        }) }
      : {}),
  };
}

/** `/providers` and bare `/provider` open the interactive management hub. */
async function handleConfigHub(_args: string, ctx: CommandContext): Promise<void> {
  await showConfigHub(wizardContext(ctx));
}

/** Bare `/provider` opens the hub; subcommands keep the text interface. */
async function handleProviderDispatch(args: string, ctx: CommandContext): Promise<void> {
  if (!args.trim()) {
    await handleConfigHub(args, ctx);
    return;
  }
  await handleProvider(args, ctx);
}

/** Bare `/model` opens the hub; subcommands keep the text interface. */
async function handleModelDispatch(args: string, ctx: CommandContext): Promise<void> {
  if (!args.trim()) {
    await handleConfigHub(args, ctx);
    return;
  }
  await handleModel(args, ctx);
}

/** Bare `/key` opens the hub; subcommands keep the text interface. */
async function handleKeyDispatch(args: string, ctx: CommandContext): Promise<void> {
  if (!args.trim()) {
    await handleConfigHub(args, ctx);
    return;
  }
  await handleKey(args, ctx);
}

async function handleHelp(_args: string, ctx: CommandContext): Promise<void> {
  await reply(ctx, renderCommandHelp('zh'), renderCommandHelp('en'));
}

async function handleLanguage(args: string, ctx: CommandContext): Promise<void> {
  if (!ctx.languagePolicies) {
    await reply(ctx, '当前运行时未启用语言策略。', 'Language policy is unavailable in this runtime.');
    return;
  }
  const [action = 'show', field, value] = args.trim().split(/\s+/);
  if (action === 'show') {
    const policy = ctx.languagePolicies.get();
    await reply(ctx, `语言策略：UI=按查看者；普通文本=${policy.plain}；Agent=${policy.agent}`, `Language policy: UI=per viewer; plain=${policy.plain}; agent=${policy.agent}`);
    return;
  }
  if (!(await requireAdmin(ctx))) return;
  if (action === 'set' && field === 'plain' && (value === 'bilingual' || value === 'zh' || value === 'en')) {
    await ctx.languagePolicies.set({ plain: value });
  } else if (action === 'set' && field === 'agent' && (value === 'auto' || value === 'zh' || value === 'en')) {
    await ctx.languagePolicies.set({ agent: value });
  } else if (action === 'reset' && (field === undefined || field === 'all' || field === 'plain' || field === 'agent')) {
    await ctx.languagePolicies.reset(field ?? 'all');
  } else {
    await reply(ctx, '用法：`/language show|set plain <bilingual|zh|en>|set agent <auto|zh|en>|reset [plain|agent|all]`', 'Usage: `/language show|set plain <bilingual|zh|en>|set agent <auto|zh|en>|reset [plain|agent|all]`');
    return;
  }
  process.env.DSH_LARK_REPLY_LANG = ctx.languagePolicies.get().plain;
  await handleLanguage('show', ctx);
}

function parseSecretTarget(value: string | undefined): SecretTargetType | undefined {
  return value === 'dsh-credential' || value === 'app-secret' ? value : undefined;
}

async function handleSecret(args: string, ctx: CommandContext): Promise<void> {
  if (!ctx.secretService) {
    await reply(ctx, '当前运行时未启用安全密钥采集。', 'Secure secret collection is unavailable in this runtime.');
    return;
  }
  const [action, targetRaw, referenceRaw, ...purposeParts] = args.trim().split(/\s+/);
  const target = parseSecretTarget(targetRaw);
  const reference = referenceRaw?.trim();
  if (!target || !reference || !['status', 'set', 'remove'].includes(action ?? '')) {
    await reply(ctx, '用法：`/secret status|set|remove <dsh-credential|app-secret> <引用>`', 'Usage: `/secret status|set|remove <dsh-credential|app-secret> <reference>`');
    return;
  }
  if (action !== 'status' && !(await requireAdmin(ctx))) return;
  if (action === 'status') {
    const configured = await ctx.secretService.configured(target, reference);
    await reply(ctx, `${target} \`${reference}\`：${configured ? '已配置' : '未配置'}`, `${target} \`${reference}\`: ${configured ? 'configured' : 'not configured'}`);
    return;
  }
  if (action === 'remove') {
    const removed = await ctx.secretService.remove(target, reference);
    await reply(ctx, removed ? '✅ 密钥已删除。' : '该引用未配置密钥。', removed ? '✅ Secret removed.' : 'No secret is configured for that reference.');
    return;
  }
  if (!ctx.senderId) {
    await reply(ctx, '无法识别操作者，不能打开安全表单。', 'The operator cannot be identified, so the secure form cannot be opened.');
    return;
  }
  await ctx.secretService.request({ scope: ctx.scope, chatId: ctx.chatId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}), ownerId: ctx.senderId, target, reference, purpose: purposeParts.join(' ') || 'Configure a protected value' });
  await reply(ctx, '已发送仅限你提交的安全表单；请勿在普通消息中粘贴密钥。', 'A secure owner-only form was sent. Do not paste the secret into ordinary chat.');
}

const handlers: Record<string, Handler> = {
  '/new': handleNew,
  '/reset': handleNew,
  '/clear': handleNew,
  '/newg': handleNewGroup,
  '/cd': handleCd,
  '/ws': handleWs,
  '/status': handleStatus,
  '/jobs': handleJobs,
  '/version': handleVersion,
  '/upgrade': handleUpgrade,
  '/restart': handleRestart,
  '/doctor': handleDoctor,
  '/resume': handleResume,
  '/compact': handleCompact,
  '/goal': handleGoal,
  '/stop': handleStop,
  '/timeout': handleTimeout,
  '/concurrency': handleConcurrency,
  '/permission': handlePermission,
  '/isolation': handleIsolation,
  '/role': handleRole,
  '/notify': handleNotify,
  '/notifications': handleNotifications,
  '/channels': handleChannels,
  '/replies': handleReplies,
  '/retention': handleRetention,
  '/archive': handleArchive,
  '/density': handleDensity,
  '/mode': handleExecutionMode,
  '/effort': handleEffortAlias,
  '/config': handleConfigHub,
  '/model': handleModelDispatch,
  '/providers': handleConfigHub,
  '/provider': handleProviderDispatch,
  '/key': handleKeyDispatch,
  '/secret': handleSecret,
  '/language': handleLanguage,
  '/ask': handleAsk,
  '/invite': handleInvite,
  '/help': handleHelp,
  '/menu': handleMenu,
};

assertCommandCatalogMatches(Object.keys(handlers));

export async function tryHandleCommand(text: string, ctx: CommandContext): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return false;
  const command = trimmed.split(/\s/u, 1)[0]!;
  const handler = handlers[command];
  if (!handler) return false;
  await handler(trimmed.slice(command.length).trim(), ctx);
  return true;
}
