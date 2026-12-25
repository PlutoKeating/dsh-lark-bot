import { answerCardActions } from './card-callbacks.js';
import { createLarkChannel, type LarkChannel, type NormalizedMessage } from '@larksuite/channel';
import type { AgentAdapter } from '../adapters/types.js';
import type { ActiveRuns } from '../bot/active-runs.js';
import { ChannelHealthMonitor, type ChannelHealth } from './channel-health.js';
import type { ApprovalRegistry } from '../bot/approvals.js';
import type { DensityStore } from '../bot/density-store.js';
import type { ConcurrencyStore } from '../bot/concurrency-store.js';
import type { ModelStore } from '../bot/model-store.js';
import type { PendingQueue } from '../bot/pending-queue.js';
import type { QuestionRegistry } from '../bot/questions.js';
import type { RetentionStore } from '../bot/retention-store.js';
import type { RoleStore } from '../bot/role-store.js';
import type { RunPolicyStore } from '../bot/run-policy.js';
import type { WizardStore } from '../bot/wizard-store.js';
import type { IsolationStore } from '../bot/isolation-store.js';
import type { PlanApprovalRegistry } from '../bot/plan-approvals.js';
import {
  statusCardInputFor,
  tryHandleCommand,
  type CommandChannel,
  type CommandContext,
  wizardContext,
} from '../commands/index.js';
import { renderStatusCard } from '../card/status-card.js';
import {
  handleConfigHubAction,
  handleWizardCardAction,
} from '../commands/config-wizard.js';
import { extractQuestionAnswer } from '../card/question-card.js';
import type { AccessManager } from '../config/access-manager.js';
import type { DshProviderManager } from '../config/dsh-config.js';
import { isEventFresh } from '../config/security.js';
import { log } from '../core/logger.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { SessionStore } from '../session/store.js';
import type { SessionArchive } from '../session/archive.js';
import type { WorkspaceStore } from '../workspace/store.js';
import type { ChatBubbles } from './chat-bubbles.js';
import type { MessageReactions } from './message-reactions.js';
import { handleConsoleAction, isConsoleRequest } from '../commands/console.js';
import { COMMAND_CATALOG } from '../commands/catalog.js';
import { syncQuickCommands } from '../onboard/quick-commands.js';
import { configEnglish } from '../card/config-cards.js';
import { EXECUTION_MODE_NAMES } from '../card/execution-mode-card.js';
import { settleCard, type LocalizedText } from '../card/settled-card.js';
import { updateProgressText } from '../card/update-card.js';
import type { SendOptions } from './send-options.js';
import { adaptLarkChannel } from './lark-channel.js';
import {
  GroupMessagePoller,
  type GroupHistorySource,
} from './group-message-poller.js';
import type { ScopeDirectory } from './scope-directory.js';
import { createSdkLogger } from './sdk-logger.js';
import { isolatedScope, memberOwnerForScope } from './scope-isolation.js';
import { ReconnectNotifier } from './reconnect-notifier.js';
import type { BotHandoffGuard } from '../bot/handoff-guard.js';
import type { DurableQueuedMessage, JobLedger } from '../bot/job-ledger.js';
import type { DiagnosticFile, DiagnosticRequestSnapshot } from '../diagnostics/bundle.js';
import type { PermissionControl } from '../bot/permission-control.js';
import type { PermissionPolicyStore } from '../bot/permission-policy-store.js';
import type { NotificationPreference, NotificationPreferenceStore } from '../bot/notification-preference-store.js';
import type { NotificationChannelStore, OutboundSinkRegistry } from '../notify/sinks/index.js';
import type { ReplyPolicyStore } from '../bot/reply-policy-store.js';
import type { ExecutionModeStore } from '../bot/execution-mode-store.js';
import type { LanguagePolicyStore } from '../bot/language-policy-store.js';
import type { SecretRequestRegistry } from '../secret/registry.js';
import { renderSecretCard } from '../card/secret-card.js';
import type { NativeCommandResult } from '../adapters/types.js';
import type { ChannelRestart } from '../service/channel-restart.js';
import type { ChannelUpdateController } from '../upgrade/channel-update.js';

export type QueuedMessage = NormalizedMessage & { workspaceCwd: string };

/** Default SDK liveness ping timeout (seconds) before a stuck WS is reconnected. */
export const DEFAULT_CHANNEL_PING_TIMEOUT_SEC = 30;
/** Default app-level keepalive watchdog probe interval (ms). */
export const DEFAULT_CHANNEL_KEEPALIVE_MS = 15_000;

export interface StartChannelDeps {
  appId: string;
  appSecret: string;
  tenant: 'feishu' | 'lark';
  adapter: AgentAdapter;
  sessions: SessionStore;
  workspaces: WorkspaceStore;
  activeRuns: ActiveRuns;
  runPolicies: RunPolicyStore;
  concurrencyStore: ConcurrencyStore;
  defaultScopeConcurrency: number;
  retentionStore: RetentionStore;
  roleStore: RoleStore;
  isolationStore?: IsolationStore;
  scopeDirectory?: ScopeDirectory;
  /** Remembers which entries of Feishu's `/` list are the bot's own. */
  quickCommandsFile?: string;
  archiver: SessionArchive;
  defaultRetention: number;
  archiveMax: number;
  archiveMaxAgeDays: number;
  defaultRunTimeoutMs: number;
  accessManager: AccessManager;
  pending: PendingQueue<QueuedMessage>;
  approvals?: ApprovalRegistry;
  questions?: QuestionRegistry;
  plans?: PlanApprovalRegistry;
  densityStore?: DensityStore;
  permissionPolicies?: PermissionPolicyStore;
  permissions?: PermissionControl;
  chatBubbles?: ChatBubbles;
  /** Take a message into the running task; false when it has to wait as its own task. */
  steer?: (scope: string, message: QueuedMessage) => Promise<boolean>;
  reactions?: MessageReactions;
  notificationPreferences?: NotificationPreferenceStore;
  defaultNotificationPreference?: NotificationPreference;
  /** Configurable push-only outbound notification channels (issue #113). */
  notificationChannels?: NotificationChannelStore;
  /** Fan-out registry backed by `notificationChannels` (issue #113). */
  notificationSinks?: OutboundSinkRegistry;
  /** Route reconnect / crash / heartbeat fault classes to outbound sinks. */
  faultNotifier?: (scope: string, title: { zh: string; en: string }, detail?: string) => Promise<void>;
  replyPolicies?: ReplyPolicyStore;
  executionModes?: ExecutionModeStore;
  languagePolicies?: LanguagePolicyStore;
  secretRequests?: SecretRequestRegistry;
  channelUpdates?: Pick<ChannelUpdateController, 'check' | 'decide'>;
  restarts?: Pick<ChannelRestart, 'profile' | 'installed' | 'offer' | 'start' | 'decide'>;
  pauseGoals?: (scopes: readonly string[]) => Promise<number>;
  nativeCommand?: (
    target: Pick<CommandContext, 'scope' | 'chatId' | 'messageId' | 'chatMode' | 'senderId'>,
    line: string,
    options: { create: boolean },
  ) => Promise<NativeCommandResult | undefined>;
  models: ModelStore;
  wizardStore: WizardStore;
  dshConfig: DshProviderManager;
  defaultWorkspace: string;
  defaultModel: string;
  /** Resolve role/profile/dsh/env precedence without a per-scope override. */
  resolveDefaultModel?: (scope: string) => Promise<string | undefined>;
  /**
   * Persist the admin-chosen default model into the bridge profile
   * preferences so new sessions honor `/model default` even when a profile
   * preference currently shadows dsh's agent-default-model.
   */
  setDefaultModelPreference?: (model: string) => Promise<void>;
  accessDefaultDeny?: boolean;
  eventFreshnessMs?: number;
  groupNoAt?: boolean;
  groupPollMs?: number;
  /** Trusted fleet lookup for inbound bot-to-bot @ handoffs. */
  isTrustedBot?: (openId: string) => Promise<boolean>;
  botHandoffMax?: number;
  handoffGuard?: Pick<BotHandoffGuard, 'recordHuman' | 'recordBot'>;
  jobs?: JobLedger;
  /** Injectable history source for deterministic tests. */
  groupHistorySource?: GroupHistorySource;
  createDiagnosticBundle?: (request: DiagnosticRequestSnapshot) => Promise<DiagnosticFile>;
  stopGraceMs?: number;
  createChannel?: typeof createLarkChannel;
  /**
   * Channel liveness watchdog (issue #108). The SDK's `wsConfig.pingTimeout`
   * (seconds) force-reconnects the WebSocket when no inbound frame arrives
   * after the last ping; the app-level `keepalive` watchdog probes and
   * force-reconnects, and calls {@link onChannelUnrecoverable} when even a
   * forced reconnect fails. Both default to an enabled, bounded policy.
   */
  channelPingTimeoutSec?: number;
  channelKeepalive?: boolean;
  channelKeepaliveMs?: number;
  channelHealthPollMs?: number;
  /**
   * Called when the persistent channel is unrecoverable (even a forced
   * reconnect failed). The engine should exit non-zero so the managed service /
   * guardian restarts it. Optional so tests can omit it.
   */
  onChannelUnrecoverable?: (error: unknown) => void;
}

export interface BridgeChannel {
  channel: LarkChannel;
  disconnect(): Promise<void>;
  /** Live channel-readiness snapshot (issue #108). */
  channelHealth?: () => ChannelHealth;
  /** What a slash command from this person in this conversation would work with; undefined for an unknown scope. */
  commandContextFor(scope: string, senderId: string | undefined): CommandContext | undefined;
}

export async function startChannel(deps: StartChannelDeps): Promise<BridgeChannel> {
  const accessPolicy = () => {
    const { allowedUsers, allowedChats } = deps.accessManager.snapshot();
    return {
      dmMode: allowedUsers.length > 0
        ? 'allowlist' as const
        : deps.accessDefaultDeny === true ? 'disabled' as const : 'open' as const,
      dmAllowlist: allowedUsers,
      groupAllowlist: allowedChats,
    };
  };
  const channel = (deps.createChannel ?? createLarkChannel)({
    appId: deps.appId,
    appSecret: deps.appSecret,
    domain:
      deps.tenant === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn',
    source: 'dsh-lark-bot',
    logger: createSdkLogger(),
    policy: {
      ...accessPolicy(),
      // Reply-to-question messages in groups intentionally do not require an
      // @mention. The bridge applies the normal mention gate after it has had
      // a chance to match the replied card message id.
      requireMention: false,
      respondToMentionAll: false,
    },
    safety: {
      chatQueue: { enabled: false },
    },
    outbound: {
      streamThrottleMs: 400,
    },
    includeRawEvent: true,
    resolveChatMode: true,
    handshakeTimeoutMs: 8_000,
    httpTimeoutMs: 30_000,
    respectProxyEnv: true,
    // Issue #108: detect a half-open WebSocket (TCP ESTABLISHED but Feishu no
    // longer delivering). `pingTimeout` force-reconnects when no inbound frame
    // arrives after the last ping; the app-level `keepalive` probes and
    // force-reconnects, and `onUnrecoverable` fires when even that fails so the
    // engine can exit and let the managed service / guardian restart it.
    wsConfig: { pingTimeout: deps.channelPingTimeoutSec ?? DEFAULT_CHANNEL_PING_TIMEOUT_SEC },
    keepalive: {
      enabled: deps.channelKeepalive ?? true,
      intervalMs: deps.channelKeepaliveMs ?? DEFAULT_CHANNEL_KEEPALIVE_MS,
      onUnrecoverable: (error) => {
        log.fail('channel', 'unrecoverable', {
          error: error instanceof Error ? error.message : String(error),
        });
        deps.onChannelUnrecoverable?.(error);
      },
    },
  });

  const channelHealth = new ChannelHealthMonitor(channel, {
    ...(deps.channelHealthPollMs !== undefined ? { pollMs: deps.channelHealthPollMs } : {}),
  });

  const adapted = adaptLarkChannel(channel);
  const streaming = deps.chatBubbles?.watch(adapted) ?? adapted;
  const commandChannel: CommandChannel = streaming;
  const reconnectNotifier = new ReconnectNotifier(
    commandChannel,
    deps.scopeDirectory,
    Date.now,
    deps.jobs
      ? (scope) => {
          const cwd = deps.workspaces.cwdFor(scope) ?? deps.defaultWorkspace;
          const counts = deps.jobs!.counts(scope, cwd);
          return {
            zhCn: `账本对账：queued ${counts.queued} · running ${counts.running} · interrupted ${counts.interrupted} · failed ${counts.failed}；详情见 \`/jobs\`。`,
            enUs: `Ledger reconciliation: queued ${counts.queued} · running ${counts.running} · interrupted ${counts.interrupted} · failed ${counts.failed}; use \`/jobs\` for details.`,
          };
        }
      : undefined,
    deps.faultNotifier,
  );
  const isolationStore = deps.isolationStore ?? EMPTY_ISOLATION_STORE;
  let groupPoller: GroupMessagePoller | undefined;

  const commandContext = (
    target: Pick<
      CommandContext,
      'scope' | 'chatId' | 'messageId' | 'threadId' | 'chatMode' | 'isolationMode' | 'senderId'
    >,
  ): CommandContext => {
    const { scope } = target;
    return {
      ...target,
      isolationStore,
      sessions: deps.sessions,
      workspaces: deps.workspaces,
      activeRuns: deps.activeRuns,
      runPolicies: deps.runPolicies,
      concurrencyStore: deps.concurrencyStore,
      defaultScopeConcurrency: deps.defaultScopeConcurrency,
      retentionStore: deps.retentionStore,
      roleStore: deps.roleStore,
      scopeDirectory: deps.scopeDirectory ?? EMPTY_SCOPE_DIRECTORY,
      archiver: deps.archiver,
      defaultRetention: deps.defaultRetention,
      archiveMax: deps.archiveMax,
      archiveMaxAgeDays: deps.archiveMaxAgeDays,
      defaultRunTimeoutMs: deps.defaultRunTimeoutMs,
      accessManager: deps.accessManager,
      isChatAdministrator: async (chatId: string, userId: string) => {
        const response = await channel.rawClient.im.v1.chat.get({
          params: { user_id_type: 'open_id' },
          path: { chat_id: chatId },
        });
        const chat = response.data;
        return chat?.owner_id === userId || chat?.user_manager_id_list?.includes(userId) === true;
      },
      approvals: deps.approvals,
      questions: deps.questions,
      ...(deps.plans ? { plans: deps.plans } : {}),
      densityStore: deps.densityStore,
      ...(deps.permissions ? { permissions: deps.permissions } : {}),
      ...(deps.notificationPreferences ? { notificationPreferences: deps.notificationPreferences } : {}),
      ...(deps.defaultNotificationPreference
        ? { defaultNotificationPreference: deps.defaultNotificationPreference }
        : {}),
      ...(deps.notificationChannels ? { notificationChannels: deps.notificationChannels } : {}),
      ...(deps.notificationSinks ? { notificationSinks: deps.notificationSinks } : {}),
      ...(deps.replyPolicies ? { replyPolicies: deps.replyPolicies } : {}),
      ...(deps.executionModes ? { executionModes: deps.executionModes } : {}),
      ...(deps.languagePolicies ? { languagePolicies: deps.languagePolicies } : {}),
      models: deps.models,
      wizardStore: deps.wizardStore,
      dshConfig: deps.dshConfig,
      channel: commandChannel,
      defaultWorkspace: deps.defaultWorkspace,
      ...(deps.jobs
        ? {
            jobs: deps.jobs,
            requeueJob: async (messageId: string, jobScope: string, workspaceCwd: string) => {
              const record = await deps.jobs!.retry(messageId, jobScope, workspaceCwd);
              if (!record) return false;
              deps.pending.push(jobScope, queuedMessageFromDurable(record.message));
              return true;
            },
          }
        : {}),
      ...(deps.createDiagnosticBundle
        ? { createDiagnosticBundle: deps.createDiagnosticBundle }
        : {}),
      defaultModel: deps.defaultModel,
      ...(deps.resolveDefaultModel
        ? { resolveDefaultModel: () => deps.resolveDefaultModel!(scope) }
        : {}),
      ...(deps.setDefaultModelPreference
        ? { setDefaultModelPreference: deps.setDefaultModelPreference }
        : {}),
      ...(deps.secretRequests
        ? { secretService: {
            request: async (input: Parameters<NonNullable<CommandContext['secretService']>['request']>[0]) => {
              const request = deps.secretRequests!.register({
                scope: input.scope, ownerId: input.ownerId, target: input.target,
                reference: input.reference, purpose: input.purpose,
              });
              const view = deps.secretRequests!.get(input.scope, request.id)!;
              try {
                await commandChannel.sendCard(input.chatId, renderSecretCard(view), {
                  // Feishu puts a card into a topic only as a reply to a message there.
                  ...(input.threadId ? { threadId: input.threadId, replyTo: target.messageId } : {}),
                });
              } catch (error) {
                deps.secretRequests!.cancel(input.scope, request.id);
                throw error;
              }
              return { saved: request.promise.then(({ ok }) => ok) };
            },
            configured: (target: Parameters<NonNullable<CommandContext['secretService']>['configured']>[0], reference: string) => deps.secretRequests!.configured(target, reference),
            remove: (target: Parameters<NonNullable<CommandContext['secretService']>['remove']>[0], reference: string) => deps.secretRequests!.remove(target, reference),
          } }
        : {}),
      ...(deps.channelUpdates ? { channelUpdates: deps.channelUpdates } : {}),
      ...(deps.restarts ? { restarts: deps.restarts } : {}),
      ...(deps.pauseGoals ? { pauseGoals: deps.pauseGoals } : {}),
      ...(deps.nativeCommand
        ? { nativeCommand: (line: string, options: { create: boolean }) => deps.nativeCommand!(target, line, options) }
        : {}),
    };
  };

  deps.accessManager.subscribe(() => channel.updatePolicy(accessPolicy()));

  /** The SDK applies the allowlists to messages only, not to buttons and menus. */
  const mayUseBot = (chatMode: string | undefined, chatId: string, openId: string): boolean => {
    const { allowedUsers, allowedChats } = deps.accessManager.snapshot();
    if (chatMode === 'p2p') return allowedUsers.length === 0 ? deps.accessDefaultDeny !== true : allowedUsers.includes(openId);
    return allowedChats.length === 0 || allowedChats.includes(chatId);
  };

  const processMessage = async (
    msg: NormalizedMessage,
    alreadyClaimed = false,
  ): Promise<void> => {
    channelHealth.observeMessage();
    if (groupPoller && !alreadyClaimed && !groupPoller.claim(msg.messageId)) return;
    const chatMode = msg.chatMode ?? msg.chatType;
    const botSender = msg.senderType === 'bot';
    if (msg.senderType && msg.senderType !== 'user' && !botSender) return;
    const isolationMode = isolationStore.get(msg.chatId);
    // A peer bot has no human owner who could operate member-owned approval /
    // question cards. Keep its handoff in this instance's group/topic scope;
    // each bot instance is already isolated by its bridge profile.
    const effectiveIsolationMode = botSender && isolationMode === 'member'
      ? 'topic'
      : isolationMode;
    const scope = isolatedScope({
      chatId: msg.chatId,
      chatMode,
      ...(msg.threadId ? { threadId: msg.threadId } : {}),
      ...(msg.senderId ? { senderId: msg.senderId } : {}),
    }, effectiveIsolationMode);
    if (
      deps.eventFreshnessMs !== undefined &&
      deps.eventFreshnessMs > 0 &&
      !isEventFresh(msg.createTime, deps.eventFreshnessMs)
    ) {
      log.warn('channel', 'stale-message-dropped', {
        scope,
        ageMs: Date.now() - msg.createTime,
      });
      return;
    }
    if (msg.senderType === 'user') await deps.handoffGuard?.recordHuman(msg.chatId);
    if (botSender) {
      if (!msg.mentionedBot || !msg.senderId || !await deps.isTrustedBot?.(msg.senderId)) return;
      const decision = await deps.handoffGuard?.recordBot(
        msg.chatId,
        msg.messageId,
        deps.botHandoffMax ?? 6,
      );
      if (decision && !decision.allowed) {
        if (decision.firstTrip) {
          await commandChannel.sendMarkdown(
            msg.chatId,
            bilingualMarkdown(
              `🛑 机器人连续协作已达到 ${deps.botHandoffMax ?? 6} 轮上限。请由任一成员发言后再继续。`,
              `🛑 Bot-to-bot collaboration reached the ${deps.botHandoffMax ?? 6}-turn limit. A member must speak before it can continue.`,
            ),
          );
        }
        return;
      }
    }
    const repliedQuestion = msg.replyToMessageId
      ? deps.questions?.pendingForMessage(msg.replyToMessageId)
      : undefined;
    if (
      chatMode !== 'p2p' &&
      !msg.mentionedBot &&
      deps.groupNoAt !== true &&
      repliedQuestion === undefined
    ) {
      return;
    }
    if (
      chatMode !== 'p2p' &&
      !msg.mentionedBot &&
      deps.groupNoAt === true &&
      repliedQuestion === undefined
    ) {
      const access = deps.accessManager.snapshot();
      if (
        !msg.senderId ||
        !access.allowedUsers.includes(msg.senderId) ||
        (access.allowedChats.length > 0 && !access.allowedChats.includes(msg.chatId))
      ) return;
    }
    if (repliedQuestion) {
      const answer = textualReplyAnswer(msg.rawContentType, msg.content);
      if (!canAnswerQuestionScope(
        repliedQuestion.scope,
        msg.chatId,
        msg.threadId,
        msg.senderId,
      )) {
        await commandChannel.sendMarkdown(
          msg.chatId,
          bilingualMarkdown('⛔ 不能回答其他成员或其他话题的问答卡。', '⛔ You cannot answer another member’s or another topic’s question card.'),
          { replyTo: msg.messageId },
        );
        return;
      }
      if (answer === undefined) {
        await commandChannel.sendMarkdown(
          msg.chatId,
          bilingualMarkdown('请直接回复一条非空文字作为答案。', 'Reply with non-empty text as your answer.'),
          { replyTo: msg.messageId },
        );
        return;
      }
      deps.questions?.resolve(repliedQuestion.scope, repliedQuestion.id, answer);
      return;
    }
    deps.scopeDirectory?.register(
      scope,
      msg.chatId,
      msg.threadId,
      chatMode,
      msg.messageId,
      msg.senderId,
    );
    const context = commandContext({
      scope,
      chatId: msg.chatId,
      messageId: msg.messageId,
      threadId: msg.threadId,
      chatMode,
      isolationMode: effectiveIsolationMode,
      senderId: msg.senderId,
    });

    if (!botSender && msg.rawContentType === 'text') {
      // A waiting task needs this text: it cannot read an inserted message
      // before its question or plan has been answered.
      const text = msg.content.trim();
      const question = deps.questions?.latestPending(scope);
      if (question && text && !text.startsWith('/')) {
        deps.questions?.resolve(scope, question.id, text);
        void deps.reactions?.set(msg.messageId, 'Get');
        return;
      }
      if (text && !text.startsWith('/') && !isConsoleRequest(text) && deps.plans?.answerLatest(scope, text)) {
        void deps.reactions?.set(msg.messageId, 'Get');
        return;
      }
    }
    const request = isConsoleRequest(msg.content) ? '/menu' : msg.content;
    const handled = botSender ? false : await tryHandleCommand(request, context).catch(async (error: unknown) => {
      // A failing command must surface to the user, not be silently
      // forwarded to the agent (which would reply with an unrelated agent
      // error and look like the command does not exist).
      log.fail('channel-command', error, { scope });
      try {
        await commandChannel.sendMarkdown(
          msg.chatId,
          bilingualMarkdown(
            `⚠️ 命令执行失败：${error instanceof Error ? error.message : String(error)}`,
            `⚠️ Command failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
          { replyTo: msg.messageId },
        );
      } catch {
        // best effort
      }
      return true;
    });
    if (!handled) {
      // While a run is flushing, a new message is
      // not processed immediately. Acknowledge the queue position so the
      // user always knows the message was received and will be worked on.
      const queued = deps.pending.size(scope);
      const busy = queued > 0 || deps.pending.isFlushing(scope);
      const workspaceCwd = deps.workspaces.cwdFor(scope) ?? deps.defaultWorkspace;
      const queuedMessage = botSender
        ? {
            ...msg,
            content: `[来自可信机器人 ${msg.senderName ?? msg.senderId} 的交接]\n${msg.content}`,
            workspaceCwd,
          }
        : { ...msg, workspaceCwd };
      if (deps.jobs) {
        const durableMessage = durableMessageFor(queuedMessage, scope);
        const dedupeWindowMs = deps.replyPolicies?.get(scope).dedupeWindowMs ?? 0;
        let inserted: boolean;
        try {
          if (dedupeWindowMs > 0) {
            const admission = await deps.jobs.enqueueWithDeduplication(durableMessage, dedupeWindowMs);
            if (admission === 'message-id-duplicate') return;
            if (admission === 'content-duplicate') {
              await commandChannel.sendMarkdown(
                msg.chatId,
                bilingualMarkdown(
                  `↩️ 检测到 ${String(dedupeWindowMs / 1_000)} 秒内同一发送者的近似重复任务，本次未重复执行。`,
                  `↩️ Detected a near-duplicate task from the same sender within ${String(dedupeWindowMs / 1_000)} seconds; it was not run again.`,
                ),
                { replyTo: msg.messageId, ...(msg.threadId ? { threadId: msg.threadId } : {}) },
              );
              return;
            }
            inserted = true;
          } else {
            inserted = await deps.jobs.enqueue(durableMessage);
          }
        } catch (error) {
          log.fail('job-ledger', error, { step: 'enqueue', messageId: msg.messageId, scope });
          await commandChannel.sendMarkdown(
            msg.chatId,
            bilingualMarkdown(
              `⚠️ 消息 \`${msg.messageId}\` 未能写入持久任务账本，因此没有接收或执行。请检查本机存储后重新发送；本次不会在后台悄悄运行。`,
              `⚠️ Message \`${msg.messageId}\` could not be written to the durable job ledger, so it was not accepted or executed. Check local storage and resend it; this attempt will not run silently in the background.`,
            ),
            { replyTo: msg.messageId, ...(msg.threadId ? { threadId: msg.threadId } : {}) },
          ).catch((noticeError) => log.fail('job-ledger', noticeError, {
            step: 'enqueue-failure-notice',
            messageId: msg.messageId,
          }));
          return;
        }
        if (!inserted) return;
      }
      void deps.reactions?.set(msg.messageId, 'OneSecond');
      if (await deps.steer?.(scope, queuedMessage)) return;
      if (busy) {
        await commandChannel.sendMarkdown(
          msg.chatId,
          bilingualMarkdown(
            `⏳ 已排队（第 ${queued + 1} 条），当前任务结束后开始。`,
            `⏳ Queued (position ${queued + 1}); it starts when the current task finishes.`,
          ),
          { replyTo: msg.messageId },
        );
      }
      deps.pending.push(scope, queuedMessage);
    }
  };

  if (deps.groupNoAt && deps.scopeDirectory) {
    groupPoller = new GroupMessagePoller({
      pollIntervalMs: deps.groupPollMs ?? 3_000,
      freshnessMs: deps.eventFreshnessMs ?? 600_000,
      source: deps.groupHistorySource ?? larkGroupHistorySource(channel),
      knownChats: () => deps.scopeDirectory?.knownChats() ?? [],
      access: () => deps.accessManager.snapshot(),
      onMessage: (message) => processMessage(message, true),
    });
  }

  const answerCardAction = answerCardActions(channel);
  channel.on({
    message: processMessage,
    cardAction: (event) => answerCardAction(event.messageId, async () => {
      const value =
        event.action.value && typeof event.action.value === 'object'
          ? (event.action.value as Record<string, unknown>)
          : undefined;
      const command = typeof value?.cmd === 'string' ? value.cmd : undefined;
      log.info('card-action', 'received', {
        chatId: event.chatId,
        messageId: event.messageId,
        operatorId: event.operator?.openId,
        command,
      });
      const threadId = cardActionThreadId(event.raw);
      const currentScope = isolatedScope({
        chatId: event.chatId,
        chatMode: threadId ? 'topic' : 'group',
        ...(threadId ? { threadId } : {}),
        ...(event.operator?.openId ? { senderId: event.operator.openId } : {}),
      }, isolationStore.get(event.chatId));
      const requestedScope = typeof value?.scope === 'string' ? value.scope : undefined;
      if (
        requestedScope !== undefined &&
        !canOperateCardScope(requestedScope, event.chatId, event.operator?.openId)
      ) {
        return toast('error', '不能操作其他成员的隔离会话', 'You cannot operate another member’s isolated session');
      }
      const scope = requestedScope ?? currentScope;
      const entry = deps.scopeDirectory?.entry(scope) ?? deps.scopeDirectory?.entry(event.chatId);
      if (!mayUseBot(entry?.chatMode, event.chatId, event.operator.openId)) {
        return toast('error', '没有使用权限', 'You are not allowed to use this bot');
      }
      const actionContext = (): CommandContext => commandContext({
        scope,
        chatId: event.chatId,
        messageId: event.messageId,
        threadId,
        chatMode: entry?.chatMode ?? (threadId ? 'topic' : 'group'),
        isolationMode: isolationStore.get(event.chatId),
        senderId: event.operator.openId,
      });
      if (value?.cmd === 'channel-upgrade') {
        const actorId = event.operator?.openId;
        const boundActor = typeof value.actorId === 'string' ? value.actorId : undefined;
        const offerId = typeof value.offerId === 'string' ? value.offerId : undefined;
        const decision = value.decision === 'confirm' ? 'confirm' : value.decision === 'cancel' ? 'cancel' : undefined;
        if (
          !deps.channelUpdates || !actorId || actorId !== boundActor || !offerId || !decision ||
          !deps.accessManager.isAdmin(actorId)
        ) {
          return toast('error', '此更新卡无效或无权操作', 'This update card is invalid or unauthorized');
        }
        const outcome = await deps.channelUpdates.decide({
          offerId,
          scope,
          actorId,
          decision,
          route: {
            chatId: event.chatId,
            messageId: event.messageId,
            ...(threadId ? { threadId } : {}),
            requesterId: actorId,
          },
        });
        const settle = (text: LocalizedText): void => { void settleCard(channel, event.messageId, text); };
        switch (outcome.kind) {
          case 'stale':
            settle({ zh: '此更新卡已失效，请重新发送 /upgrade', en: 'This update card is stale; send /upgrade again' });
            return toast('error', '此更新卡已失效', 'This card is stale');
          case 'failed':
            settle({ zh: '⚠️ 更新启动失败，请重新发送 /upgrade', en: '⚠️ The update failed to start; send /upgrade again' });
            return toast('error', '更新启动失败', 'Failed to start');
          case 'busy':
            settle(updateProgressText(outcome.targetVersion, outcome.startedAt));
            return toast('info', '已有更新正在进行', 'An update is already running');
          case 'cancelled':
            settle({ zh: '已取消更新', en: 'Update cancelled' });
            return toast('info', '已取消', 'Cancelled');
          case 'started':
            settle(updateProgressText(outcome.targetVersion, new Date().toISOString()));
            return toast('success', '已开始更新', 'Update started');
        }
      }
      if (value?.cmd === 'restart') {
        const actorId = event.operator?.openId;
        if (!deps.restarts || !actorId || actorId !== value.actorId || !deps.accessManager.isAdmin(actorId)) {
          return toast('error', '只有发起重启的管理员能点', 'Only the admin who asked can use this card');
        }
        const outcome = await deps.restarts.decide({
          offerId: String(value.offerId),
          scope,
          actorId,
          decision: value.decision === 'confirm' ? 'confirm' : 'cancel',
          route: { chatId: event.chatId, messageId: event.messageId, ...(threadId ? { threadId } : {}) },
        });
        if (outcome === 'stale') return toast('error', '此卡已失效，请重新发送 /restart', 'This card is stale; send /restart again');
        void settleCard(channel, event.messageId, outcome === 'started'
          ? { zh: '🔄 正在重启，好了告诉你', en: '🔄 Restarting; you will hear back when it is done' }
          : { zh: '已取消重启', en: 'Restart cancelled' });
        return outcome === 'started' ? toast('success', '开始重启', 'Restarting') : toast('info', '已取消', 'Cancelled');
      }
      if ((value?.cmd === 'secret-submit' || value?.cmd === 'secret-cancel') && deps.secretRequests) {
        const id = typeof value.id === 'string' ? value.id : '';
        const receipt = value.cmd === 'secret-cancel'
          ? deps.secretRequests.cancel(scope, id, event.operator?.openId)
          : await deps.secretRequests.submit({
              scope,
              id,
              operatorId: event.operator?.openId,
              value: typeof event.action.formValue?.secret === 'string'
                ? event.action.formValue.secret
                : '',
            });
        if (receipt.error === 'cancelled') {
          if (event.messageId) void settleCard(
            channel,
            event.messageId,
            { zh: '已取消填写密钥', en: 'Secret request cancelled' },
          );
          return toast('success', '已取消', 'Cancelled');
        }
        if (!receipt.ok) {
          return receipt.error === 'forbidden'
            ? toast('error', '仅请求者可以提交', 'Only the requester can submit')
            : toast('error', '提交失败或请求已过期', 'Submission failed or expired');
        }
        if (event.messageId) {
          void settleCard(
            channel,
            event.messageId,
            { zh: '✅ 密钥已保存', en: '✅ Secret saved' },
          );
        }
        return toast('success', '已安全保存', 'Saved securely');
      }
      if (value?.cmd === 'status-refresh') {
        try {
          const actionIsolation =
            value.isolation === 'p2p' ||
            value.isolation === 'group' ||
            value.isolation === 'topic' ||
            value.isolation === 'member'
              ? value.isolation
              : undefined;
          const chatMode = actionIsolation === 'p2p'
            ? 'p2p'
            : threadId
              ? 'topic'
              : 'group';
          const effectiveIsolation = actionIsolation === 'p2p'
            ? undefined
            : (actionIsolation ?? isolationStore.get(event.chatId));
          const input = await statusCardInputFor({
            scope,
            chatMode,
            sessions: deps.sessions,
            workspaces: deps.workspaces,
            activeRuns: deps.activeRuns,
            roleStore: deps.roleStore,
            ...(effectiveIsolation ? { isolationMode: effectiveIsolation } : {}),
            approvals: deps.approvals,
            questions: deps.questions,
            ...(deps.plans ? { plans: deps.plans } : {}),
            ...(deps.permissions ? { permissions: deps.permissions } : {}),
            ...(deps.jobs ? { jobs: deps.jobs } : {}),
            models: deps.models,
            dshConfig: deps.dshConfig,
            ...(deps.resolveDefaultModel
              ? { resolveDefaultModel: () => deps.resolveDefaultModel!(scope) }
              : {}),
            defaultModel: deps.defaultModel,
            defaultWorkspace: deps.defaultWorkspace,
          });
          await commandChannel.updateCard(event.messageId, renderStatusCard(input));
          return toast('success', '状态已刷新', 'Status refreshed');
        } catch (error) {
          log.fail('channel-status', error, { scope });
          return toast('error', '状态刷新失败', 'Status refresh failed');
        }
      }
      if (value?.cmd === 'console') {
        const form = event.action.formValue?.value;
        try {
          const result = await handleConsoleAction(
            value,
            event.action.option ?? (typeof form === 'string' ? form : undefined),
            actionContext(),
          );
          return result.toast ? { toast: result.toast } : undefined;
        } catch (error) {
          log.fail('console', error, { scope });
          return { toast: { type: 'error', content: error instanceof Error ? error.message : String(error) } };
        }
      }
      if (value?.cmd === 'stop' && typeof value.runId === 'string') {
        // A tool may take seconds to exit, longer than Feishu waits for the answer to a click.
        void deps.activeRuns.interruptRun(scope, value.runId).catch((error: unknown) => log.fail('channel', error, { scope, step: 'stop' }));
        return toast('info', '正在停止', 'Stopping');
      }
      if (value?.cmd === 'execution-mode' && deps.executionModes) {
        const mode = value.mode;
        const actorId = typeof value.actorId === 'string' ? value.actorId : undefined;
        if (
          scope !== currentScope ||
          actorId === undefined ||
          actorId !== event.operator?.openId ||
          (mode !== 'quick' && mode !== 'balanced' && mode !== 'deep')
        ) {
          return toast('error', '此卡片已失效，请重新发送 /mode', 'This card is stale; send /mode again');
        }
        try {
          await deps.executionModes.set(scope, mode);
          const name = EXECUTION_MODE_NAMES[mode];
          void settleCard(channel, event.messageId, {
            zh: `✅ 任务强度：${name.zh}，下一条消息生效`,
            en: `✅ Effort: ${name.en}, from the next message`,
          });
          return toast('success', `已切换为${name.zh}`, `Switched to ${name.en}`);
        } catch (error) {
          log.fail('execution-mode', error, { scope });
          return toast('error', '执行模式保存失败', 'Failed to save execution mode');
        }
      }
      if (value?.cmd === 'approve' && typeof value.id === 'string' && deps.approvals) {
        const outcome = value.outcome === 'allow' ? 'allowed-once' : 'rejected';
        const settled = deps.approvals.resolve(scope, value.id, outcome, event.operator.openId);
        if (!settled) {
          log.warn('card-action', 'stale', { kind: 'approval', scope, messageId: event.messageId });
          return toast('error', '此审批卡已失效，请使用最新卡片', 'This approval card is stale; use the latest card');
        }
        const allowed = outcome === 'allowed-once';
        return allowed ? toast('success', '已允许', 'Allowed') : toast('info', '已拒绝', 'Rejected');
      }
      if (value?.cmd === 'question-submit' && typeof value.id === 'string' && deps.questions) {
        const question = deps.questions.get(scope, value.id);
        const form = event.action.formValue;
        if (question) {
          const answer = extractQuestionAnswer(
            question.kind,
            form?.answer ?? value.answer,
            question.options,
          );
          const settled = deps.questions.resolve(scope, value.id, answer);
          if (!settled) {
            log.warn('card-action', 'stale', { kind: 'question', scope, messageId: event.messageId });
            return toast('error', '此问答卡已失效，请使用最新卡片', 'This question card is stale; use the latest card');
          }
          return toast('success', '回答已提交', 'Answer submitted');
        }
        log.warn('card-action', 'stale', { kind: 'question', scope, messageId: event.messageId });
        return toast('error', '此问答卡已失效，请使用最新卡片', 'This question card is stale; use the latest card');
      }
      if (value?.cmd === 'plan-submit' && typeof value.id === 'string' && deps.plans) {
        const decision = value.decision === 'approved' ? 'approved' : 'revise';
        const rawFeedback = event.action.formValue?.feedback;
        const feedback = typeof rawFeedback === 'string' && rawFeedback.trim()
          ? rawFeedback.trim()
          : undefined;
        const settled = deps.plans.resolve(scope, value.id, {
          decision,
          ...(feedback ? { feedback } : {}),
          ...(decision === 'approved' && value.wholeTurn === true ? { wholeTurn: true } : {}),
        });
        if (!settled) {
          log.warn('card-action', 'stale', { kind: 'plan', scope, messageId: event.messageId });
          return toast('error', '此计划卡已失效，请使用最新卡片', 'This plan card is stale; use the latest card');
        }
        const approved = decision === 'approved';
        return approved
          ? toast('success', '按计划开始', 'Started')
          : toast('info', '已要求改计划', 'Changes requested');
      }
      if (value?.cmd === 'wizard' || value?.cmd === 'cfg') {
        const context = { ...wizardContext(actionContext()), cardMessageId: event.messageId };
        const choice = { ...value, option: event.action.option };
        try {
          if (value.cmd === 'wizard') {
            await handleWizardCardAction(choice, event.action.formValue, context);
            return;
          }
          const result = await handleConfigHubAction(typeof value.action === 'string' ? value.action : '', context, choice);
          return result ? toast('info', result.replaceAll('`', ''), configEnglish(result).replaceAll('`', '')) : undefined;
        } catch (error) {
          log.fail('channel-wizard', error, { scope });
          return toast('error', '操作失败，请重试', 'That failed; try again');
        }
      }
    }),
    botAdded: (event) => {
      if (!mayUseBot('group', event.chatId, event.operator.openId)) return;
      const scope = isolatedScope({ chatId: event.chatId, chatMode: 'group' }, 'group');
      void openConsole({ scope, chatId: event.chatId, chatMode: 'group', senderId: event.operator.openId });
    },
    reconnecting: () => {
      log.warn('channel', 'reconnecting', {});
      channelHealth.observeReconnecting();
      void reconnectNotifier.reconnecting().catch((error) => {
        log.fail('channel-reconnect-notice', error);
      });
    },
    reconnected: () => {
      log.info('channel', 'reconnected', {});
      channelHealth.observeReconnected();
      void reconnectNotifier.reconnected().catch((error) => {
        log.fail('channel-reconnect-notice', error);
      });
    },
    error: (error) => {
      log.fail('channel', error);
      channelHealth.observeError(error);
    },
  });

  const openConsole = async (
    target: Pick<CommandContext, 'scope' | 'chatId' | 'chatMode' | 'senderId'>,
    line = '/menu',
  ): Promise<void> => {
    try {
      const context = commandContext({ ...target, messageId: '', threadId: undefined, isolationMode: isolationStore.get(target.chatId) });
      // There is no message to quote.
      await tryHandleCommand(line, { ...context, channel: unquoted(commandChannel) });
    } catch (error) {
      log.fail('console', error, { scope: target.scope, line });
    }
  };
  if (typeof channel.onRawEvent === 'function') {
    // The app owner configures these keys as the bot's menu in the developer console.
    channel.onRawEvent('application.bot.menu_v6', (payload) => {
      const event = payload as { event_key?: string; operator?: { operator_id?: { open_id?: string } } };
      const senderId = event.operator?.operator_id?.open_id;
      const entry = senderId ? deps.scopeDirectory?.privateChatOf(senderId) : undefined;
      if (!senderId || !mayUseBot('p2p', '', senderId)) return;
      if (!entry) {
        void commandChannel.sendMarkdown(senderId, bilingualMarkdown('先发我一条消息，就可以开始了。', 'Send me a message first to get started.'))
          .catch((error: unknown) => log.fail('console', error));
        return;
      }
      const name = event.event_key?.replace(/^\//u, '') ?? 'menu';
      const line = COMMAND_CATALOG.some(({ names }) => names[0] === `/${name}`) ? `/${name}` : '/menu';
      void openConsole({ scope: entry.scope, chatId: entry.chatId, chatMode: 'p2p', senderId }, line);
    });
  }

  await channel.connect().catch(async (error: unknown) => {
    await channel.disconnect();
    throw error;
  });
  if (channel.rawClient && deps.quickCommandsFile) void syncQuickCommands(channel.rawClient, deps.quickCommandsFile);
  channelHealth.start();
  if (groupPoller) {
    groupPoller.start();
    if (deps.accessManager.snapshot().allowedUsers.length === 0) {
      log.warn('group-poller', 'no-allowed-users', {
        reason: 'group no-at polling requires an explicit allowedUsers entry',
      });
    }
    log.info('group-poller', 'started', { pollIntervalMs: deps.groupPollMs ?? 3_000 });
  }
  return {
    channel,
    channelHealth: () => channelHealth.snapshot(),
    commandContextFor: (scope, senderId) => {
      const entry = deps.scopeDirectory?.entry(scope);
      if (!entry) return undefined;
      const context = commandContext({
        scope,
        chatId: entry.chatId,
        messageId: entry.messageId ?? '',
        threadId: entry.threadId,
        chatMode: entry.chatMode ?? (entry.threadId ? 'topic' : 'group'),
        isolationMode: isolationStore.get(entry.chatId),
        senderId,
      });
      return entry.messageId ? context : { ...context, channel: unquoted(commandChannel) };
    },
    disconnect: async () => {
      await groupPoller?.stop();
      channelHealth.stop();
      await channel.disconnect();
    },
  };
}

function durableMessageFor(message: QueuedMessage, scope: string): DurableQueuedMessage {
  return {
    messageId: message.messageId,
    scope,
    workspaceCwd: message.workspaceCwd,
    chatId: message.chatId,
    chatType: message.chatType,
    ...(message.chatMode ? { chatMode: message.chatMode } : {}),
    senderId: message.senderId,
    ...(message.senderName ? { senderName: message.senderName } : {}),
    ...(message.senderType ? { senderType: message.senderType } : {}),
    content: message.content,
    rawContentType: message.rawContentType,
    resources: structuredClone(message.resources) as unknown[],
    mentions: structuredClone(message.mentions) as unknown[],
    mentionAll: message.mentionAll,
    mentionedBot: message.mentionedBot,
    ...(message.rootId ? { rootId: message.rootId } : {}),
    ...(message.threadId ? { threadId: message.threadId } : {}),
    ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
    createTime: message.createTime,
  };
}

export function queuedMessageFromDurable(message: DurableQueuedMessage): QueuedMessage {
  return {
    messageId: message.messageId,
    chatId: message.chatId,
    chatType: message.chatType,
    ...(message.chatMode ? { chatMode: message.chatMode } : {}),
    senderId: message.senderId,
    ...(message.senderName ? { senderName: message.senderName } : {}),
    ...(message.senderType ? { senderType: message.senderType } : {}),
    ...(message.senderType === 'bot' ? { senderIsBot: true } : {}),
    content: message.content,
    rawContentType: message.rawContentType,
    resources: message.resources as QueuedMessage['resources'],
    mentions: message.mentions as QueuedMessage['mentions'],
    mentionAll: message.mentionAll,
    mentionedBot: message.mentionedBot,
    ...(message.rootId ? { rootId: message.rootId } : {}),
    ...(message.threadId ? { threadId: message.threadId } : {}),
    ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
    createTime: message.createTime,
    workspaceCwd: message.workspaceCwd,
  };
}

function canOperateCardScope(
  scope: string,
  chatId: string,
  operatorId: string | undefined,
): boolean {
  if (scope !== chatId && !scope.startsWith(`${chatId}:`)) return false;
  const memberOwner = memberOwnerForScope(scope, chatId);
  return memberOwner === undefined || memberOwner === operatorId;
}

function canAnswerQuestionScope(
  scope: string,
  chatId: string,
  threadId: string | undefined,
  operatorId: string | undefined,
): boolean {
  if (!operatorId) return false;
  if (!canOperateCardScope(scope, chatId, operatorId)) return false;
  if (memberOwnerForScope(scope, chatId) !== undefined) return true;
  return scope === chatId || (threadId !== undefined && scope === `${chatId}:${threadId}`);
}

function textualReplyAnswer(messageType: string, content: string): string | undefined {
  if (messageType !== 'text' && messageType !== 'post') return undefined;
  const answer = content.trim();
  return answer || undefined;
}

function larkGroupHistorySource(channel: LarkChannel): GroupHistorySource {
  return {
    async listMessages(input) {
      const response = await channel.rawClient.im.message.list({
        params: {
          container_id_type: 'chat',
          container_id: input.chatId,
          start_time: input.startTime,
          sort_type: 'ByCreateTimeAsc',
          page_size: input.pageSize,
          ...(input.pageToken ? { page_token: input.pageToken } : {}),
        },
      });
      if (response.code !== undefined && response.code !== 0) {
        throw new Error(
          `Feishu message history failed (${response.code}): ${response.msg ?? 'unknown error'}`,
        );
      }
      const items = (response.data?.items ?? []).flatMap((item) => {
        const messageId = item.message_id;
        const senderId = item.sender?.id;
        const createTime = normalizeHistoryTime(item.create_time);
        if (!messageId || !senderId || createTime === undefined) return [];
        return [{
          messageId,
          chatId: item.chat_id ?? input.chatId,
          createTime,
          senderId,
          senderType: item.sender?.sender_type ?? '',
          messageType: item.msg_type ?? '',
          deleted: item.deleted === true,
        }];
      });
      // `next_page_token` replaces `page_token`, which Feishu stopped returning on 2026-12-01.
      const data = response.data as { next_page_token?: string; page_token?: string } | undefined;
      const pageToken = data?.next_page_token ?? data?.page_token;
      return {
        items,
        hasMore: response.data?.has_more === true,
        ...(pageToken ? { pageToken } : {}),
      };
    },
    fetchMessage: (messageId) => channel.fetchMessage(messageId),
    getChatMode: (chatId) => channel.getChatMode(chatId),
  };
}

function normalizeHistoryTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed < 1_000_000_000_000 ? parsed * 1_000 : parsed;
}

function unquoted(channel: CommandChannel): CommandChannel {
  const drop = (options: SendOptions | undefined): SendOptions => {
    const { replyTo: _replyTo, ...rest } = options ?? {};
    return rest;
  };
  return {
    ...channel,
    sendMarkdown: (chatId, markdown, options) => channel.sendMarkdown(chatId, markdown, drop(options)),
    sendCard: (chatId, card, options) => channel.sendCard(chatId, card, drop(options)),
  };
}

function cardActionThreadId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const message = (raw as { message?: unknown }).message;
  if (!message || typeof message !== 'object') return undefined;
  const threadId = (message as { thread_id?: unknown }).thread_id;
  return typeof threadId === 'string' && threadId ? threadId : undefined;
}

const EMPTY_SCOPE_DIRECTORY: ScopeDirectory = {
  register: () => {},
  resolve: () => undefined,
  resolveChat: () => undefined,
  knownScopes: () => [],
  flush: async () => {},
} as unknown as ScopeDirectory;

const EMPTY_ISOLATION_STORE: Pick<IsolationStore, 'get' | 'set'> = {
  get: () => 'topic',
  set: () => {},
};

type ToastType = 'success' | 'info' | 'error';

/** Feishu shows each person the toast in the language of their client. */
function toast(type: ToastType, zh: string, en: string) {
  return { toast: { type, content: zh, i18n: { zh_cn: zh, en_us: en } } };
}
