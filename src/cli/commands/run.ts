import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AgentAdapter } from '../../adapters/types.js';
import type { LarkChannel } from '@larksuite/channel';
import type { RuntimeEnv } from '../../config/env.js';
import { buildAgentAdapter } from '../../adapters/index.js';
import { ActiveRuns, type ActiveRunHandle } from '../../bot/active-runs.js';
import { RunningTasks, taskOf } from '../../bot/running-tasks.js';
import { ApprovalRegistry } from '../../bot/approvals.js';
import { ConcurrencyStore } from '../../bot/concurrency-store.js';
import { DensityStore } from '../../bot/density-store.js';
import { ModelStore } from '../../bot/model-store.js';
import { WizardStore } from '../../bot/wizard-store.js';
import { PendingQueue } from '../../bot/pending-queue.js';
import { QuestionRegistry } from '../../bot/questions.js';
import { RetentionStore } from '../../bot/retention-store.js';
import { RoleStore } from '../../bot/role-store.js';
import { RunPolicyStore } from '../../bot/run-policy.js';
import { IsolationStore } from '../../bot/isolation-store.js';
import { PermissionControl } from '../../bot/permission-control.js';
import { PlanApprovalRegistry } from '../../bot/plan-approvals.js';
import { PermissionPolicyStore } from '../../bot/permission-policy-store.js';
import {
  NotificationPreferenceStore,
  type NotificationPreference,
} from '../../bot/notification-preference-store.js';
import { ReplyPolicyStore } from '../../bot/reply-policy-store.js';
import { ExecutionModeStore } from '../../bot/execution-mode-store.js';
import { defaultLanguagePolicy, LanguagePolicyStore } from '../../bot/language-policy-store.js';
import { startChannel, type BridgeChannel, type QueuedMessage } from '../../bridge/channel.js';
import { adaptLarkChannel } from '../../bridge/lark-channel.js';
import { presentFollowUp, runAgentBatch, runNativeCommand, type RunFlowInput } from '../../bridge/run-flow.js';
import { ChatBubbles } from '../../bridge/chat-bubbles.js';
import { MessageReactions } from '../../bridge/message-reactions.js';
import { Steering } from '../../bridge/steering.js';
import { ScopeDirectory } from '../../bridge/scope-directory.js';
import { memberOwnerForScope } from '../../bridge/scope-isolation.js';
import type { StreamingChannel } from '../../bridge/types.js';
import { generateNotifyToken, NotifyServer, resolveNotifyDestination } from '../../notify/server.js';
import { buildAskHandler } from '../../notify/ask-handler.js';
import { buildPlanHandler } from '../../notify/plan-handler.js';
import { buildApprovalHandler } from '../../notify/approval-handler.js';
import { buildFileHandler } from '../../notify/file-handler.js';
import { NotificationDispatcher } from '../../notify/notification-dispatcher.js';
import { NotificationChannelStore, OutboundSinkRegistry } from '../../notify/sinks/index.js';
import { ReplyDispatcher } from '../../bridge/reply-dispatcher.js';
import type { StartOptions } from '../../cli.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { AccessManager } from '../../config/access-manager.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { ConfigStore } from '../../config/profile-store.js';
import { DEEPSEEK_PROVIDER, DshProviderManager } from '../../config/dsh-config.js';
import { log } from '../../core/logger.js';
import { onboardPersonalAgent } from '../../onboard/registration.js';
import { prepareAttachments } from '../../media/attachments.js';
import { SessionStore } from '../../session/store.js';
import { archiveScopeSlug, SessionArchive } from '../../session/archive.js';
import { sessionDirectory } from '../../workspace/session-directory.js';
import { WorkspaceStore } from '../../workspace/store.js';
import { startHeartbeat } from '../../guardian/heartbeat.js';
import { currentVersion } from '../../upgrade/update-check.js';
import { redactSecrets } from '../../config/security.js';
import { bilingualMarkdown } from '../../card/i18n.js';
import { UpdateNotifier } from '../../upgrade/update-notifier.js';
import { BotFleetStore } from '../../bot/fleet-store.js';
import { BotHandoffGuard } from '../../bot/handoff-guard.js';
import { resolveDshHome } from '../../config/dsh-runtime.js';
import { homedir } from 'node:os';
import { JobLedger } from '../../bot/job-ledger.js';
import {
  claimJobDispatch,
  prepareDurableJobRecovery,
  persistJobTerminalAndNotify,
  recoverDurableJobs,
} from '../../bridge/job-recovery.js';
import {
  createDiagnosticBundle,
  knownSecretsFromEnv,
} from '../../diagnostics/bundle.js';
import { ServiceManager } from '../../service/manager.js';
import { SecretRequestRegistry } from '../../secret/registry.js';
import { SecretTargetManager } from '../../secret/targets.js';
import { buildStartTaskHandler } from '../../notify/start-task-handler.js';
import { buildConfigureHandler } from '../../notify/configure-handler.js';
import { buildSecretHandler } from '../../notify/secret-handler.js';
import { ownPackageInfo } from '../../adapters/dsh/own-package.js';
import {
  GuardianUpdateHandoff,
  guardianUpdateFailureHint,
} from '../../guardian/update-handoff.js';
import { ChannelRestart, restartServiceDetached } from '../../service/channel-restart.js';
import { ChannelUpdateController } from '../../upgrade/channel-update.js';

const DEBOUNCE_MS = 600;

export interface BridgeEngineStatus {
  state: 'running' | 'stopped';
  profile: string;
  home: string;
  adapterId: string;
  startedAt: string | undefined;
  workspace: string | undefined;
  notifyUrl: string | undefined;
}

export interface BridgeEngine {
  readonly profile: string;
  readonly home: string;
  status(): BridgeEngineStatus;
  /** Apply settings that are safe for subsequent work without stopping active runs. */
  updateSafeSettings(settings: BridgeEngineSafeSettings): void;
  stop(): Promise<void>;
}

export interface BridgeEngineSafeSettings {
  model: string;
  scopeConcurrency: number;
  notificationDefault: RuntimeEnv['notificationDefault'];
}

export interface BridgeEngineOptions {
  env: RuntimeEnv;
  profileName: string;
  /** Allow first-run QR onboarding when no credentials exist. */
  allowOnboarding: boolean;
  /** Injectable channel factory (tests / host integration). */
  createChannel?: Parameters<typeof startChannel>[0]['createChannel'];
  /** Injectable adapter (tests); otherwise built from env. */
  adapter?: AgentAdapter;
}

export interface EnsureProfileOptions {
  env: RuntimeEnv;
  profileName: string;
  allowOnboarding: boolean;
}

export async function ensureBotProfile(
  store: ConfigStore,
  options: EnsureProfileOptions,
): Promise<boolean> {
  const { env, profileName } = options;
  if (env.appId && env.appSecret) {
    const profileInput: Parameters<ConfigStore['saveProfile']>[1] = {
      tenant: env.tenant,
      appId: env.appId,
      appSecret: env.appSecret,
      model: env.model,
      stopGraceMs: env.stopGraceMs,
      runTimeoutMs: env.runTimeoutMs,
    };
    if (env.workspace !== undefined) profileInput.workspace = env.workspace;
    await store.saveProfile(profileName, profileInput);
  }

  if (store.getProfile(profileName)) return true;

  if (!options.allowOnboarding) {
    throw new Error('未检测到飞书 / Lark 应用凭据，且未允许扫码绑定。');
  }

  try {
    const created = await onboardPersonalAgent();
    const onboardingProfile: Parameters<ConfigStore['saveProfile']>[1] = {
      tenant: created.tenant,
      appId: created.appId,
      appSecret: created.appSecret,
      model: env.model,
      stopGraceMs: env.stopGraceMs,
      runTimeoutMs: env.runTimeoutMs,
    };
    if (created.operatorOpenId !== undefined) {
      onboardingProfile.operatorOpenId = created.operatorOpenId;
    }
    if (env.workspace !== undefined) onboardingProfile.workspace = env.workspace;
    await store.saveProfile(profileName, onboardingProfile);
    return true;
  } catch (error) {
    log.fail('onboarding', error);
    throw new Error(`扫码创建应用失败：${errorMessage(error)}`);
  }
}

function mergeStartEnv(options: StartOptions): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...(options.workspace ? { DSH_LARK_WORKSPACE: options.workspace } : {}),
    ...(options.tenant ? { DSH_LARK_TENANT: options.tenant } : {}),
    ...(options.appId ? { DSH_LARK_APP_ID: options.appId } : {}),
    ...(options.appSecret ? { DSH_LARK_APP_SECRET: options.appSecret } : {}),
  };
}

/**
 * Start the bridge engine. Runs the full Feishu channel pipeline (stores,
 * adapter, card queue, notify server) and returns a handle that can be
 * stopped. No process-level signal handling: the CLI wrapper owns signals,
 * and the dsh bundle plugin owns lifecycle via the cordis context.
 */
export async function startBridgeEngine(
  options: BridgeEngineOptions,
): Promise<BridgeEngine> {
  const env = options.env;
  const paths = resolveAppPaths(env.home);
  const profileName = options.profileName;
  const dshProfileName = process.env.DSH_LARK_DSH_PROFILE ??
    (profileName === 'default' ? env.guardianProfile : `dsh-lark-${profileName}`);
  const configStore = new ConfigStore(paths.configFile);
  const fleet = new BotFleetStore(paths.fleetFile);
  const handoffGuard = new BotHandoffGuard(paths.handoffFile);
  await Promise.all([configStore.load(), fleet.load()]);
  await fleet.ensure({
    name: profileName,
    bridgeProfile: profileName,
    dshProfile: dshProfileName,
    dshHome: resolveDshHome(homedir(), process.env),
  });

  const ready = await ensureBotProfile(configStore, {
    env,
    profileName,
    allowOnboarding: options.allowOnboarding,
  });
  if (!ready) {
    throw new Error('bot profile 未就绪。');
  }
  const activeProfile = configStore.getProfile(profileName);
  if (!activeProfile) {
    throw new Error('本地配置读取失败，请检查后重试。');
  }

  const defaultWorkspace =
    activeProfile.workspaces.default ?? env.workspace ?? paths.profilePath(profileName, 'workspace');
  await mkdir(defaultWorkspace, { recursive: true });

  const sessions = new SessionStore(paths.sessionsFile(profileName));
  const jobs = new JobLedger(paths.jobsFile(profileName));
  const archiver = new SessionArchive(paths.archivesDir(profileName));
  const workspaces = new WorkspaceStore(paths.workspacesFile(profileName));
  const roleStore = new RoleStore(paths.profilePath(profileName, 'roles.json'));
  const scopeDirectory = new ScopeDirectory(paths.profilePath(profileName, 'scopes.json'));
  const isolationStore = new IsolationStore(paths.profilePath(profileName, 'isolation.json'));
  const permissionPolicies = new PermissionPolicyStore(
    paths.permissionPoliciesFile(profileName),
    env.permissionDefault,
  );
  const notificationPreferences = new NotificationPreferenceStore(paths.notificationPreferencesFile(profileName));
  const notificationChannels = new NotificationChannelStore(paths.notificationChannelsFile(profileName));
  const notificationSinks = new OutboundSinkRegistry(notificationChannels);
  const replyPolicies = new ReplyPolicyStore(paths.replyPoliciesFile(profileName));
  const executionModes = new ExecutionModeStore(paths.executionModesFile(profileName));
  const languagePolicies = new LanguagePolicyStore(
    paths.languagePoliciesFile(profileName),
    defaultLanguagePolicy(activeProfile.tenant),
  );
  // Read once: an update replaces the files on disk while this process still runs the old ones.
  const runningVersion = currentVersion();
  const updateHandoff = new GuardianUpdateHandoff({
    file: paths.profilePath(profileName, 'guardian', 'update.json'),
    packageName: ownPackageInfo().name,
    dshProfile: dshProfileName,
  });
  const channelUpdates = new ChannelUpdateController({ handoff: updateHandoff });
  const restarts = new ChannelRestart({
    profile: dshProfileName,
    file: paths.profilePath(profileName, 'restart.json'),
    installed: async () => await new ServiceManager({
      profile: dshProfileName, env: process.env, home: homedir(), paths,
    }).readMetadata() !== undefined,
    restart: () => restartServiceDetached(dshProfileName, paths.profilePath(profileName, 'restart.log')),
    onFailed: async (route, reason) => {
      log.warn('restart', 'failed', { reason });
      await liveChannel().sendMarkdown(
        route.chatId,
        bilingualMarkdown(`⚠️ 没能重启：${redactSecrets(reason)}`, `⚠️ Could not restart: ${redactSecrets(reason)}`),
        { replyTo: route.messageId, ...(route.threadId ? { threadId: route.threadId } : {}) },
      );
    },
  });
  const directoryOf = (scope: string, project: string) =>
    sessionDirectory(paths.profilePath(profileName, 'worktrees'), scope, project);
  await Promise.all([
    sessions.load(),
    jobs.load(),
    workspaces.load(),
    roleStore.load(),
    scopeDirectory.load(),
    isolationStore.load(),
    permissionPolicies.load(),
    notificationPreferences.load(),
    notificationChannels.load(),
    replyPolicies.load(),
    executionModes.load(),
    languagePolicies.load(),
  ]);
  process.env.DSH_LARK_REPLY_LANG = languagePolicies.get().plain;
  // Freeze the recovery set before the channel can deliver live events. A
  // message accepted after connect then belongs only to the live path and
  // cannot be pushed once more by the startup replay.
  const jobRecovery = await prepareDurableJobRecovery(jobs);

  const adapter =
    options.adapter ??
    (await buildAgentAdapter(env, {
      stopGraceMs: activeProfile.preferences.stopGraceMs ?? env.stopGraceMs,
      model: activeProfile.preferences.model,
    }));
  const activeRuns = new ActiveRuns();
  const runPolicies = new RunPolicyStore();
  const concurrencyStore = new ConcurrencyStore();
  const retentionStore = new RetentionStore();
  const approvals = new ApprovalRegistry();
  const questions = new QuestionRegistry();
  const plans = new PlanApprovalRegistry();
  const permissions = new PermissionControl({
    store: permissionPolicies,
    activeRuns,
    approvals,
    plans,
    adapter,
  });
  const densityStore = new DensityStore();
  const chatBubbles = new ChatBubbles();
  const models = new ModelStore();
  const wizardStore = new WizardStore();
  const dshConfig = new DshProviderManager({
    env: process.env,
    ...(adapter.listModels ? { listModels: (request, fresh) => adapter.listModels!(request, fresh) } : {}),
  });
  const secretRequests = new SecretRequestRegistry(new SecretTargetManager({
    dsh: dshConfig, profiles: configStore, profileName,
  }));
  const accessManager = new AccessManager(configStore, profileName);
  /** Everyone whose messages the latest turn of a session worked on, its starter first. */
  const sessionSpeakers = new Map<string, Set<string>>();
  /** Sessions whose latest turn works on what an agent elsewhere handed over. */
  const handedOverSessions = new Set<string>();
  let defaultModel = env.model;
  let liveSettingsModel: string | undefined;
  /** Read from the store each time: `/model default` replaces the stored profile. */
  const profileModel = (): string | undefined => configStore.getProfile(profileName)?.preferences.model;
  let defaultScopeConcurrency = env.scopeConcurrency;
  let defaultNotificationPreference = notificationPreferenceFor(env.notificationDefault);
  let streaming: StreamingChannel | undefined;
  const liveChannel = (): StreamingChannel => {
    if (!streaming) throw new Error('bridge channel is not ready');
    return streaming;
  };
  let larkChannel: LarkChannel | undefined;
  let commandContextFor: BridgeChannel['commandContextFor'] = () => undefined;
  const notificationDispatcher = new NotificationDispatcher({
    preferences: notificationPreferences,
    ...(defaultNotificationPreference
      ? { defaultPreference: { ...defaultNotificationPreference, events: [...defaultNotificationPreference.events] } }
      : {}),
    scopeDirectory,
    send: async (chatId, markdown, options) => {
      await liveChannel().sendMarkdown(chatId, markdown, options);
    },
    sinks: notificationSinks,
  });
  const replyDispatcher = new ReplyDispatcher({
    policies: replyPolicies,
    send: async (chatId, markdown, options) => {
      await liveChannel().sendMarkdown(chatId, markdown, options);
    },
  });
  const tasks = new RunningTasks(activeRuns, sessions);
  const notifyToken = generateNotifyToken();
  /** Whose rights a command of the agent has: the least privileged of those who spoke. */
  const actorForSession = (sessionId: string): string | undefined => {
    const speakers = [...sessionSpeakers.get(sessionId) ?? []];
    return speakers.find((speaker) => !accessManager.isAdmin(speaker)) ?? speakers[0];
  };
  const notifyServer = new NotifyServer({
    rootSessionId: (sessionId) => adapter.rootSessionId?.(sessionId) ?? sessionId,
    token: notifyToken,
    resolve: (message) => resolveNotifyDestination(message, scopeDirectory, sessions),
    send: async (destination, payload) => {
      await liveChannel().sendMarkdown(destination.chatId, payload.text, {
        ...(destination.threadId ? { threadId: destination.threadId } : {}),
        ...(payload.mentions ? { mentions: payload.mentions } : {}),
      });
    },
    ask: buildAskHandler({
      sessions,
      tasks,
      scopeDirectory,
      questions,
      channel: {
        sendCard: async (chatId, card, options) => {
          return liveChannel().sendCard(chatId, card, options);
        },
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
    plan: buildPlanHandler({
      sessions,
      tasks,
      scopeDirectory,
      plans,
      permissionPolicies,
      channel: {
        sendMarkdown: async (chatId, markdown, options) => {
          await liveChannel().sendMarkdown(chatId, markdown, options);
        },
        sendCard: async (chatId, card, options) => {
          return liveChannel().sendCard(chatId, card, options);
        },
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
    approval: buildApprovalHandler({
      sessions,
      tasks,
      scopeDirectory,
      approvals,
      permissionPolicies,
      onApprovalWaiting: (scope, toolName, task) => notificationDispatcher.scheduleApprovalReminder(scope, toolName, task),
      channel: {
        sendCard: async (chatId, card, options) => {
          return liveChannel().sendCard(chatId, card, options);
        },
        sendMarkdown: async (chatId, markdown, options) => {
          await liveChannel().sendMarkdown(chatId, markdown, options);
        },
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
    file: buildFileHandler({
      sessions,
      scopeDirectory,
      allowedRoots: async (_sessionId, scope, workspace) => {
        const executionRoot = await directoryOf(scope, workspace);
        return [
          workspace,
          executionRoot,
          join(paths.archivesDir(profileName), archiveScopeSlug(scope)),
          paths.logsDir(profileName),
        ];
      },
      channel: {
        sendFile: async (chatId, fileName, content, options) => {
          await liveChannel().sendFile(chatId, fileName, content, options);
        },
      },
    }),
    secret: buildSecretHandler({
      sessions,
      tasks,
      scopes: scopeDirectory,
      requests: secretRequests,
      actorForSession: (sessionId) => sessionSpeakers.get(sessionId)?.values().next().value,
      isAdmin: (actor) => accessManager.isAdmin(actor),
      sendCard: async (chatId, card, options) => {
        return liveChannel().sendCard(chatId, card, options);
      },
    }),
    startTask: buildStartTaskHandler({
      sessions,
      actorForSession,
      commandContext: (scope, senderId) => commandContextFor(scope, senderId),
    }),
    configure: buildConfigureHandler({
      sessions,
      tasks,
      scopeDirectory,
      approvals,
      permissionPolicies,
      activeRuns,
      onApprovalWaiting: (scope, toolName, task) => notificationDispatcher.scheduleApprovalReminder(scope, toolName, task),
      actorForSession,
      commandContext: (scope, senderId) => commandContextFor(scope, senderId),
      applyModel: async (scope, sessionId) => {
        const model = models.get(scope) ?? await defaultModelFor(scope);
        const route = model ? await runtimeRoute(model) : undefined;
        return route && await adapter.selectModel?.(sessionId, { provider: route.provider, model: route.model })
          ? `${route.provider}/${route.model}`
          : undefined;
      },
      channel: {
        sendCard: async (chatId, card, options) => liveChannel().sendCard(chatId, card, options),
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
  });
  process.env.DSH_LARK_NOTIFY_TOKEN = notifyToken;

  const reactions = new MessageReactions(() => streaming);
  const prepareMessage = async (message: QueuedMessage): Promise<{ text: string; images: string[] }> => {
    const attachments = await prepareAttachments(
      larkChannel,
      message,
      paths.mediaDir(profileName),
    );
    return {
      text: [message.content, ...attachments.textFileNotes].filter(Boolean).join('\n\n'),
      images: attachments.imagePaths,
    };
  };

  /** The model a scope uses when none was chosen in it. */
  const defaultModelFor = async (scope: string): Promise<string | undefined> => {
    const chosen = roleStore.roleForScope(scope)?.model ?? liveSettingsModel ?? profileModel();
    if (chosen) return chosen;
    const dshDefault = await dshConfig.defaultModelSelection().catch(() => undefined);
    return dshDefault ? `${dshDefault.provider}/${dshDefault.model}` : defaultModel;
  };

  const runtimeRoute = async (model: string) => {
    const route = await dshConfig.resolveRuntimeModelRoute(model);
    // `/key set <provider>` stores a credential the provider entry may not reference yet.
    if (route && route.provider !== DEEPSEEK_PROVIDER) {
      await dshConfig.linkCredentialRefIfMissing(route.provider).catch(() => undefined);
    }
    return route;
  };

  /** The configured model of a scope; undefined after telling the user why there is none. */
  const resolveModelRoute = async (
    scope: string,
    first: Pick<QueuedMessage, 'chatId' | 'messageId'>,
  ): Promise<{ provider?: string; model?: string } | undefined> => {
    const model = models.get(scope) ?? await defaultModelFor(scope);
    if (!model) return {};
    const explain = async (zh: string, en: string): Promise<undefined> => {
      await streaming?.sendMarkdown(first.chatId, bilingualMarkdown(zh, en), { replyTo: first.messageId });
      return undefined;
    };
    let route: Awaited<ReturnType<DshProviderManager['resolveRuntimeModelRoute']>>;
    try {
      route = await runtimeRoute(model);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return explain(
        `⚠️ 读取 dsh 配置失败，无法确定模型 \`${model}\` 走哪个服务商：${reason}`,
        `⚠️ Could not read the dsh configuration to route model \`${model}\`: ${reason}`,
      );
    }
    if (!route) {
      return explain(
        `⚠️ 没有任何已配置的服务商提供模型 \`${model}\`。发「菜单」打开控制台，在「模型」里换一个。`,
        `⚠️ No configured provider offers model \`${model}\`. Send “menu” to open the console and pick another model.`,
      );
    }
    return { provider: route.provider, model: route.model };
  };

  /** Everything a run needs besides its messages. */
  const runInputFor = (
    scope: string,
    target: { chatId: string; messageId?: string; chatMode?: string; chatType?: string; workspaceCwd: string },
  ): RunFlowInput => {
    if (!streaming) throw new Error('bridge channel is not ready');
    const role = roleStore.roleForScope(scope);
    const scopeOwner = memberOwnerForScope(scope, target.chatId);
    const chatMode = target.chatMode ?? target.chatType ?? 'group';
    return {
      scope,
      chatId: target.chatId,
      messages: [],
      adapter,
      sessions,
      workspaces,
      workspaceCwd: target.workspaceCwd,
      sessionDirectory: directoryOf,
      activeRuns,
      runPolicies,
      archiver,
      ...(role === undefined ? {} : { role }),
      approvals,
      permissionPolicies,
      onApprovalWaiting: (approvalScope, toolName, task) =>
        notificationDispatcher.scheduleApprovalReminder(approvalScope, toolName, task),
      questions,
      plans,
      densityStore,
      channel: streaming,
      chatBubbles,
      defaultWorkspace,
      ...(target.messageId ? { replyTo: target.messageId } : {}),
      quoteOnce: chatMode === 'p2p',
      deliverFinalReply: (replyScope, chatId, markdown, options) =>
        replyDispatcher.deliver(replyScope, chatId, markdown, options),
      ...(scopeOwner ? { scopeOwner } : {}),
      runTimeoutMs: activeProfile.preferences.runTimeoutMs ?? env.runTimeoutMs,
      maxConcurrency: concurrencyStore.get(scope) ?? defaultScopeConcurrency,
      retention: retentionStore.get(scope) ?? env.retentionMsgs,
      ...(activeProfile.preferences.stopGraceMs === undefined
        ? {}
        : { stopGraceMs: activeProfile.preferences.stopGraceMs }),
      executionMode: executionModes.get(scope),
      channelContext: {
        channel: 'dsh-lark-bot',
        tenant: activeProfile.tenant,
        chatType: chatMode as 'p2p' | 'group' | 'topic',
        scope,
        bridgeProfile: profileName,
        adapter: adapter.id,
        tools: ['lark_notify', 'lark_send_file', 'lark_ask_user', 'lark_request_plan_approval', 'lark_request_secret', 'lark_settings', 'lark_configure', 'lark_start_task'],
        language: languagePolicies.get(),
        secretCollection: 'available',
      },
    };
  };

  const pending = new PendingQueue<QueuedMessage>(
    DEBOUNCE_MS,
    async (scope, batch) => {
      if (!streaming) return;
      const first = batch[0];
      if (!first) return;
      let ledgerMessageIds: string[] = [];
      let ledgerState: 'completed' | 'failed' | 'interrupted' = 'failed';
      let ledgerError: string | undefined;
      let ledgerClaimed = false;
      let run: ActiveRunHandle | undefined;
      const task = steering.prepareTask(scope, first.workspaceCwd);
      try {
        // Merge only messages captured for the same workspace. Messages for a
        // different project keep their immutable snapshot and return to the
        // queue for the next run instead of being dropped or cross-routed.
        const selected = batch.filter((message) => message.workspaceCwd === first.workspaceCwd);
        ledgerMessageIds = selected.map((message) => message.messageId);
        for (const deferred of batch) {
          if (deferred.workspaceCwd !== first.workspaceCwd) pending.push(scope, deferred);
        }
        await activeRuns.whenBelow(scope, concurrencyStore.get(scope) ?? defaultScopeConcurrency);
        ledgerClaimed = await claimJobDispatch({
          jobs,
          messageIds: ledgerMessageIds,
          runId: `dispatch-${randomUUID()}`,
          first,
          channel: streaming,
        });
        if (!ledgerClaimed) return;
        for (const message of selected) void reactions.set(message.messageId, 'Typing');
        const prepared = await Promise.all(selected.map(prepareMessage));
        const speakers = new Set(selected.map(({ senderId }) => senderId ?? ''));
        const collaborationPeers = await fleet.peersFor(profileName);
        const modelRoute = await resolveModelRoute(scope, first);
        if (modelRoute === undefined) return;
        const runInput: RunFlowInput = {
          ...runInputFor(scope, { ...first, workspaceCwd: first.workspaceCwd }),
          messages: prepared.map(({ text }) => text),
          images: prepared.flatMap(({ images }) => images),
          ...(collaborationPeers.length > 0 ? { collaborationPeers } : {}),
          ...modelRoute,
          speakers,
          handedOver: selected.every((message) => message.handedOver === true),
          onStarted: (started) => {
            run = started;
            task.started();
          },
          onCheckpoint: (checkpoint) => {
            if (checkpoint.nativeSessionId) {
              sessionSpeakers.set(checkpoint.nativeSessionId, speakers);
              if (run?.handedOver) handedOverSessions.add(checkpoint.nativeSessionId);
              else handedOverSessions.delete(checkpoint.nativeSessionId);
            }
            return jobs.checkpoint(
              ledgerMessageIds,
              {
                stage: checkpoint.stage,
                ...(checkpoint.detail ? { detail: checkpoint.detail } : {}),
                ...(checkpoint.nativeSessionId
                  ? { nativeSessionId: checkpoint.nativeSessionId }
                  : {}),
              },
              checkpoint.runId,
            );
          },
        };
        const outcome = await runAgentBatch(runInput);
        ledgerState = outcome === 'completed'
          ? 'completed'
          : outcome === 'interrupted'
            ? 'interrupted'
            : 'failed';
      } catch (error) {
        ledgerError = error instanceof Error ? error.message : String(error);
        log.fail('run', error, { scope, messageId: first.messageId });
        const reason = redactSecrets(ledgerError).slice(0, 500);
        await streaming.sendMarkdown(
          first.chatId,
          bilingualMarkdown(`⚠️ 这条消息没能处理：${reason}`, `⚠️ This message could not be processed: ${reason}`),
          { replyTo: first.messageId },
        );
      } finally {
        task.ended();
        for (const messageId of ledgerMessageIds) void reactions.clear(messageId);
        if (ledgerClaimed) {
          await persistJobTerminalAndNotify({
            jobs,
            messageIds: ledgerMessageIds,
            state: ledgerState,
            ...(ledgerError ? { error: ledgerError } : {}),
            first,
            channel: streaming,
            scope,
            notify: (notificationScope, event) => notificationDispatcher.notify(
              notificationScope,
              event,
              run ? taskOf(run) : { cwd: first.workspaceCwd, request: first.content },
            ),
          });
        }
      }
    },
    (scope) => concurrencyStore.get(scope) ?? defaultScopeConcurrency,
  );
  const steering = new Steering({
    activeRuns,
    pending,
    jobs,
    policies: replyPolicies,
    reactions,
    prepare: prepareMessage,
  });
  adapter.onFollowUp?.((followUp) => {
    const scope = sessions.scopeForSession(followUp.sessionId);
    const workspaceCwd = sessions.workspaceForSession(followUp.sessionId);
    const target = scope === undefined ? undefined : scopeDirectory.entry(scope);
    if (scope === undefined || workspaceCwd === undefined || target === undefined) {
      log.warn('follow-up', 'no-destination', { sessionId: followUp.sessionId });
      // Nobody could see or stop it, and a goal would go on for many rounds.
      void followUp.run.stop();
      return;
    }
    const speakers = sessionSpeakers.get(followUp.sessionId);
    void presentFollowUp({
      ...runInputFor(scope, { ...target, workspaceCwd }),
      ...(speakers ? { speakers } : {}),
      handedOver: handedOverSessions.has(followUp.sessionId),
      provider: followUp.provider,
      model: followUp.model,
    }, { run: followUp.run, sessionId: followUp.sessionId, workspaceCwd })
      .catch((error: unknown) => log.fail('follow-up', error, { scope }));
  });

  const channelInput: Parameters<typeof startChannel>[0] = {
    appId: activeProfile.accounts.appId,
    appSecret: activeProfile.accounts.appSecret,
    tenant: activeProfile.tenant,
    adapter,
    sessions,
    workspaces,
    activeRuns,
    runPolicies,
    concurrencyStore,
    defaultScopeConcurrency,
    retentionStore,
    roleStore,
    isolationStore,
    scopeDirectory,
    overviewFile: paths.profilePath(profileName, 'overview.json'),
    quickCommandsFile: paths.profilePath(profileName, 'quick-commands.json'),
    archiver,
    defaultRetention: env.retentionMsgs,
    archiveMax: env.archiveMax,
    archiveMaxAgeDays: env.archiveMaxAgeDays,
    approvals,
    permissionPolicies,
    permissions,
    chatBubbles,
    reactions,
    steer: (scope, message) => steering.accept(scope, message),
    notificationPreferences,
    notificationChannels,
    notificationSinks,
    faultNotifier: (scope, title) => notificationDispatcher.notifyUrgent(scope, title),
    ...(defaultNotificationPreference
      ? { defaultNotificationPreference: { ...defaultNotificationPreference, events: [...defaultNotificationPreference.events] } }
      : {}),
    replyPolicies,
    executionModes,
    languagePolicies,
    questions,
    plans,
    densityStore,
    models,
    wizardStore,
    dshConfig,
    secretRequests,
    defaultRunTimeoutMs: activeProfile.preferences.runTimeoutMs ?? env.runTimeoutMs,
    defaultModel: effectiveProfileModel(liveSettingsModel, profileModel(), defaultModel),
    resolveDefaultModel: defaultModelFor,
    setDefaultModelPreference: async (model: string) => {
      await configStore.saveProfile(profileName, {
        tenant: activeProfile.tenant,
        appId: activeProfile.accounts.appId,
        appSecret: activeProfile.accounts.appSecret,
        model,
      });
      // The latest choice wins over an earlier one from the Web settings.
      liveSettingsModel = undefined;
    },
    accessManager,
    pending,
    defaultWorkspace,
    accessDefaultDeny: env.accessDefaultDeny,
    eventFreshnessMs: env.eventFreshnessMs,
    groupNoAt: env.groupNoAt,
    isTrustedBot: (openId) => fleet.isTrustedPeer(openId, profileName),
    botHandoffMax: env.botHandoffMax,
    handoffGuard,
    channelUpdates,
    restarts,
    pauseGoals: async (scopes) => await adapter.pauseGoals?.((sessionId) => scopes.includes(sessions.scopeForSession(sessionId) ?? '')) ?? 0,
    nativeCommand: async (target, line, { create }) => {
      const route = await resolveModelRoute(target.scope, target);
      if (route === undefined) return undefined;
      return runNativeCommand(
        {
          ...runInputFor(target.scope, { ...target, workspaceCwd: workspaces.cwdFor(target.scope) ?? defaultWorkspace }),
          ...route,
        },
        line,
        create,
        (sessionId) => {
          const speakers = sessionSpeakers.get(sessionId) ?? new Set();
          sessionSpeakers.set(sessionId, speakers.add(target.senderId ?? ''));
          handedOverSessions.delete(sessionId);
          // A goal goes on in turns of dsh's own; this line is all a person said about it.
          if (!create) return;
          const run = activeRuns.list(target.scope).find((candidate) => candidate.sessionId?.() === sessionId);
          if (run) run.addition = line;
          else activeRuns.rememberTask(sessionId, { request: line });
        },
      );
    },
    jobs,
    createDiagnosticBundle: async (request) => {
      const service = new ServiceManager({
        profile: dshProfileName,
        env: process.env,
        paths,
        version: currentVersion(),
      });
      const serviceStatus = await service.status().catch(() => undefined);
      return createDiagnosticBundle({
        version: currentVersion(),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        profile: profileName,
        dshProfile: dshProfileName,
        tenant: activeProfile.tenant,
        adapter: adapter.id,
        config: {
          credentialsConfigured: Boolean(activeProfile.accounts.appId && activeProfile.accounts.appSecret),
          allowedUsers: activeProfile.access.allowedUsers.length,
          allowedChats: activeProfile.access.allowedChats.length,
          admins: activeProfile.access.admins.length,
          groupNoAt: env.groupNoAt,
        },
        request,
        ...(serviceStatus
          ? {
              service: {
                installed: serviceStatus.installed,
                state: serviceStatus.state,
                platform: serviceStatus.platform,
                autostartEnabled: serviceStatus.autostartEnabled,
                detail: serviceStatus.detail,
              },
            }
          : {}),
        runtimeLogs: log.recent(200),
        knownSecrets: [
          activeProfile.accounts.appSecret,
          ...knownSecretsFromEnv(process.env),
        ],
        homeDir: homedir(),
      });
    },
    ...(options.createChannel ? { createChannel: options.createChannel } : {}),
    channelPingTimeoutSec: env.channelPingTimeoutSec,
    channelKeepalive: env.channelKeepalive,
    channelKeepaliveMs: env.channelKeepaliveMs,
    channelHealthPollMs: env.channelHealthPollMs,
    onChannelUnrecoverable: (error) => {
      // Last-resort self-heal (issue #108): the persistent channel could not
      // be restored by the SDK's ping timeout or the app-level keepalive, so
      // the engine cannot keep publishing a healthy heartbeat. Exit non-zero
      // so the managed service / guardian restarts it with a fresh WebSocket
      // generation. The guardian's takeover only engages once the engine
      // stops writing a fresh heartbeat, so no double-consumer results.
      log.fail('engine', 'channel-unrecoverable', {
        error: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 300);
    },
  };
  if (activeProfile.preferences.stopGraceMs !== undefined) {
    channelInput.stopGraceMs = activeProfile.preferences.stopGraceMs;
  }
  const bridge = await startChannel(channelInput).catch(async (error: unknown) => {
    await adapter.dispose?.();
    throw error;
  });
  streaming = chatBubbles.watch(adaptLarkChannel(bridge.channel));
  larkChannel = bridge.channel;
  // The first card that lists models should not have to wait for dsh to start.
  dshConfig.listProviders().catch((error: unknown) => log.warn('models', 'listing-failed', { error }));
  commandContextFor = bridge.commandContextFor;
  if (typeof bridge.channel.getBotIdentity === 'function') {
    const identity = bridge.channel.getBotIdentity();
    try {
      await fleet.registerIdentity(profileName, {
        openId: identity.openId,
        ...(identity.name ? { name: identity.name } : {}),
      });
    } catch (error) {
      await bridge.disconnect();
      await adapter.dispose?.();
      throw error;
    }
  } else {
    log.warn('fleet', 'identity-unavailable', {
      profile: profileName,
      error: 'channel does not expose getBotIdentity',
    });
  }
  
  const deliverUpdateResult = async (): Promise<void> => {
    await updateHandoff.deliverResult(async (state) => {
      if (!streaming) throw new Error('channel is not ready');
      const failureHint = guardianUpdateFailureHint(state.errorCode);
      const markdown = state.status === 'succeeded'
        ? bilingualMarkdown(
            `✅ dsh-lark-bot 已更新到 \`${state.targetVersion}\`，机器人已完成重载。`,
            `✅ dsh-lark-bot was updated to \`${state.targetVersion}\` and reloaded.`,
          )
        : bilingualMarkdown(
            `⚠️ dsh-lark-bot 更新到 \`${state.targetVersion}\` 失败。${failureHint.zh}`,
            `⚠️ Failed to update dsh-lark-bot to \`${state.targetVersion}\`. ${failureHint.en}`,
          );
      await streaming.sendMarkdown(state.route.chatId, markdown, {
        ...(state.route.messageId ? { replyTo: state.route.messageId } : {}),
        ...(state.route.threadId ? { threadId: state.route.threadId } : {}),
      });
      if (state.status === 'failed') {
        log.warn('upgrade', 'channel-update-failed', {
          id: state.id,
          targetVersion: state.targetVersion,
          error: state.error,
        });
      }
    });
  };
  void deliverUpdateResult().catch((error) => log.fail('upgrade', error, { step: 'deliver-result' }));
  await recoverDurableJobs(jobRecovery, jobs, pending, streaming, sessions);
  await notifyServer.start();
  process.env.DSH_LARK_NOTIFY_URL = notifyServer.url ?? '';
  process.env.DSH_LARK_ASK_URL = notifyServer.askUrl ?? '';
  process.env.DSH_LARK_PLAN_URL = notifyServer.planUrl ?? '';
  process.env.DSH_LARK_APPROVAL_URL = notifyServer.approvalUrl ?? '';
  process.env.DSH_LARK_FILE_URL = notifyServer.fileUrl ?? '';
  process.env.DSH_LARK_SECRET_URL = notifyServer.secretUrl ?? '';
  process.env.DSH_LARK_CONFIGURE_URL = notifyServer.configureUrl ?? '';
  const heartbeat = startHeartbeat(
    paths.profilePath(profileName, 'guardian', 'heartbeat.json'),
    process.pid,
    env.heartbeatMs,
    () => bridge.channelHealth?.(),
  );
  // Version equality only proves that replacement files were loaded. Mark the
  // handoff successful after the channel, callback server, and heartbeat are
  // all ready so a bridge that fails during startup cannot report success.
  await updateHandoff.reconcile(runningVersion);
  void deliverUpdateResult().catch((error) => log.fail('upgrade', error, { step: 'deliver-result' }));
  const updateResultTimer = setInterval(() => {
    void updateHandoff.reconcile(runningVersion).then(deliverUpdateResult).catch((error) => log.fail('upgrade', error, { step: 'deliver-result' }));
  }, 2_000);
  updateResultTimer.unref?.();
  void restarts.deliver(async (route) => {
    await liveChannel().sendMarkdown(
      route.chatId,
      bilingualMarkdown(`✅ 已重启，当前版本 \`${currentVersion()}\`。`, `✅ Restarted, running version \`${currentVersion()}\`.`),
      { replyTo: route.messageId, ...(route.threadId ? { threadId: route.threadId } : {}) },
    );
  }).catch((error: unknown) => log.fail('restart', error, { step: 'deliver-result' }));
  // Periodic new-version detection (issue #15): logs by default; pushes a
  // Feishu notification when DSH_LARK_UPGRADE_NOTIFY=1 and a target chat is
  // configured.
  const updateNotifier = new UpdateNotifier({
    current: currentVersion(),
    notify: env.upgradeNotify,
    notifyChat: env.upgradeNotifyChat,
    intervalMs: env.upgradeCheckIntervalMs,
    send: async (chatId, markdown) => {
      if (!streaming) return;
      await streaming.sendMarkdown(chatId, markdown);
    },
    log: {
      warn: (category, event, fields) =>
        log.warn(category, event, fields as Record<string, unknown>),
    },
  });
  updateNotifier.start();

  const startedAt = new Date().toISOString();
  log.info('cli', 'started', {
    profile: profileName,
    home: paths.root,
    tenant: activeProfile.tenant,
    workspace: defaultWorkspace,
    mode: 'engine',
  });

  let stopped = false;
  return {
    profile: profileName,
    home: paths.root,
    status: () => ({
      state: stopped ? 'stopped' : 'running',
      profile: profileName,
      home: paths.root,
      adapterId: adapter.id,
      startedAt,
      workspace: defaultWorkspace,
      notifyUrl: notifyServer.url,
    }),
    updateSafeSettings: (settings) => {
      // An unrelated Web edit must not undo a later `/model default`.
      if (settings.model !== defaultModel) liveSettingsModel = settings.model;
      defaultModel = settings.model;
      defaultScopeConcurrency = settings.scopeConcurrency;
      defaultNotificationPreference = notificationPreferenceFor(settings.notificationDefault);
      notificationDispatcher.setDefaultPreference(defaultNotificationPreference);
      channelInput.defaultScopeConcurrency = defaultScopeConcurrency;
      channelInput.defaultModel = effectiveProfileModel(
        liveSettingsModel,
        profileModel(),
        defaultModel,
      );
      if (defaultNotificationPreference) {
        channelInput.defaultNotificationPreference = defaultNotificationPreference;
      } else {
        delete channelInput.defaultNotificationPreference;
      }
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      updateNotifier.stop();
      clearInterval(updateResultTimer);
      heartbeat.stop();
      await notifyServer.stop();
      await bridge.disconnect();
      await adapter.dispose?.();
      await Promise.all([
        sessions.flush(),
        workspaces.flush(),
        roleStore.flush(),
        scopeDirectory.flush(),
        isolationStore.flush(),
        permissionPolicies.flush(),
        notificationPreferences.flush(),
        replyPolicies.flush(),
        executionModes.flush(),
        jobs.flush(),
      ]);
    },
  };
}

/** Web's live composition layer overrides the profile snapshot captured at boot. */
export function effectiveProfileModel(
  liveSettingsModel: string | undefined,
  profileModel: string | undefined,
  environmentModel: string,
): string {
  return liveSettingsModel ?? profileModel ?? environmentModel;
}

function notificationPreferenceFor(
  value: RuntimeEnv['notificationDefault'],
): NotificationPreference | undefined {
  if (value === 'off') return undefined;
  return {
    events: value === 'all'
      ? ['completed', 'failed', 'approval']
      : ['completed', 'failed'],
    mentionUserIds: [],
    sinks: [],
    approvalReminderMs: 10 * 60_000,
  };
}

export async function runBot(options: StartOptions): Promise<void> {
  const env = loadRuntimeEnv(mergeStartEnv(options));
  const profileName = options.profile ?? 'default';
  const engine = await startBridgeEngine({
    env,
    profileName,
    allowOnboarding: false,
  });
  process.stdout.write(`dsh-lark-bot 已启动，profile=${profileName}\n`);
  await waitForShutdown();
  await engine.stop();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForShutdown(): Promise<void> {
  return new Promise((resolve) => {
    const shutdown = (): void => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}
