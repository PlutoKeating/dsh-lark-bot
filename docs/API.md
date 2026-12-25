# API 契约 · API Contract

> 本文记录 dsh-lark-bot 的包导出、模块契约与本地状态。内部模块契约随版本演进，以源码为准。
> This file records package exports, module contracts and local state of dsh-lark-bot.

## 1. 运行时环境 · Runtime environment

`src/config/env.ts` 提供：

```ts
export interface RuntimeEnv {
  home: string;
  tenant: LarkTenant;
  appId: string | undefined;
  appSecret: string | undefined;
  workspace: string | undefined;
  dshCommand: string;
  dshArgs: string[];
  dshExplicit: boolean;
  provider: string;
  model: string;
  maxTokens: number | undefined;
  runTimeoutMs: number;
  stopGraceMs: number;
  groupNoAt: boolean;
  groupPollMs: number;
  botHandoffMax: number;
  scopeConcurrency: number;
  notificationDefault: NotificationDefault;
  permissionDefault: PermissionPolicy;
  retentionMsgs: number;
  archiveMax: number;
  archiveMaxAgeDays: number;
  accessDefaultDeny: boolean;
  eventFreshnessMs: number;
  heartbeatMs: number;
  guardianDisabled: boolean;
  upgradeNotify: boolean;
  upgradeNotifyChat: string | undefined;
  upgradeCheckIntervalMs: number;
  guardianProfile: string;
  guardianBridgeProfile: string;
  guardianPollMs: number;
  guardianStaleMs: number;
  guardianEngineDeadMs: number;
  channelPingTimeoutSec: number;
  channelKeepalive: boolean;
  channelKeepaliveMs: number;
  channelHealthPollMs: number;
}

export function loadRuntimeEnv(source?: NodeJS.ProcessEnv): RuntimeEnv;
```

环境变量前缀统一为 `DSH_LARK_*`，敏感值只保留在运行时对象中，不写入日志或提交。完整清单见
[`MANUAL.md`](MANUAL.md) §9 与 `.env.example`；本节仅列关键项：

- `DSH_LARK_PERMISSION_DEFAULT`：没有单独设置的会话使用的权限策略，`ask`（默认）/ `allow` / `deny` / `bypass`。
- `DSH_LARK_MODEL_CATALOG_URL`：models.dev 兼容目录地址，只用来判断模型能否看图；默认使用公开 `api.json`。
- `DSH_LARK_DSH_COMMAND` / `DSH_LARK_DSH_ARGS`：可选；未设置时自动发现本机 `@deepseek-ai/dsh` 安装路径。
- `DSH_LARK_MAX_TOKENS`：可选，SDK-created agent 的每请求输出 token 上限。
- `DSH_LARK_ACCESS_DEFAULT_DENY`：无白名单时是否拒绝私聊（默认 `false`，兼容 onboarding）。
- `DSH_LARK_EVENT_FRESHNESS_MS`：过期消息拒绝窗口（默认 `600000`，`0` 关闭）。
- `DSH_LARK_GROUP_NO_AT`：是否轮询已登记群聊的未 @ 消息（默认 `false`）；开启时必须配置
  非空 `allowedUsers`，并要求应用具有 `im:message.group_msg` 权限。
- `DSH_LARK_GROUP_POLL_MS`：无 @ 群消息轮询间隔（默认 `3000`，最小 `1000` 毫秒）。
- `DSH_LARK_PROFILE` / `DSH_LARK_DSH_PROFILE`：多实例 service 自动写入的 bridge/dsh profile
  identity；普通单实例无需手工设置。
- `DSH_LARK_BOT_HANDOFF_MAX`：共享 fleet 中连续可信 bot @ 交接上限，默认 `6`、最小 `2`；
  任一通过 freshness 检查的真人消息重置。
- `DSH_LARK_RUN_TIMEOUT_MS`：单次运行空闲超时（持续无活动事件才终止，活跃任务不会被误杀），
  默认 `300000`。
- `DSH_LARK_STOP_GRACE_MS`：SIGTERM 后等待优雅退出再 SIGKILL 的宽限期，默认 `5000`。
- `DSH_LARK_SCOPE_CONCURRENCY`：每个 scope 允许的并行 run 数，默认 `2`（`1` 为严格串行）。
- `DSH_LARK_NOTIFICATION_DEFAULT`：无 scope 覆盖时的提醒策略，`off`（默认）/
  `completed`（完成+失败）/ `all`（完成+失败+审批）。
- `DSH_LARK_RETENTION_MSGS`：每个 scope + workspace 保留的对话条数，默认 `40`（`0` 表示不裁剪）。
- `DSH_LARK_ARCHIVE_MAX`：每个 scope + workspace 最多保留的归档数，默认 `50`（`0` 关闭清理）。
- `DSH_LARK_ARCHIVE_MAX_AGE_DAYS`：归档最大保留天数，默认 `90`（`0` 关闭按龄清理）。
- `DSH_LARK_DISABLED`：`1` 时保持桥接引擎停止（插件仍作为标准插件加载）。
- `DSH_LARK_HEARTBEAT_MS`：桥接引擎心跳写入间隔，默认 `5000`（安全网守护的存活信号）。
- `DSH_LARK_GUARDIAN_DISABLED`：`1` 时安全网守护进程保持停止。
- `DSH_LARK_GUARDIAN_PROFILE`：守护监视 / 重启的 dsh profile，默认 `dsh-lark`。
- `DSH_LARK_GUARDIAN_BRIDGE_PROFILE`：提供飞书凭据与白名单的桥接状态 profile，默认 `default`。
- `DSH_LARK_GUARDIAN_POLL_MS`：守护看门狗轮询间隔，默认 `2000`。
- `DSH_LARK_GUARDIAN_STALE_MS`：心跳超时阈值，默认 `15000`。
- `DSH_LARK_GUARDIAN_ENGINE_DEAD_MS`：dsh 进程存活但心跳持续超时该时长即判定桥接引擎已死
  并接管，默认 `120000`。
- `DSH_LARK_GUARDIAN_SAFE_ADAPTER`：安全模式引擎选择，`auto`（默认，SDK 流式优先、失败回退
  headless）/ `sdk`（强制 SDK）/ `headless`（跳过预置）。
- `DSH_LARK_GUARDIAN_SAFE_TIMEOUT_MS`：安全模式单任务空闲超时（持续无活动事件才终止），默认
  `600000`；到时停止运行并渲染超时卡。
- `DSH_LARK_GUARDIAN_CARD_DENSITY`：安全模式任务卡片密度，默认 `detailed`
  （`compact` / `standard` / `detailed`）。
- `DSH_LARK_UPGRADE_REGISTRY`：把版本探测与 `/upgrade` 下载固定到一个 npm registry。默认不设：探测先问官方
  registry，连不上再用用户自己的 npm 配置；下载先用用户自己的 npm 配置，再用官方 registry。
- `DSH_LARK_UPGRADE_PROXY`：`/upgrade` 下载时给 npm 用的 HTTP 代理。安装服务的终端里有 `HTTPS_PROXY` / `HTTP_PROXY`
  时自动记录；飞书连接与模型请求不使用它。
- `DSH_LARK_UPGRADE_CHECK`：`doctor`、`/version`、`/upgrade` 与 `/new` 是否探测 npm 最新版本（默认开启，
  `0` 关闭；探测为 best-effort，失败不影响 doctor 结果，issue #15）。`/version` 与通知器的内存
  探测缓存**成功 1h、失败仅 15s**（issue #110），避免一次瞬时 registry 卡顿被误报为长时间
  「最新版本查询暂不可用」。
- `DSH_LARK_UPGRADE_CHECK_INTERVAL_MS`：桥接引擎周期检查新版本的间隔（默认 6h，`0`
  关闭；发现新版本默认记日志，issue #15）。
- `DSH_LARK_UPGRADE_NOTIFY` / `DSH_LARK_UPGRADE_NOTIFY_CHAT`：`true` 时发现新版本向
  指定 chat 推送飞书通知（默认仅日志；issue #15）。

## 2. 本地状态路径 · Local state paths

`src/config/app-paths.ts` 提供：

```ts
export interface AppPaths {
  root: string;
  configFile: string;
  fleetFile: string;
  handoffFile: string;
  botDshHome: (name: string) => string;
  serviceDir: string;
  serviceEnvFile: (profile: string) => string;
  serviceMetadataFile: (profile: string) => string;
  serviceIntentFile: (profile: string) => string;
  serviceLockDir: (profile: string) => string;
  serviceLogFile: (profile: string) => string;
  profileDir: (profile: string) => string;
  profilePath: (profile: string, ...parts: string[]) => string;
  sessionsFile: (profile: string) => string;
  jobsFile: (profile: string) => string;
  permissionPoliciesFile: (profile: string) => string;
  notificationPreferencesFile: (profile: string) => string;
  notificationChannelsFile: (profile: string) => string;
  replyPoliciesFile: (profile: string) => string;
  executionModesFile: (profile: string) => string;
  languagePoliciesFile: (profile: string) => string;
  archivesDir: (profile: string) => string;
  workspacesFile: (profile: string) => string;
  mediaDir: (profile: string) => string;
  logsDir: (profile: string) => string;
}

export function resolveAppPaths(root?: string): AppPaths;
```

默认根目录为 `~/.dsh-lark`，可通过 `DSH_LARK_HOME` 覆盖。

桥接引擎日志：以 JSON Lines 输出到 stderr（由 dsh 宿主进程捕获；`logs/bot.log` 是
0.6.0 独立服务时代的遗留路径，0.7.0 起不再写入）。

安全网守护相关本地状态：

- 守护状态：`~/.dsh-lark/guardian.json`（dsh profile / 桥接 profile / 安全 profile /
  `profileSeenUp` / `mode` / `relaunchedPid`，0600）。
- 桥接心跳：`profiles/<bridge-profile>/guardian/heartbeat.json`
  （`{ pid, startedAt, ts }`，桥接引擎每 `DSH_LARK_HEARTBEAT_MS` 原子写入，0600）。
- 飞书内更新状态：`profiles/<bridge-profile>/guardian/update.json`（精确 npm 版本、请求路由、
  running/succeeded/failed 状态与一次性终态回执，0600）。
- 仅核心安全 profile：`$DSH_HOME/profiles/<dsh-profile>-safe`（`dsh-base` + `dsh-headless`，
  无第三方插件）。
- 安全模式 SDK profile：`$DSH_HOME/profiles/dsh-lark-safe-sdk`（`dsh-base` + `dsh-sdk-app`，
  无第三方插件、无 bridge 工具，由守护优先使用）。

### 2.1 Profile 配置 · Profile config

`src/config/profile-store.ts` 提供：

```ts
export interface ProfileConfig {
  schemaVersion: 1;
  agentKind: 'dsh';
  tenant: 'feishu' | 'lark';
  accounts: { appId: string; appSecret: string };
  workspaces: { default: string | undefined };
  preferences: {
    model: string | undefined;
    stopGraceMs: number | undefined;
    runTimeoutMs: number | undefined;
  };
  access: {
    allowedUsers: string[];
    allowedChats: string[];
    admins: string[];
  };
}
```

`ConfigStore` 负责读写 `~/.dsh-lark/config.json` 与 active profile；App Secret 以文件权限 `0600`
写入。扫码绑定得到的 `operatorOpenId` 会自动加入 `allowedUsers` 与 `admins`。

### 2.2 dsh Web 设置契约

`src/plugin.ts` 导出同名 `interface Config` 与 Schemastery `const Config`。展示值会合入 `ConfigStore` 中实际生效的
profile，因此扫码绑定的 App ID、workspace、模型可见；`appSecret` 标记为 secret，不返回浏览器。

包导出 `./client → dist/client.js`，`package.json#dsh.client` 注入 `@deepseek-ai/dsh-client-ui-settings`。浏览器半侧
（`src/client/settings-card.tsx`）在插件页的 `plugins.bundle.config` 位置注册配置卡，通过 `configForms.mutate` 带 revision
提交；只读时禁用保存。字段：`tenant`、`appId`、`appSecret`、`workspace`、`model`、`scopeConcurrency`、
`notificationDefault`、`permissionDefault`。

Host 半侧监听配置变化：`model`、`scopeConcurrency`、`notificationDefault` 调用 engine `updateSafeSettings` 热更新，不停止
运行中的任务；其余字段串行重连 bridge。

`src/bot/run-policy.ts` 提供内存级 `RunPolicyStore`，按 scope 覆盖运行超时：

```ts
export class RunPolicyStore {
  get(scope: string): number | undefined;
  set(scope: string, runTimeoutMs: number): void;
  clear(scope: string): boolean;
}
```

飞书命令 `/timeout [N|off|default]` 读写该 store，覆盖值优先于 profile / 环境变量默认值。

`src/bot/concurrency-store.ts` 提供内存级 `ConcurrencyStore`，按 scope 覆盖并行 run 上限；
`/concurrency [N|default]` 读写，覆盖值优先于 `DSH_LARK_SCOPE_CONCURRENCY`（默认 2）。

`src/bot/isolation-store.ts` 提供持久化 `IsolationStore`（`<profile>/isolation.json`，0600），
按 chat 保存 `group|topic|member`。`src/bridge/scope-isolation.ts` 是消息与 card action 共用的纯
scope resolver：私聊始终用 chat ID；group 共用 chat ID；topic 使用 `chat:thread`；member 使用
`chat:member:open_id`。`/isolation` 只读对所有成员开放，修改仅管理员；切换不触碰已有 store。
运行、审批与问答卡的 action value 固化创建时 scope，避免模式切换后重算而失联；`/stop` 同时
遍历操作者当前可达的 group / topic / member scope。成员模式缺少 sender identity 时拒绝路由，
不会降级为共享群 scope。带 member scope 的 card action 还必须由同一 `open_id` 操作，其他成员
或缺失 operator identity 时失败关闭；group / topic 卡保持共享群既有语义。运行卡的 owner 从
入队时已经固化的 member scope 还原，不重读当前策略。

`src/bot/permission-policy-store.ts` 提供持久化 `PermissionPolicyStore`（`<profile>/permission-policies.json`，0600），
保存一个全局值和按 scope 的值，取值 `ask|allow|deny|bypass`。`get(scope)` 的优先级为 scope > 全局 > 部署默认 > `ask`。
`src/bot/permission-control.ts` 的 `PermissionControl` 在写入后把策略应用到运行中的任务：`allow` / `bypass` 结算等待中的
审批，`bypass` 另批准等待中的计划，并调用 adapter `refreshPermissions`。
`/permission [ask|allow|deny|bypass|default] [global|scope]` 查询开放，修改仅管理员；目标 scope 必须属于当前 chat，
`default` 让 scope 跟随全局。`tools/pre-execute` 先向 `/approval` 发 `policyCheckOnly` 请求，再走只读快速通道或计划门：
`deny` 拒绝全部工具调用，`ask` 对低风险静默放行、对高风险一次性审批，`allow` 自动通过逐工具审批，`bypass` 直接放行。

`src/bot/notification-preference-store.ts` 提供 `NotificationPreferenceStore`（schema 2，
`<profile>/notification-preferences.json`，0600），按 immutable scope 保存目标、
`completed|failed|approval|urgent` 事件、mention open_id、出站渠道 id（`sinks`）与审批提醒延迟。更新为 awaited atomic write，
并用 `false` 保存相对 Web profile default 的显式关闭；缺项继承 `notificationDefault`，`undefined`
重置为继承。失败回滚。`NotificationDispatcher` 在 durable job 终态落盘后发送完成/失败提醒，并按偏好 `sinks`
追加转发到出站渠道；`notifyUrgent()` 面向突发/故障事件广播到全部启用渠道。审批卡
创建后启动单次 timer，结算/取消即清除。发送失败只记日志，不改变 job/approval outcome。

`src/bot/reply-policy-store.ts` 提供 `ReplyPolicyStore`（`<profile>/reply-policies.json`，0600），
按 scope 保存 `whileBusy`（`steer` 默认 / `queue` / `interrupt`）与
`mergeWindowMs/maxBatchSize/minIntervalMs/dedupeWindowMs`；默认即时逐条回复且不启用内容近似去重。
`/replies` 查询开放，修改允许 profile 管理员或当前群的群主/群管理员；
群角色通过 `im.v1.chat.get` 的 `owner_id/user_manager_id_list` 实时校验且失败关闭，awaited atomic write 失败会回滚。
`JobLedger.enqueueWithDeduplication` 在同一串行 durable transaction 内完成近似判断与入队，返回
`inserted|message-id-duplicate|content-duplicate`，避免并发消息同时越过检查。任务身份要求 sender、
scope、workspace、`rawContentType` 与资源描述均一致，再比较正文：短文本仅规范化精确匹配，长文本
使用高阈值字符 bigram Dice；不同附件不会因相同说明文字被误拦，相似命中会明确回执且不执行。

`src/bot/active-runs.ts` 的 `ActiveRuns` 允许同一 scope 持有多个并发 run，并记录各自的 workspace 与可选 `steer`：
`list(scope)` / `count(scope)` 与 `listWorkspace` / `countWorkspace(scope, cwd)` 查询，`interrupt(scope)`、
`interruptWorkspace(scope, cwd)` 终止一组，`interruptRun(scope, runId)` 定向终止单个。
`src/bot/pending-queue.ts` 的 `PendingQueue` 支持按 scope 的并发上限
（`concurrencyFor(scope)` 构造参数），同一 scope 可并行 flush 多个批次；
`block(scope)` 只阻止新批次启动，不影响已运行的批次；正常 agent dispatch 不额外 block，
使 `/concurrency` 的并行槽能让多个完成结果进入同一回复合并窗口。

`runAgentBatch`（`src/bridge/run-flow.ts`）按 `maxConcurrency` 拒绝超限 run；会话已有任务在跑时，并发 run 使用全新
session，避免共享同一会话。

`src/bridge/steering.ts` 的 `Steering.accept(scope, message)` 决定进行中的消息去向：返回 `true` 表示已插入、暂存或已转为
中断重跑，返回 `false` 表示调用方应按新任务排队。`prepareTask(scope, cwd)` 覆盖任务准备期。

`src/config/access-manager.ts` 的 `AccessManager` 把 `/invite user|admin|group|list|remove` 的
变更持久化到当前 profile 的访问白名单（`list` 为只读；其余写操作仅管理员可执行，见
`src/commands/index.ts` 的 `requireAdmin` 守卫）。

`src/bot/model-store.ts` 提供内存级 `ModelStore`，按 scope 覆盖模型：

```ts
export class ModelStore {
  get(scope: string): string | undefined;
  set(scope: string, model: string): void;
  clear(scope: string): boolean;
}
```

飞书命令 `/model use <provider/model>` 写该 store（也兼容唯一模型 ID，下一轮消息生效），
`/model reset` 清除覆盖。

`src/bot/execution-mode-store.ts` 提供持久 `ExecutionModeStore`：

```ts
type ExecutionMode = 'quick' | 'balanced' | 'deep';
get(scope: string): ExecutionMode; // 默认 balanced
set(scope: string, mode: ExecutionMode): Promise<void>;
flush(): Promise<void>;
```

状态原子写入 `<profile>/execution-modes.json`（0600），失败时回滚内存值并向命令/卡片回调传播失败。`/mode`（别名 `/effort`）无参数时发送双语选择卡，有参数时直接设置当前 immutable scope；卡片动作必须仍属于生成时的 scope 与 operator。`runAgentBatch` 在 run 创建时接收 `executionMode` 快照，并把统一执行指导加入 prompt，所以后续设置不会影响已经运行的 adapter。三档都明确保留安全、工具权限与计划审批边界。

`src/config/dsh-config.ts` 的 `DshProviderManager` 直接读写 dsh 自己的配置，改动在下一个请求生效、无需重启。底层存储为
`src/config/dsh-settings-store.ts` 的 `DshSettingsStore`：

- 模型配置是 `cordis.patch.yml` 中的三行 `llm-deepseek` / `llm-pi-ai`（`providers` 字典）/ `agent-default-model`，按整行
  覆盖。读取时由弱到强合并各用户 profile 的 `$DSH_HOME/profiles/<name>/cordis.patch.yml`（最近修改的优先）与 home 级
  `$DSH_HOME/cordis.patch.yml`；写入只落 home 级，使用文件锁与原子替换。
- `$DSH_HOME/.credentials.yaml`：`version: 1`，`refs` 存密钥值，`records` 存账号登录（0600）。模型配置只保存 `apiKeyEnv`
  引用。
- `listProviders()` 只返回配置过或能用的服务商；没有启用的线路（例如只登录了账号时的 DeepSeek API）不出现。

```ts
export class DshProviderManager {
  listProviders(options?: { refresh?: boolean }): Promise<DshProviderSummary[]>;
  availableProviders(): Promise<Array<{ id: string; name: string }>>;
  connectProvider(draft: DshProviderDraft, credentialRef: string): Promise<DshProviderSummary & { problem?: string }>;
  useModel(selection: string, admin: boolean): Promise<{ provider: string; model: string } | undefined>;
  defaultModelSelection(): Promise<{ provider: string; model: string } | undefined>;
  resolveModelRoute(modelId: string): Promise<{ provider: string; model: string } | undefined>;
  resolveRuntimeModelRoute(modelId: string): Promise<{ provider: string; model: string } | undefined>;
  linkCredentialRefIfMissing(providerId: string): Promise<boolean>;
  setDefaultModel(model: string): Promise<{ provider: string; model: string }>;
  upsertDeepseekProvider(input: { baseURL?; apiKeyEnv?; apiKey? }): Promise<void>;
  removeDeepseekProvider(): Promise<void>;
  addDeepseekModel(input: DshModelEntry): Promise<void>;
  removeDeepseekModel(id: string): Promise<boolean>;
  upsertPiAiProvider(input: DshPiAiProviderInput): Promise<void>;
  removePiAiProvider(id: string): Promise<boolean>;
  addPiAiModel(providerId: string, input: DshModelEntry): Promise<void>;
  removePiAiModel(providerId: string, modelId: string): Promise<boolean>;
  setCredential(ref: string, value: string): Promise<void>;
  removeCredential(ref: string): Promise<boolean>;
  listCredentialRefs(): Promise<string[]>;
  hasCredential(ref: string): Promise<boolean>;
}
```

pi-ai 协议白名单对齐官方 `supportedProtocols()`：`openai-completions` / `openai-responses` /
`anthropic-messages`；自定义 provider 按官方 schema 需要 `api` + `baseURL` + 非空 `models`。
**服务商和模型列表只问 dsh**。`DshProviderManager` 通过适配器的 `listModels()` 向 dsh 进程发送 `lark/models` 请求（`src/adapters/dsh/sdk-models.ts`）：
有配置相同的进程在运行就直接问它，否则启动一个短命进程；刚改过密钥时一律用新进程。dsh 用已保存的密钥读取每个服务商当前的模型列表，
每个服务商 10 秒超时，互不影响。

- 结果缓存 10 分钟，配置或密钥变化后立即失效。到期后最多等 3 秒，超过就先给出上次的列表；拉取失败后隔 1 分钟再试。拉取失败时沿用上次的列表，并在 `stale` 里给出原因和时间。
- 服务商提供、但 dsh 还没有登记的模型带 `unserved`。`useModel()` 在管理员选中它时才写入 dsh 配置，
  随后向 dsh 核实，dsh 不接受就撤回并报错。
- 填错的 DeepSeek 密钥由官方地址核对；使用其他地址时不核对。
- `connectProvider()` 用已保存的密钥连接服务商：内置服务商只写 `apiKeyEnv`；自定义地址先拉取列表，成功后才写入配置。
  地址不提供列表时由调用方给出协议和模型 ID。
- 每轮运行的路由由 `routeOf()` 决定：写明服务商的选择只看本地配置，不等待网络。只写模型名时依次看：选定的默认模型、配置过的
  DeepSeek API、已登录的 DeepSeek 账号、其他服务商。

**能否看图**：dsh 配置里声明的值优先，从不覆盖。没有声明时查询公开目录 models.dev：先看同一域名的服务商，没有收录时看其他服务商是否过半数支持；
仍然未知就按只收文字处理，不按模型名称猜测。可用 `/model add <provider> <modelId> --input-modalities text,image` 声明。
`ModelsDevCatalog` 采用 5 秒超时、16 MiB 响应上限、15 分钟进程内缓存，失败后沿用上次结果且 1 分钟内不再请求。

编辑模型列表时按 id 合并，已有模型的其他字段原样保留。所有修改都在文件锁内先读后写，同时到达的修改不会互相覆盖。
pi-ai 的 `baseURL` 由 `normalizeBaseUrl()` 归一化：填根域名（如 `https://www.kingapi.xyz`）时
自动补全为 `/v1`；误填 `.../chat/completions`、`.../responses`、`.../messages` 等完整接口地址时
自动去掉末尾操作路径（dsh 的 pi-ai 适配器会自行追加 `/chat/completions` 等路径，保留完整端点
会导致请求 URL 双写路径、网关返回 404）。deepseek-official 的 `baseURL` 走
`normalizeDeepseekBaseUrl()`：同样去掉末尾操作路径，但保留裸根域名（官方 API 在根路径提供
接口，不强制补 `/v1`）。
模型优先级：scope 覆盖（`/model use`）> profile `preferences.model` > dsh
`agent-default-model`（`/model default` 写入）> `DSH_LARK_MODEL`；代码不提供固定模型默认值。
`/model default` 按 dsh 官方 schema 写入 `{ provider, model }`（provider 由
`useModel()` 从模型自动解析，找不到模型时报错）。每轮运行前
`src/cli/commands/run.ts` 用 `resolveRuntimeModelRoute()` 解析路由，并在模型能看图而配置没有声明时写入该模型的条目
（DeepSeek 官方为 `inputModalities`，自定义网关为 `input`），因为 dsh 把未声明的模型视为只支持文本。
DeepSeek 官方地址且没有自定义模型列表时由 dsh 跟随官方实时列表，不写入。随后路由传给适配器：SDK 适配器
（`src/adapters/dsh/sdk-adapter.ts`）在路由变化时为下一轮启动新进程，旧进程跑完手头任务再关闭，
`linkCredentialRefIfMissing()` 在运行前把「凭据名 == provider ID」的老配置自动补齐
`apiKeyEnv` 关联。dsh runtime 启动后异步注册 llm-pi-ai 路由（约几百毫秒），
`SdkDshAdapter` 对 initialize 握手做同进程轮询重试（issue #47 二次修复）。

`src/adapters/index.ts` 的 `resolveAdapterRoute()` 在 SDK profile provision 前解析启动 route：
显式 provider+model 直接通过；仅 model 时用 `routeOf()` 找 owner；两者均为空时读取对象形式
`defaultModelSelection()`；单边配置与默认 route 不一致或最终仍缺字段时，`buildAgentAdapter()` 抛出
本项目可操作的配置错误。run 与 doctor 都走该工厂，因此不会出现 doctor 与消息路径行为漂移。

`snapshotServiceEnv(source, extraKeys, inherited)` 只合并白名单受管键，顺序为旧 service env → 当前
shell（后者覆盖）；`ServiceManager.buildSpec()` 每次 install/start/restart 都先读取原 0600 env 文件，
所以稀疏 shell 不会擦除已有 `DSH_LARK_PROVIDER`，显式新值仍可正常替换。函数拒绝持久化 bridge
callback URL/token、E2E/live-upgrade 开关与 update-worker 标记；当 update-worker 重启受管服务时保留
已有 PATH，不接受 npx 临时 cache/cwd PATH 覆盖。

交互式管理：`/providers`（或裸 `/provider`、`/model`、`/key`）打开管理卡片
（`src/card/config-cards.ts`），BotFather 式多轮向导由 `src/commands/config-wizard.ts` 驱动，
主卡用下拉框列出全部可用模型，选中项为按 scope / role / profile / dsh / env
优先级解析出的实际当前模型，并始终提供“恢复默认”；选项值是明确的 `provider/model` 路由，
直接切换只写 per-scope `ModelStore`，下一轮生效且不清空会话上下文。文字命令同样接受
`/model use <provider/model>`，并继续兼容无歧义的裸模型 ID。
per-scope 向导状态由 `src/bot/wizard-store.ts` 持有（30 分钟无操作过期）；卡片 action
`value.cmd === 'wizard'`（携带 `submit` / `choose` / `confirm` / `cancel` 标记）与 `cfg` 系列
在 `src/bridge/channel.ts` 的 `cardAction` 路由中接线（provider、凭据和全局默认等持久化写操作
仅管理员；per-scope 模型热切换与 `/model use` 一致，对普通会话成员开放）。
所有卡片均为 schema 2.0：按钮由 `src/card/kit.ts` 生成，占满一行，一行只有一个（`test/card/mobile-layout.test.ts` 对所有
卡片检查）；需要收集输入/选择的步骤把 `input` / `select_static` 与 `form_action_type: "submit"`
按钮一起包进 `form` 容器，回调经 `action.form_value` 返回，否则输入值不会随按钮回调送达。

dsh 兼容矩阵的**单一事实来源**为 `src/config/dsh-compat.ts`（`DSH_COMPATIBILITY`），
由 `scripts/` 下的上游检查与兼容探测读取；升级流程见
[`COMPATIBILITY.md`](COMPATIBILITY.md)。
`src/adapters/dsh/managed-profile.ts` 描述受管 profile 的全部文件；`isManagedProfileCurrent` 比较内容与本包链接，
`ensureManagedProfile` 在不一致时重写。组件来自已安装的 dsh，不运行包管理器。
`lark_notify` / `lark_ask_user` / `lark_request_plan_approval` 直接向宿主 registry 注册 raw JSON Schema tool definition；
`dsh-lark-bot/approval` 以 structural listener 接入宿主 `approval/request`；两者都不携带第二份 `dsh-tools`。

`src/session/store.ts` 的 `SessionStore`（schema 2）按 canonical `scope + workspace cwd` 保存各自最近 `retention` 条对话
（默认 40），`recordExchange` 支持传入 `{ retention, onArchive }`：超出保留窗口的消息先交给
`onArchive` 归档，再裁剪。会话由 dsh 原生续接。
同一 `sessions.json` 在对应 workspace state 中保存该 session 的累计
`inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens`，以及最近 32 个按 `sessionId` / canonical
`provider/model` 区分的协议 `contexts` 快照。`recordUsage` 只累加实际出现的非负字段；`recordContextUsage`
仅在 run 已知 native session 与有效模型时更新对应身份的快照；`metricsFor(scope, cwd, currentIdentity)` 只在 workspace 与身份完全一致时返回
`contextUsedTokens/contextWindow`，否则仅返回累计 token，避免模型切换、会话自愈或并行 run 交错后
误报旧占用。`clear(scope,cwd)`（由 `/new`、`/reset` 使用）只清当前 workspace 的会话与指标，
`/cd` / `/ws use` 会中断原 workspace active run，但不清理其数据，切回可续接；`clearSession(scope,cwd)` 的原生绑定自愈保留该 workspace 的
指标和 transcript。v0.16.0 以前格式的文件在启动时改名为 `sessions.json.v1.bak`，并从空状态开始。

`src/bot/job-ledger.ts` 的 `JobLedger` 使用独立 `jobs.json` schema 1。`enqueue(message)` 仅在原子
0600 snapshot 成功后返回，并按平台 `messageId` 幂等；`markRunning`、`checkpoint`、`finish` 记录
状态机 `queued → running → completed|failed|interrupted`。checkpoint 只允许阶段、工具名、runId 与
nativeSessionId，不保存 reasoning 或 tool input。`recoverInterrupted()` 只在 outbound channel ready 后将
启动前冻结的 running 转为 interrupted，并持久化待通知标记；通知失败或进程再次退出会在下次启动继续投递。
启动恢复只自动重放 queued。`retry(messageId,scope,cwd)` 仅允许当前 scope + workspace
的 failed/interrupted，并增加 attempts。`list/get/counts` 同样强制该隔离边界，终态裁剪为最近 500 条。
`/jobs [list|show <messageId>|retry <messageId>]` 提供对账；`/status` 显示排队条数。账本损坏会原名旁移为 `.corrupt-<timestamp>`；普通读取权限错误 fail closed，不被误判损坏。
启动在 channel connect 前只读冻结 recovery plan，连接后的新事件只走 live enqueue，避免恢复扫描重复回灌；
running 的状态转换延迟到 outbound ready，避免启动中途失败吞掉对账通知。
首次 enqueue 落盘失败会向原消息明确回复“未接收/未执行”；terminal `finish` 失败写结构化日志并发送
对账提示，保留 running receipt 供下次启动转 interrupted，不阻塞 scope 队列解锁。

`run-flow` 在续接前调用 adapter `canResume()`；SDK 只在该会话当前没有正在运行的轮次时接收旧 ID，否则使用新会话并回放
聊天记录。dsh 拒绝续接时，SDK 适配器发出 `resumeRejected: true` 的 `error` 事件，presenter 丢弃该轮输出，提示用户并以新会话重试一次；原始错误
仅写本机日志。零活动阶段的模型能力、provider 或传输错误按普通失败展示，保留原会话绑定。

`src/session/archive.ts` 提供 `SessionArchive`：每次归档写 Markdown 转写 + JSONL 原始数据到
`<profile>/archives/<scope-slug>/<timestamp>.jsonl|.md`，归档目录惰性初始化为独立 Git 仓库，
每次归档 / 清理单独 commit；`list(scope,cwd)` 列出当前 workspace 归档，
`prune({ scope, cwd, maxArchives, maxAgeMs })` 只按该 scope + workspace 的保留策略清理。
`src/bot/retention-store.ts` 提供内存级 per-scope 保留条数覆盖，
`/retention [N|default]` 读写。

`src/bot/role-store.ts` 提供持久化 `RoleStore`（`<profile>/roles.json`，0600）：角色定义
（`RoleDefinition`：`id` / `name` / `persona` / 可选 `model` / `tools` / `agentsMd`）与
per-scope 角色绑定。`/role list|show|set|clear|save|remove` 读写；save / remove 仅管理员。
运行期 `runAgentBatch` 接收 `role` 选项：角色 persona / 工具指引 / 规则作为 prompt 前缀注入，
模型优先级为 每会话 `/model use` > 角色 `model` > profile 偏好 > dsh 默认 > 环境默认。

### 2.3 扫码绑定 · QR onboarding

`src/onboard/registration.ts` 提供：

```ts
export interface OnboardedApp {
  appId: string;
  appSecret: string;
  tenant: 'feishu' | 'lark';
  operatorOpenId: string | undefined;
}

export async function onboardPersonalAgent(deps?: RegistrationDeps): Promise<OnboardedApp>;
```

默认使用 `@larksuite/channel` 的 `registerApp`，终端打印二维码等待扫码；可通过 `deps` 注入
`register` / `renderQr` / `print` 便于测试。

### 2.4 Git worktree · Git worktree manager

`src/workspace/git-worktree.ts` 提供：

```ts
export interface WorktreeEnsureResult {
  cwd: string;
  created: boolean;
  branch?: string;
}

export class GitWorktreeManager {
  ensure(scope: string, base: string): Promise<WorktreeEnsureResult>;
  isGitRepository(cwd: string): Promise<boolean>;
}
```

当前目录是 Git 仓库时，`runAgentBatch` 为每个 scope + canonical base path 在
`~/.dsh-lark/profiles/<profile>/worktrees/<scope-slug>-<path-hash>/` 创建 `dsh-lark/<slug>-*` 分支的 worktree
（slug 经过净化并做 realpath containment 校验）；非 Git 目录保持原路径。若 base 下有
`.dsh-lark/AGENTS.md` 或 `AGENTS.md` 且目标 worktree 没有，则复制为目标根目录 `AGENTS.md`。

`src/workspace/store.ts` 维护命名工作区 `lastUsed` 索引；`/ws` 打开控制台的「切换项目」页。消息进入 pending queue 时固化 workspace cwd；即使等待期间
切换工作台，该消息仍在原项目执行。pending queue 只合并同一固化 workspace 的连续消息，其他
workspace 的消息按原快照重新排队，不会串入同一次 run，也不会因 debounce batch 丢失。

## 3. Agent 适配器 · Agent adapter

契约定义在 `src/adapters/types.ts`，摘要如下：

```ts
export type AgentEvent =
  | { type: 'system'; sessionId: string | undefined; cwd: string | undefined; model: string | undefined }
  | { type: 'text'; delta: string }
  /** The current text segment is complete and can be shown as one message. */
  | { type: 'text_end' }
  | { type: 'final_text'; content: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; isError: boolean }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      costUsd?: number;
    }
  /** A model attempt failed and will be retried: unfinished text and unstarted tools are void. */
  | { type: 'attempt_discarded'; toolIds: string[] }
  /** A steered user message entered the conversation before the next model step. */
  | { type: 'steered'; text: string }
  /** Work that has no visible output of its own (for example a running subagent). */
  | { type: 'activity' }
  | { type: 'notice'; notice: 'model-retry' | 'max-tokens' }
  | { type: 'context_usage'; usedTokens: number; contextWindow: number }
  | { type: 'done'; sessionId: string | undefined; terminationReason: 'normal' | 'interrupted' | 'timeout' }
  | { type: 'error'; message: string; terminationReason: 'failed' | 'interrupted' | 'timeout' };

export interface AgentRunOptions {
  runId: string;
  /** Stable cancellation/runtime ownership domain (normally scope + workspace). */
  runtimeKey?: string;
  prompt: string;
  cwd: string | undefined;
  sessionId: string | undefined;
  /** Provider route for this run; adapters that bind a runtime route at
   *  construction time rebind when it differs from the default. */
  provider?: string;
  model: string | undefined;
  images: readonly string[] | undefined;
  stopGraceMs: number | undefined;
  /** Trusted inbound transport identity used for event-log echo suppression. */
  origin?: {
    source: 'feishu';
    messageId: string;
    scope: string;
    workspaceCwd: string;
  };
  /** Run without a sandbox and without any approval prompt. */
  bypassPermissions?: () => boolean;
  /** Runtime approval channel: invoked when the agent requests a one-shot permission. */
  onApprovalRequest?: (request: ApprovalRequest) => Promise<ApprovalOutcome>;
  /** Runtime question channel (dsh `user-question/ask`); undefined means dismissed. */
  onUserQuestion?: (request: UserQuestionRequest) => Promise<UserQuestionAnswer[] | undefined>;
}

export interface SteerInput {
  /** Exact text delivered to the model. */
  prompt: string;
  /** Short form shown in the process card. */
  display: string;
  images?: readonly string[];
}

export interface SteerReceipt {
  /** `inserted` once the model sees the message, `dropped` when the run ended first. */
  settled: Promise<'inserted' | 'dropped'>;
}

export interface AgentRun {
  readonly runId: string;
  readonly events: AsyncIterable<AgentEvent>;
  /**
   * Insert a user message before the running turn's next model step, i.e.
   * between tool calls. Resolves to undefined when the run can no longer take
   * it; the caller then handles the message as an ordinary new prompt.
   */
  steer?(input: SteerInput): Promise<SteerReceipt | undefined>;
  stop(): Promise<void>;
  waitForExit(timeoutMs: number): Promise<boolean>;
}

export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  /**
   * Whether `run()` natively resumes the session identified by
   * `options.sessionId` (the SDK adapter does). Without it the
   * bridge replays the scope transcript into the prompt.
   */
  resumeCapable?: boolean;
  /** Whether this live adapter instance still owns the named native session. */
  canResume?(options: {
    runtimeKey?: string;
    cwd: string | undefined;
    sessionId: string;
    provider?: string;
    model: string | undefined;
  }): boolean;
  isAvailable(): Promise<boolean>;
  checkAvailability(): Promise<AgentAvailability>;
  run(options: AgentRunOptions): AgentRun;
  /** Change a session that may be running right now. */
  refreshPermissions?(): Promise<void>;
  /** Map a subagent session to the conversation it works for. */
  rootSessionId?(sessionId: string): string;
  /** Observe turns that start without a bridge prompt so their output is not lost. */
  onFollowUp?(listener: (followUp: FollowUpRun) => void): () => void;
  /** Optional teardown hook called on bridge shutdown. */
  dispose?(): Promise<void>;
}
```

审批类型：

```ts
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';
export interface ApprovalRequest {
  id: string;
  /** 上游 tool call 标识；卡片/registry id 会为并发请求单独生成。 */
  callId?: string;
  sessionId: string | undefined;
  toolName: string;
  reason: string | undefined;
  toolInput?: unknown;
  options: readonly { optionId: string; name: string; kind: ApprovalOptionKind }[];
}
```

`src/adapters/index.ts` 提供工厂：

```ts
export async function buildAgentAdapter(
  env: RuntimeEnv,
  preferences: { stopGraceMs: number | undefined; model: string | undefined },
): Promise<AgentAdapter>;
```

- `SdkDshAdapter`（`src/adapters/dsh/sdk-adapter.ts`，会话与轮次在 `src/adapters/dsh/sdk-session.ts`）。按
  `scope + workspace` 保留常驻 dsh 进程，一个进程可承载多个 session；`stop()` 只取消自己的轮次。支持 `steer`、
  `refreshPermissions`、`rootSessionId`、`onFollowUp`，`resumeCapable = true`，会话可跨 bridge 重启续接。
- `DshAdapter`（`src/adapters/dsh/adapter.ts`）只供守护安全模式回退：每条消息一个 headless 子进程，stdout 整体作为回答。

翻译与 runtime 管理模块：

- `src/adapters/dsh/sdk-translate.ts`：SDK 通知 → `AgentEvent`，含每段文字的 `text_end` 与失败重试的 `attempt_discarded`。
- `src/adapters/dsh/sdk-extension.ts`：协议扩展的方法名与类型，`lark/steer`、`lark/interrupt`、`lark/permission`、`lark/model`、`lark/pause-goal` 请求和
  `lark.assistant-stream` 通知。
- `src/adapters/dsh/sdk-server.ts`：继承官方 SDK server 并实现上述扩展，经 `dsh-lark-bot/sdk-server` 导出。
- `src/adapters/dsh/managed-profile.ts`、`src/adapters/dsh/sdk-runtime.ts`：受管 profile。
- `src/adapters/dsh/event-channel.ts`：有序事件队列。

usage 可用性：SDK 提供每次模型调用的 input/output/cache 计数。

## 4. 卡片与展示 · Cards & rendering

- `src/card/i18n.ts`：`localizedCard({ zhCn, enUs, config? })` 生成 schema 2.0 默认中文 body/header，
  设置 `config.locales/use_custom_translation`，并把 `zh_cn`、`en_us` 写入各文本组件的 `i18n_content`；`config.summary.i18n_content` 同步双语
  消息预览。模块递归提取 button callback value 并要求两种语言严格相同，否则 fail closed。
  `bilingualMarkdown(zhCn,enUs)` 用于服务端无法获得每位读者 locale 的 Markdown；
  `DSH_LARK_REPLY_LANG=zh|en|bilingual` 选择进程级纯文本语言，默认按租户（飞书中文、Lark 英文），`/language` 设置优先。
  variant 只翻译 bot 固定文案，agent 回答、用户问题与 option 原文不改写。

- `src/card/kit.ts`：`button` / `select` / `form` / `field` / `fold` / `note` / `header` 等组件，是唯一创建按钮的地方；按钮
  占满一行。`src/card/tool-text.ts` 把工具名和参数转成一句话。
- `src/bridge/run-presenter.ts`：`RunPresenter` 消费 `AgentEvent`。`handle(event)` 产生气泡与过程卡，`covered()` 表示卡片
  下方出现了新消息、下一步另开新卡，`say(markdown)` 发送属于该轮的 bridge 提示，`finish(outcome, detail?)` 收尾，
  `discard()` 丢弃未展示内容，`messages` 是已说出的全部文字。
- `src/card/process-card.ts`：`renderProcessCard(state, options)` 渲染两段文字之间的工具步骤；`hasRoomForStep(state, density)`
  在 40 步或约 22 KB 时返回 `false`，由 presenter 续新卡。`compact` 只显示工具名；`standard` 加关键参数与报错步骤的输出；
  `detailed` 每步附输出摘要。参数与输出先经 `redactSecrets` 再截断；思考原文不展示。
- `src/card/console-card.ts`：`renderConsoleCard(input)`，页面为
  `home|permission|permission-global|settings|advanced|workspace|session|role|maintenance`；控件的 value 携带要执行的命令行，由
  `src/commands/console.ts` 的 `handleConsoleAction` 执行。
- `src/card/settled-card.ts`：`settleCard(channel, messageId, text)` 把处理完的卡片原地更新为结果。
- `src/card/status-card.ts`：纯 `renderStatusCard(input)`；标题为空闲 / 进行中 / 等你处理，正文为项目目录与 Git 分支、
  provider 与模型、上下文已用百分比，排队数、非默认权限和角色有才显示，未知值省略。refresh value 固化 scope/isolation；
  `src/bridge/channel.ts` 复用 member owner 授权后调用 `LarkChannel.updateCard(messageId, card)` 原位更新。
- `src/card/approval-card.ts`：`renderApprovalCard(input)`（allow-once / reject-once 按钮）。
- `src/card/question-card.ts`：`renderQuestionCard(input)`（单选 / 多选 / 自由文本）与
  `extractQuestionAnswer(kind, value, options)`。
- `src/card/plan-approval-card.ts`：`renderPlanApprovalCard(input)`（开始做 / 开始做，这轮不再问 / 填写意见后按意见改计划）。
- `src/card/density.ts`：`CardDensity` 与 `parseCardDensity`。
- `src/bot/density-store.ts`：per-scope 卡片密度覆盖；`/density` 命令读写。
- `src/bot/approvals.ts`：`ApprovalRegistry`，pending 审批按 immutable scope + owner session +
  request id 注册；单卡失败、run 结束与 callback abort 只取消对应 id/session。
- `src/card/task-context.ts`：`TaskContext`（项目目录、agent 说正在做的事、用户原话、agent 最近一句话），各卡片与通知按需取用。
- `src/bot/running-tasks.ts`：`RunningTasks.of(sessionId)` 从进行中的 run 取 `TaskContext`；`describe()` 记下 agent 在提问或计划里
  报的任务，同一 run 之后的审批卡沿用。
- `src/bot/questions.ts`：`QuestionRegistry`，`/ask` / `lark_ask_user` 问答卡注册、card messageId 反向索引与答案结算；runtime 问题携带 sessionId，完成/失败只清理所属 session 或单个 id。
- `src/bot/plan-approvals.ts`：`PlanApprovalRegistry`，计划门禁按 immutable scope + session 注册、决策与精确取消；
  `answerLatest(scope, text)` 用聊天文字结算最近的计划，批准词算批准，其余算修改意见。

计划、审批与问答卡均为内联 schema 2.0 卡片，不依赖 `card_id` 更新。`localizedCard` 会把业务层
button `value` 统一编码成 V2 `behaviors:[{type:'callback',value}]`；表单按钮同时保留
`form_action_type:'submit'`。首次 PersonalAgent 扫码注册
通过 `RegisterAppOptions.addons.callbacks.items=['card.action.trigger']` 请求卡片回调能力；已有应用仍需在
开放平台启用回调并重新发布。`cardAction` 收到事件后记录 chat/message/operator/cmd（不记录 feedback
等表单正文）；成功结算对应 registry 后立即返回原生 toast，并由 `settleCard` 把原卡异步更新为结果，更新失败只写
`card/settle-failed` 日志，不改变已结算的决定。找不到 registry 项时返回双语 stale error toast 并写
`card-action/stale`。

问答卡 `sendCard` 返回 messageId 后调用 `QuestionRegistry.bindMessage(scope,id,messageId)`；普通消息的
`replyToMessageId` 命中 pending 卡时，bridge 在命令/任务队列之前把非空 text/post 正文作为字符串答案。
未引用卡片的普通文字消息用来回答该 scope 最近的提问（`latestPending`），没有提问时用来回答最近的计划；以 `/` 开头的
消息仍是命令。文字答案不强制映射回选项，因而可表达补充说明。
群聊 channel 底层允许事件进入 bridge 后再执行 mention gate：普通消息仍要求 @（`groupNoAt` 除外），
只有 pending-card reply 免 @；topic scope 必须匹配 thread，member scope 必须匹配 sender open_id，拒绝路径不结算也不入队。

`src/notify/plan-tool.ts` 注册 `lark_request_plan_approval` raw-schema dsh 工具，并通过
`tools/pre-execute` 强制拒绝当前 turn 尚未批准的写入、删除、移动、非只读 shell 命令与 `run_code`。
高风险分类、只读命令集合、persona 策略段落和结构化拒绝协议统一位于
`src/policy/tool-policy.ts`。插件拒绝格式为 `[policy-denial layer=...] denied by ...`，下一行固定
`to change: ...`；layer 目前为 `plan-gate`、`permission-policy` 或 `tool-approval`，persona 另把
Harness `[sandbox: ...]` 标记为不可由插件改写的 `file-sandbox`。`POST /approval` 会把可用的
`PolicyDenial` 元数据原样返回 nested runtime，使 agent 能区分 scope deny 与用户单次拒绝。
每个 `tools/pre-execute` 先以 `policyCheckOnly` 查询当前 scope；无法验证时失败关闭，`deny` 在本地
plan gate 之前终止，`bypass` 直接放行。`bash` / `shell` 只有在命令不含换行、串联、管道、重定向、命令替换，且为
无路径自省命令（`date/id/pwd/uname/whoami`）或受限仓库内只读 Git 子命令时才绕过计划和 ask 卡；
文件读取/路径枚举命令与外部路径均按高风险处理。真实 SDK 参数可额外携带字符串
`description` / `workdir` 与 `run_in_background:false`；这些字段只作无副作用元数据校验，
其他字段、未知语法一律保持高风险。通过 token 鉴权的 `POST /plan` 回调以 session id 反查 scope；`buildPlanHandler`
先发送完整 Markdown 计划，再注册并发送决策卡，返回 `{decision:'approved'|'revise', feedback?, wholeTurn?}` 后原
tool call 结束，agent 自动续跑。一次批准只消费于随后一次高风险调用；`wholeTurn` 覆盖本轮剩余调用。
`DSH_LARK_PLAN_GATE=off` 只关闭计划门禁，不关闭 scope policy 预检或逐工具审批。
SDK runtime 与宿主 bundle 均装配 `./plan` export；等待期间与问答卡一样暂停 idle watchdog。
`NotifyServer` 在鉴权和参数校验通过后立即开始 chunked JSON 响应，并每 30 秒写入 JSON 允许的空白；
最终才写入结果对象。该保活覆盖 `/ask`、`/plan` 和需要用户决策的 `/approval`，避免 Node/Undici 默认 300 秒
headers/body inactivity timeout 把仍有效的人机决策误判为 `fetch failed`。

`src/bridge/run-flow.ts` 消费 `run.events` 并交给 `RunPresenter`；checkpoint 写入失败或卡片更新失败都不会中断事件
消费。正常结束时，最后一段文字经 `ReplyDispatcher` 发送并继承原消息的 reply/thread 路由；没有文字的完成会发一条简短
说明，中断、超时和错误各有对应提示，错误文本先脱敏再截断。

## 5. 安全模块 · Security

`src/config/security.ts` 提供：

- `redactSecrets(text)`：Bearer / `sk-` / `api_key=` 正则脱敏。
- `isPathWithin(root, candidate)`：从最深已存在祖先开始做 realpath containment；因此可接受同一目录
  的平台路径别名和未创建后代，同时拒绝已存在或未存在目标下的符号链接逃逸。
- `truncateUtf8Safe(text, maxBytes)`：UTF-8 安全字节截断。
- `isEventFresh(timestampMs, windowMs, now?)`：过期事件拒绝。

已接入：`src/core/logger.ts`（字段名 + 字符串正则双重脱敏）、`src/media/attachments.ts`
（containment + UTF-8 安全读取；图片下载后由 `image-file.ts` 按 magic bytes 限定为
PNG/JPEG/WebP/GIF 并补扩展名）、`src/workspace/git-worktree.ts`（containment）、
`src/bridge/channel.ts`（默认拒绝 dmMode + 过期消息）。详细威胁模型见根目录 `SECURITY.md`。

## 6. 结构化日志 · Structured logging

`src/core/logger.ts` 提供：

```ts
export interface Logger {
  info(category: string, event: string, fields?: LogFields): void;
  warn(category: string, event: string, fields?: LogFields): void;
  error(category: string, event: string, fields?: LogFields): void;
  fail(category: string, error: unknown, fields?: LogFields): void;
}
```

日志按 JSON Lines 输出到 stderr，并自动脱敏 secret/token/password/api_key 等字段与
`Bearer …` / `sk-…` / `api_key=…` 文本。

## 7. dsh 插件装载 · Plugin loading

包是标准 dsh profile bundle（`dsh.bundle.patch`）。profile 启动时 dsh 以标准插件方式装载：

- `dsh-lark-bot/plugin`（`src/plugin.ts`）：cordis 插件，启动/停止**进程内**桥接引擎
  （`startBridgeEngine`，见 §3 与 `src/cli/commands/run.ts`），并注册 `ctx.larkBridge`
  服务（`status()` / `stop()`）。首次启动无凭据时引擎执行扫码绑定；`DSH_LARK_DISABLED=1`
  时保持停止。插件卸载时返回的 disposer 会停止引擎。
- `dsh-lark-bot/notify`：`lark_notify` 工具（见 §9），配置缺省时在执行时读取
  `DSH_LARK_NOTIFY_URL` / `DSH_LARK_NOTIFY_TOKEN` 环境变量。
- `dsh-lark-bot/file`：`lark_send_file` 工具（见 §9），配置缺省时读取
  `DSH_LARK_FILE_URL` / `DSH_LARK_NOTIFY_TOKEN`；目标由 native session 固定到原会话。
- `dsh-lark-bot/ask`：`lark_ask_user` 工具（见 §9），agent 需要用户拍板 / 补充信息时
  通过问答卡向飞书会话提问并等待答案，配置缺省时读取 `DSH_LARK_ASK_URL` /
  `DSH_LARK_NOTIFY_TOKEN` 环境变量。
- `dsh-lark-bot/plan`：`lark_request_plan_approval` 工具（见 §9），完整计划消息 + 决策卡，
  配置缺省时读取 `DSH_LARK_PLAN_URL` / `DSH_LARK_NOTIFY_TOKEN`。
- `dsh-lark-bot/approval`：高风险 `tools/pre-execute` 强制门禁 + dsh `approval/request` answerer，配置缺省时读取
  `DSH_LARK_APPROVAL_URL` / `DSH_LARK_NOTIFY_TOKEN`；SDK runtime 与 host bundle 均装配。

桥接引擎始终由 dsh 宿主进程内的插件运行，不存在第二套 bridge runtime。可选 `service` 命令只把
标准 dsh profile 交给 OS 用户服务托管；默认安装的「安全网守护」（见 §10）则独立于 dsh / Cordis
常驻，仅在 dsh 下线后接管飞书通道。桥接引擎
启动后开始向 `profiles/<bridge-profile>/guardian/heartbeat.json` 写心跳，引擎停止时停止心跳。

## 8. CLI · Command line

当前命令（唯一用户路径 = `setup`）：

- `dsh-lark-bot setup --profile <name>`：唯一安装-部署命令——定位 dsh、缺少 pnpm 时在 `~/.dsh-lark/tools` 准备一份、预批准 pnpm 构建策略、
  执行标准 `dsh plugin --profile <name> add dsh-lark-bot`，并打印下一步
  （`dsh --profile <name>`）。默认 profile 名 `dsh-lark`。
- `dsh-lark-bot upgrade [--profile <name>] [--check] [--yes] [--no-guardian] [--restart]
  [--rollback] [--force] [--package <spec>]`：一行命令彻底升级（issue #10）——检测已装 /
  运行中 CLI / npm 最新版本 → `dsh plugin add <name>@<latest>` 升级包本体
  → 幂等重装并
  重启 guardian 服务 → `doctor` 验证。运行中实例默认只提示重启命令（不中断会话）；
  `--restart` 额外重启 guardian 服务与受管 dsh profile 进程；`--check` 只报告；
  `--rollback` 回滚到上次升级前版本（记录在 `~/.dsh-lark/upgrade-state.json`）；
  `--force` 离线时按当前版本重装；非交互环境不带 `--yes` 会安全中止。
  对既有 profile，安装前会从 `node_modules/.modules.yaml` 恢复精确
  `packageManager`，防止 Corepack 在 source-managed dsh 环境中切换 pnpm store 主版本；新 profile
  不会因此提前生成 `package.json`。
- `dsh-lark-bot doctor`：运行本地诊断（含 dsh SDK runtime 的真实可用性探测）。
- `dsh-lark-bot --version` / `-v`：版本号。
- `dsh-lark-bot run`（隐藏）：直接运行桥接引擎（诊断用；插件模式下引擎在 dsh 进程内运行）。
- `dsh-lark-bot setup`：安装 bundle 的同时**默认安装安全网守护**（`--no-guardian` 可跳过；见 §10）。
- `dsh-lark-bot guardian run|install|uninstall|status`：安全网守护常驻 / 系统服务安装 /
  卸载 / 状态查询（见 §10）。
- `dsh-lark-bot service install|start|status|restart|stop|uninstall [--profile <name>]`：管理正常
  dsh profile 的用户级后台服务。Linux 为 systemd user unit（不可用时 XDG supervisor），macOS
  为 LaunchAgent，Windows 为登录计划任务；异常退出自动重启，stop 不删除开机入口，uninstall
  删除入口与私有 env 快照，但保留 profile 数据和日志。
- `service/<profile>.intent.json`（0600）保存 `running|stopped` 运维意图；guardian 尊重 stopped，
  uninstall 后也不会 detached 回拉。mutation 使用 profile 级原子目录锁；install/start 在 OS
  service 未运行但发现同 profile 前台进程时 fail closed，要求先停止前台实例。
- `dsh-lark-bot service logs [--profile <name>] [-n <count>] [-f]`：读取 / 跟随
  `profiles/<profile>/logs/service.log`。服务元数据与环境分别为 `service/<profile>.json`、`.env`
  （POSIX 0600；Windows 以 owner-only ACL 收紧）；环境仅快照可持久配置的 `DSH_LARK_*`、
  PATH/HOME/DSH_HOME、DeepSeek key 与 provider 实际引用键，排除进程内 callback、测试和更新 worker 变量。
- `dsh-lark-bot bot add <name> [--app-id/--app-secret] [--tenant] [--workspace] [--model]`：
  安装独立 `dsh-lark-<name>` bundle profile、创建/保存同名 bridge profile、写 fleet row，并只启动
  该实例的 OS 用户服务；任一步启动失败会卸载部分 service、删除 fleet row 与配置凭据。
- `dsh-lark-bot bot list|status <name>|remove <name>`：查看 fleet/service/model 或移除单个实例；
  remove 先卸载 service/env snapshot，再删除该 profile 的配置凭据/fleet row，保留
  `profiles/<name>/` 会话、worktree、archive 与日志；`default` 主机器人不可由 fleet remove，
  必须使用标准 service/plugin 生命周期，避免附加实例管理误伤既有机器人。

飞书会话内的命令以 `src/commands/catalog.ts` 为唯一来源，`/help` 由它生成，`/` 面板每次启动按它同步，完整说明见
[`MANUAL.md`](MANUAL.md) §4。安全网守护接管期间另支持 `/safemode`、`/safemode status|plugins|stop|exit|help`。

### 8.1 dsh bundle 导出 · Bundle exports

包同时是 dsh profile bundle（`dsh.bundle.patch` → `./cordis.patch.yml`），额外导出：

- `./plugin`（`src/plugin.ts`）：cordis 插件 `dsh-lark-bot`，提供 `ctx.larkBridge` 服务
  （`status()` / `stop()` / `start()`）；默认在 profile 启动时**进程内**启动桥接引擎，
  配置 `{ profile?, home?, appId?, appSecret?, tenant?, workspace?, model?, scopeConcurrency?,
  notificationDefault?, permissionDefault?, disabled? }`；`DSH_LARK_DISABLED=1` 时保持停止。
- `./client`（`src/client/`）：dsh Web 配置卡（见 §2.2）。
- `./sdk-server`（`src/adapters/dsh/sdk-server.ts`）：受管 SDK profile 使用的 SDK server（见 §3）。
- `./skill`（`src/skill/index.ts`）与 `./secret`（`src/notify/secret-tool.ts`）：见 §11。
- `./configure`（`src/notify/configure-tool.ts`）：`lark-configure` 设置工具插件（见 §9），只由受管 SDK profile 装配。
- `./notify`（`src/notify/tool.ts`）：`lark-notify` 工具插件（见 §9）。
- `./file`（`src/notify/file-tool.ts`）：`lark-file` 结果文件工具插件（见 §9）。
- `./ask`（`src/notify/ask-tool.ts`）：`lark-ask` 问答卡工具插件（见 §9）。
- `./plan`（`src/notify/plan-tool.ts`）：`lark-plan-approval` 计划门禁工具插件（见 §9）。
- `./approval`（`src/notify/approval-answerer.ts`）：`lark-approval-answerer` 一次性审批应答器（见 §9）。

`dsh plugin --profile <name> add dsh-lark-bot`（或一行 `dsh-lark-bot setup`）后，profile 的
`dsh.profile.bundles` 会追加 `dsh-lark-bot`，启动时应用 `cordis.patch.yml` 层（
`dsh-lark-bot/plugin` + `lark-notify` + `lark-file` + `lark-secret` + `lark-ask` + `lark-plan-approval` + `lark-approval-answerer`）。

## 9. 桥接层 · Bridge

- `src/bridge/channel.ts`：`startChannel(deps)` 建立飞书长连接，路由 `message` / `cardAction`
  与机器人菜单、进群事件，处理卡片按钮；bot sender 只有在 fleet identity
  唯一、enabled、真实 @ 当前 bot 时进入任务管线，且跳过 slash-command dispatch。
- `src/bridge/run-flow.ts`：`runAgentBatch(input)` 单次 agent 运行（worktree 确保、事件消费、
  超时看门狗、审批/问答接线）；`approvalHandlerFor` / `questionHandlerFor` 提供卡片回调。
- `src/bridge/lark-channel.ts`：`adaptLarkChannel` 把 `LarkChannel` 适配为 `StreamingChannel`。
  `openCard(chatId, card, options)` 返回 `LiveCard`：`update(card)` 合并 300 ms 内的变化并单路串行更新，
  `settle(card)` 等到该版本可见；单次更新最多尝试 3 次。卡片被撤回（飞书错误码 `230011`）后停止更新。更新失败不向
  调用方抛出；首次发送失败向上抛出，由 `RunPresenter` 降级。
- `src/bridge/card-callbacks.ts`：`answerCardActions(channel)` 处理卡片点击的应答。飞书会把应答之前或同时更新的卡片复原，因此处理点击期间对
  该卡片的更新随应答返回（`card.type=raw`），之后的更新等应答发出 500 ms 再执行；处理超过 2.5 秒先应答。
- `src/bridge/chat-bubbles.ts`：`ChatBubbles` 包装出站发送，让正在展示的 run 知道卡片下方出现了新消息。
- `src/bridge/message-reactions.ts`：在用户消息上维护 `OneSecond` / `Typing` / `Get` 表情回执，缺少权限时跳过。
- `src/onboard/quick-commands.ts`：启动时通过 `/open-apis/application/v7/app_slash_commands` 让 `/` 面板与 `COMMAND_CATALOG` 一致（每个命令注册主名称，不含别名）：补上缺少的，更新说明有变化的，删除已下线的。bot 注册的 `command_id` 记在 `<profile>/quick-commands.json`（0600），只有记录过的才会删除，应用所有者另加的指令保留；单条被拒时记录 `quick-commands/refused` 并继续。

`src/bridge/send-options.ts` 定义出站 `SendOptions { replyTo?, mentions?, threadId? }` 与
`MentionTarget { userId, name? }`：`sendMarkdown` / `sendCard` / `openCard` 均接受该选项，
`adaptLarkChannel` 把 `mentions` 映射为 `@larksuite/channel` 的 `SendOptions.mentions`
（自动拼接 `<at>` 提及标记），`threadId` 映射为 `replyInThread`。
`CommandChannel.sendFile(chatId,fileName,Buffer,options)` 只接受调用方已经构造的内存内容；Lark adapter
以 `{ file: { source: Buffer, fileName } }` 上传，因此 `/doctor` 不需要开放 channel 的
`allowedFileDirs`，也不会让消息参数变成本地文件读取路径。
`src/media/outbound-files.ts` 的 `prepareOutboundFile` 负责 agent 结果文件的 realpath、普通文件、
basename 与默认 20 MiB 上限校验。`src/notify/file-handler.ts` 以 native session 反查 immutable
scope/workspace 与 chat/thread，允许根由 bridge 计算为当前 workspace、该 scope 的实际执行
worktree、该 scope 归档目录和实例日志；runtime 提交的 cwd 只用于解析相对路径，不能扩大允许根。

`src/diagnostics/bundle.ts` 的 `createDiagnosticBundle(input)` 生成下载文件：环境/版本、非敏感配置
计数、当前 scope+workspace 的 model/session/run/pending/job 摘要、managed service 状态，以及
当前 bridge 进程内可识别的结构化事件（最多 64 KiB；不读取共享 dsh 宿主 stdout）；
日志投影仅保留符合固定命名格式的 category/event 与固定数值字段，并规范化时间；其他字段名和值
全部丢弃。生成等待为 15 秒；上传等待为 30 秒。channel SDK 不提供上传取消，因此上传等待超时
返回“结果未知、文件可能迟到”，不会错误建议立即重试。
它不接收消息正文或 transcript；输出前应用
`redactSecrets`、当前进程敏感环境值精确替换、home path 缩写和代码围栏中和。`/doctor` 在读取日志
之前先执行管理员鉴权，上传/生成失败时只返回通用错误，不回显底层异常。

`src/bridge/scope-directory.ts` 提供持久化 `ScopeDirectory`（`<profile>/scopes.json`）：每个
入站消息注册 scope → `{chatId, threadId, chatMode, messageId, userId}`，其中最近的入站 messageId 是
topic 出站卡片调用 reply API 的 anchor，`userId` 让机器人菜单事件找到对应私聊；`resolve(scope)` / `resolveChat(chatId)` 用于跨会话出站；
`/notify <scope|chatId> <text>` 与 `/notify list` 读写该目录。
`/notifications on [current|scope|chatId] [events=…] [mentions=…] [sinks=…] [remind=N]` 为当前 scope
显式开启提醒；当前目标允许普通用户设置，跨会话目标仅管理员；`show` / `off` 查看或显式关闭，
`default` 删除 scope override 并恢复部署默认。`events=` 支持 `completed,failed,approval,urgent`，
`sinks=` 指定把事件一并转发的出站渠道 id。

`src/notify/sinks/` 提供出站只通知渠道（issue #113）：`NotificationChannelStore`
（`<profile>/notification-channels.json`，0600）持久化 `{ id, type: 'telegram'|'wecom', label,
destination, secret, enabled, mentionMap? }`，`OutboundSinkRegistry.broadcast(ids, message)` 对启用且配置的
渠道 best-effort 投递（单渠道失败不阻塞），`TelegramSink` 走官方 Bot API `sendMessage`、
`WeComSink` 走企业微信群机器人 webhook。`/channels list|show|add|remove|enable|disable` 由管理员使用，
凭据只存 0600 文件、从不回显（`maskSecret` / `maskChannel`）。
`NotificationDispatcher.notify()` 在飞书路径后按偏好 `sinks` 追加转发，`notifyUrgent()` 把突发 / 故障
事件广播到全部启用渠道。
`/replies busy steer|queue|interrupt` 配置进行中消息的处理方式；
`/replies set merge=N batch=N interval=N dedupe=N` 由 profile 管理员或当前群的群主/群管理员配置当前 scope 的最终回答合并、每批任务
上限、批次最小发送间隔与同发送者近似去重窗口；`show` 对所有成员开放，`default` 恢复默认。

`src/bridge/reply-dispatcher.ts` 的 `ReplyDispatcher.deliver(scope,chatId,markdown,options)` 是最终回答
交付 seam。默认直接透传；启用策略后按 scope 等待合并窗口，每条取至多 `maxBatchSize`，超出项留在
内存队列并按 `minIntervalMs` 继续发送。单项保留原 reply/thread；多项保留 thread、移除单一 reply
anchor，并在正文标出每个原 messageId。发送失败 reject 对应批次，由 `RunPresenter` 改用纯文本卡片重发；其他批次不丢失。

`src/bridge/group-message-poller.ts` 提供 opt-in `GroupMessagePoller`（issue #50）：通过飞书
`im.message.list` 对 `ScopeDirectory` 中已知的 group/topic 做增量轮询，再使用
`LarkChannel.fetchMessage` 归一化并复用实时消息处理管线。每个 chat 维护内存水位，实时事件与
轮询路径共享 message ID claim；分页按创建时间升序处理。轮询只接受进程启动后的、fresh、
未删除、非 system、非 bot 且位于显式 `allowedUsers`（以及可选 `allowedChats`）中的消息；单群
失败不阻塞其他群，处理失败不会推进该消息水位。`doctor` 在功能开启且已有登记群时真实探测
历史 API 权限。

`src/bot/fleet-store.ts` 持久化 `fleet.json`：实例名 → bridge profile / dsh profile / 独立 DSH_HOME /
enabled / 官方 bot open_id/name。启动连接后通过 `LarkChannel.getBotIdentity()` 登记；`bot add`
等待该 identity ready 后才成功，重复 open_id 会记录启动错误、断开并回滚第二实例。
读 peer 时每次 reload；写入用原子 owner 目录与唯一 token 子文件串行化，心跳续租，dead-owner / 遗弃
lease 可回收。释放与回收只删除精确 token 后对空目录执行 `rmdir`，不会误删替代 owner；JSON 仍以
0600 atomic rename 提交。
`src/bot/handoff-guard.ts` 持久化 `handoffs.json`，对 chat 的可信 bot messageId 去重并精确统计全
fleet 连续交接；真人消息在 mention gate 前清零。到上限后只发送一次终态提示并 fail closed。
`run-flow` 将 peer name/displayName/open_id 作为独立协作 preamble 注入（因此这些标识会随每轮
任务上下文发送给模型 provider），要求 agent 仅按明确请求
使用 `lark_notify` + 精确 `mention_user_ids` 交接。member isolation 下的 bot handoff 降为该实例的
topic/group scope，避免无人能操作 bot-owned 审批/问答卡。

`src/notify/server.ts` 提供 `NotifyServer`：127.0.0.1 回环 HTTP 服务，`POST /notify` 以
`token` 鉴权，解析 scope/chat 后调用注入的 `send(destination, {text, mentions})`；token 由
`generateNotifyToken()` 每启动生成，不落盘、不进日志。`src/notify/tool.ts` 是 cordis 插件
（`dsh-lark-bot/notify`，`inject: ['tools']`）：注册 dsh 工具 `lark_notify`
（`text` / `scope` / `chat_id` / `mention_user_ids`），把请求 POST 回 bridge 的
`DSH_LARK_NOTIFY_URL`（token 取 `DSH_LARK_NOTIFY_TOKEN`）。

同一服务器还提供 `POST /file`（`server.fileUrl` / `DSH_LARK_FILE_URL`）：请求携带
`sessionId`、`path`、可选 `runtimeCwd` / `fileName`；`buildFileHandler` 完成 session 归属、路径与
大小校验后，通过 `sendFile` 上传到原 chat/thread。`src/notify/file-tool.ts` 注册 raw-schema
`lark_send_file`，从 `exec.agent.session.id` 获取当前 session，不能由模型指定目标会话。

同一服务器还提供 `POST /ask`（`server.askUrl`，桥接进程写 `DSH_LARK_ASK_URL`）：
`src/notify/ask-handler.ts` 的 `buildAskHandler` 按 `sessionId` 反查 scope（
`SessionStore.scopeForSession`）并解析到 chat/thread，用现有
`QuestionRegistry` + `renderQuestionCard` 发送问答卡，绑定发送后的 messageId，等待卡片提交或
用户直接回复该卡输入文字后把答案返回；topic 卡使用 scope directory 保存的最近入站 messageId
作为 `replyTo` anchor，确保卡片实际创建在原 thread 内
给 runtime。`src/notify/ask-tool.ts` 是 cordis 插件（`dsh-lark-bot/ask`，
`inject: ['tools']`）：注册 dsh 工具 `lark_ask_user`（必填 `task` / `background` / `question`，可选 `kind` /
`options`，`timeoutMs` 10 分钟），执行时以 `exec.agent.session.id`
定位会话并 POST 到 `DSH_LARK_ASK_URL` 阻塞等待答案；答案作为普通工具结果
回到 agent 循环。问答卡按 native session 归属；等待期间仅暂停所属 run 的超时看门狗，run 结束
调用 `settleSession`，单卡发送失败或 callback 断开调用 `cancel(scope,id)`，不会取消同 scope 的并发问题；用户答完卡后重新计时。

`/ask`、`/plan`、需要用户决策的 `/approval` 共用人机等待传输：鉴权和必填字段通过后立即以 HTTP 200 flush JSON
响应头，之后每 30 秒写入一个 JSON 合法空白换行，最终追加单个 JSON 结果对象。这样既不会触发
Node/Undici 默认 300 秒响应头或响应体空闲超时，现有 `response.json()` 客户端也无需特殊解析；
客户端真正断开时仍通过 AbortSignal 精确清理对应 pending 项。鉴权和参数错误发生在 flush 前，继续
保留原有 4xx 状态；flush 后的业务失败由响应体 `ok: false` 表示。

同一服务器还提供 `POST /plan`（`server.planUrl` / `DSH_LARK_PLAN_URL`）。
`buildPlanHandler` 以 session id 定位当前 scope，先发完整 Markdown 计划，再以
`PlanApprovalRegistry` + `renderPlanApprovalCard` 等待批准 / 继续规划和可选 feedback。
计划出站前依次脱敏 secret 与 email/SSH `user@host` 形状，避免飞书消息审计误判；非取消类交付失败
会 reject 工具调用，只有所属 run 明确取消才返回正常的 unresolved 结果。
`src/notify/plan-tool.ts` 注册 `lark_request_plan_approval`（必填 `task` / `summary` / `plan`，决策卡显示前两项；无固定 tool timeout，生命周期服从当前
run 的 AbortSignal）；决策作为工具结果返回同一 agent turn。pending plan 与 question 都会暂停 run
idle watchdog；plan 按 session 计数/结算，callback 断开或 run 结束只取消对应 session，卡片原地变为已取消。

同一服务器的 `POST /approval`（`server.approvalUrl` / `DSH_LARK_APPROVAL_URL`）接受
`sessionId`、`toolName`、可选 `callId` / `reason` / `toolInput` / `policyCheckOnly`。policy-only 请求同步返回
`{ok:true, policy:'ask'|'allow'|'deny'|'bypass', denial?}`，不要求 approval outcome、不 flush 人类等待响应头；
缺失或非法 policy 失败关闭。实际审批请求由 `buildApprovalHandler` 反查 scope 与 topic anchor，
注册固定 allow-once/reject-once 选项并等待按钮。answerer 返回官方 outcome；`rejected` 不抛异常，
agent 可把它作为工具结果继续。可取得的 `tool_use` input 按 session+callId 关联进卡片；官方 request
未重复参数时仍显示 call id。HTTP 断连返回 cancelled，不遗留 pending；允许不写入规则或 grant store。

同一服务器的 `POST /configure`（`server.configureUrl` / `DSH_LARK_CONFIGURE_URL`）接受 `sessionId`、可选 `commands`（斜杠命令行
数组）与 `description`，返回 `{ok, result?, error?}`。不带 `commands` 时返回当前设置、可选项与命令用法。
`buildConfigureHandler` 用 `agentCommand()` 查每条命令的规则，任何一条不可用则整批不执行；需要批准时以
`ApprovalRegistry.register(..., onDecided)` 登记并发 `renderConfigureCard`，`guarded` 请求在
`settleAll(..., {keepGuarded: true})` 时保留。`src/notify/configure-tool.ts` 注册 `lark_settings` 与
`lark_configure`（`commands` / `description`）。热换模型走 `AgentAdapter.selectModel(sessionId, route)`，成功时 run 事件流
出现 `{type: 'model', provider, model}`。

SDK runtime profile（`src/adapters/dsh/managed-profile.ts`）把当前 bridge 包链接进 profile，并在 `cordis.patch.yml` 插入
`lark-notify`、`lark-file`、`lark-secret`、`lark-configure`、`lark-ask`、`lark-plan-approval` 与 approval answerer 等工具行。

## 10. 安全网守护 · Safety-net guardian（issue #6）

守护是一个**独立于 dsh / Cordis 的最小 Node 进程**（系统级常驻：Linux systemd user unit /
macOS LaunchAgent / Windows 启动项），由 `dsh-lark-bot guardian run` 启动。它不导入任何 dsh
代码，只依赖 `@larksuite/channel` 与 Node 内置模块。

### 10.1 心跳 · Heartbeat

`src/guardian/heartbeat.ts`：

```ts
export interface HeartbeatPayload { pid: number; startedAt: string; ts: number }
export function startHeartbeat(file: string, pid: number, intervalMs?: number): { stop(): void };
export function readHeartbeat(file: string): Promise<HeartbeatPayload | undefined>;
export function isHeartbeatFresh(payload: HeartbeatPayload | undefined, maxAgeMs: number, now?: number): boolean;
export function heartbeatAgeMs(payload: HeartbeatPayload, now?: number): number;
```

桥接引擎（`startBridgeEngine`，§3）启动后以 `DSH_LARK_HEARTBEAT_MS`（默认 5000）周期写入
`~/.dsh-lark/profiles/<bridge-profile>/guardian/heartbeat.json`（0600 原子写），引擎停止时
停止心跳。

飞书内 `/restart` 由 `src/service/channel-restart.ts` 处理：确认后把回报用的 chat/thread 写入
`profiles/<bridge-profile>/restart.json`（0600），再由独立进程执行 `service restart`；新进程在通道、callback server 和
heartbeat 就绪后读取并删除该文件，向原会话回报一次。重启失败时由仍在运行的旧进程回报原因，输出在同目录 `restart.log`。

`AgentAdapter.nativeCommand(options, line, fresh)` 用官方协议的 `session/query` 执行 dsh 自带的斜杠命令，不产生模型轮；
`/compact` 与 `/goal` 使用它。命令引发的后续轮次经 `onFollowUp` 展示。

飞书内 `/upgrade` 使用 `profiles/<bridge-profile>/guardian/update.json`（0600）保存精确目标版本、
请求者与 chat/thread 回复路由、执行状态和终态是否已交付。卡片 offer 只在内存保存十分钟并绑定
scope + profile admin open_id；确认后由独立 worker 运行目标 npm 包的完整 `upgrade --restart` 链。
worker 固定在 `guardian/update-worker/cwd`（0700）执行，并使用
`guardian/update-worker/npm-cache/<目标版本>`（0700）；子进程显式使用 0077 umask，
因此不继承 bridge cwd、用户全局 npm cache 或异常宿主 umask。下载方式由 `src/upgrade/npm.ts` 的 `npmRoutes()` 给出，
最多三次、合计 30 分钟：先用用户自己的 npm 配置（`~/.npmrc` 的 registry 与代理）；断流、registry 报 5xx 或没有目标版本时改用
官方 registry；最后不带安装时记录的代理再试一次。各次共用同一份下载缓存，失败后保留，下次 `/upgrade` 接着下载；
其他版本的缓存在开始时清理。失败只持久化
`filesystem-access | registry-unavailable | version-unavailable | bootstrap-unavailable | interrupted | upgrade-failed` 类别和有界安全摘要，
原始 stdout/stderr 不进入状态文件或飞书消息。
包本体安装完成后，升级器用 `readInstalledPackage()` 从目标 dsh profile 重新读取并校验包名、版本和
稳定根路径。目标包缺失或版本不符时升级立即失败，不进入 guardian/profile 重启。
Guardian 重装 systemd unit 时会从 PATH 过滤 `_npx`、update-worker npm cache 与
`node_modules/.bin`，仅保留 Node 所在目录和稳定用户/系统路径，避免常驻进程依赖已清理缓存。
重载后的 bridge 在飞书通道、callback server 与 heartbeat 全部就绪后，才以自身实际版本协调被
service cgroup 重启中断的 worker，并向原路由只回执一次；启动中途失败会保持 running/failed，
不会仅凭版本相等误报成功。
worker 启动后把自己的 pid 写入状态文件。更新进行中时，`/upgrade` 与旧更新卡都显示目标版本和已进行的时间，不再给出新的确认卡；
worker 没有留下结果就退出时，bridge 随即以 `interrupted` 回报，并允许重新更新。
`/new` / `/reset` 每次执行一次 best-effort npm 查询，仅在严格新版本存在时发送一条短文本提醒；
registry 失败和已是最新均保持静默，不影响新会话。

### 10.2 状态 · Guardian state

`src/guardian/state.ts`：`GuardianState`
（`dshProfile` / `bridgeProfile` / `safeProfile` / `profileSeenUp` / `mode` / `relaunchedPid`）
持久化于 `~/.dsh-lark/guardian.json`（0600）。`mode` ∈ `standby`（静默）| `takeover`
（已接管飞书通道）| `safe`（安全模式对话中）。

### 10.3 仅核心安全 profile · Core-only safe profile

`src/guardian/safe-profile.ts`：

- `ensureSafeProfile({ home, dshProfile, env })`：在 `~/.dsh/profiles/<dsh-profile>-safe`
  写入 `package.json`（`dsh.profile.bundles = ['@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-headless']`）、空 `cordis.patch.yml`、空 `cordis.yml` 与
  `pnpm-workspace.yaml`；已存在文件不覆盖。
- `probeSafeProfile({ bin, dshProfile, home, env, run? })`：以 `dsh --profile <safe>
  --dump-config`（boot-free）验证核心 bundle 可解析，失败返回 stderr 尾部供飞书展示。

两个 bundle 均来自 dsh 安装自身的依赖闭包（dsh 启动时 heal `$DSH_HOME/profiles/node_modules`），
不受故障 profile 的 node_modules / 第三方插件影响。安全模式进入时守护优先
通过 `ensureSdkProfile`（`src/adapters/dsh/sdk-runtime.ts`，`bridgeTools: false`，profile
`dsh-lark-safe-sdk`）准备 SDK runtime；准备失败或 `DSH_LARK_GUARDIAN_SAFE_ADAPTER`
为 `headless` 时回退到上面的核心 headless profile。

### 10.4 进程观察 · Process watch

`src/guardian/process.ts`：

```ts
export interface ProfileProcess { pid: number; cmdline: string }
export function matchProfileProcess(cmdline: string, dshProfile: string): boolean;
export async function findProfileProcess(dshProfile: string): Promise<ProfileProcess | undefined>;
export interface GuardianProcessDiscoveryOptions {
  platform?: NodeJS.Platform;
  currentPid?: number;
  uid?: number;
  run?: typeof captureOutput;
  isAlive?: (pid: number) => boolean;
}
export function matchGuardianProcess(cmdline: string): boolean;
export async function findGuardianProcess(
  options?: GuardianProcessDiscoveryOptions,
): Promise<ProfileProcess | undefined>;
export function isProcessAlive(pid: number): boolean;
export async function captureOutput(command, args, timeoutMs?, options?: {
  cwd?: string; env?: NodeJS.ProcessEnv; umask?: number;
}): Promise<{ code; stdout; stderr }>;
export function spawnDetached(command, args, env?): { pid?: number };
```

`matchProfileProcess` 匹配 `--profile <name>` 参数且命令行为 dsh launcher（包含
`@deepseek-ai/dsh` 或独立 `dsh` 词元），不会把 `<name>-safe` 误判为完整 profile。

`findGuardianProcess` 仅接受本包 `dist/cli.js guardian run` 的精确命令形状，排除当前查询进程并
二次确认候选仍存活。Linux / macOS 会在服务 PID 可用时把唯一候选分别与 systemd `MainPID` /
launchd `pid` 交叉验证；Windows 从 CIM JSON 读取完整命令行。候选不唯一、服务 PID 不一致或身份无法证明时
返回 `undefined`，因此 `guardian status` 显示“未发现”，绝不使用状态命令自身 PID 兜底。

### 10.5 控制信号 · Control signals

`src/guardian/control.ts`：`parseGuardianCommand(text)` 解析 `/safemode`、
`/safemode status|plugins|exit|help`（含大小写与别名）。

### 10.6 接管状态机 · GuardianService

`src/guardian/service.ts`：

```ts
export class GuardianService {
  constructor(options: GuardianServiceOptions);
  async start(): Promise<void>;
  async stop(): Promise<void>;
  snapshot(): GuardianSnapshot;
}
export async function buildGuardianService(env: RuntimeEnv, overrides?): Promise<GuardianService>;
```

状态机（每 `DSH_LARK_GUARDIAN_POLL_MS` 轮询）：

1. **standby**：dsh 在线（心跳新鲜，或存在 `--profile <name>` 进程且心跳未超过
   `DSH_LARK_GUARDIAN_ENGINE_DEAD_MS` 判定引擎已死）→ 不连接飞书；记录 `profileSeenUp`。
2. **takeover**：`profileSeenUp` 且 dsh 持续下线（`DSH_LARK_GUARDIAN_STALE_MS` 心跳过期 +
   无进程，连续 `takeoverGracePolls` 次）→ 守护先**自动重启完整 profile**
   （已安装正常引擎 service 时通过对应 controller restart；显式 stop/uninstall intent 会抑制
   自动拉起；从未安装 service 时才 `node <dsh-bin> --profile <name>` detached，spawn 前二次
   进程探测防双实例；`relaunchCooldownMs` 冷却默认 60s），并在
   `relaunchReadyTimeoutMs` 就绪窗口（默认 15s）内等待桥接心跳 /
   进程恢复：就绪则回到 standby，超时则记录失败并**接管**飞书长连接（用桥接 profile 的
   凭据 / 白名单创建 `@larksuite/channel`）；只有 admin（无 admin 时回退 allowedUsers）
   可触发控制命令。
3. **safe**：`/safemode` 通过安全 profile 探测后，以 `DshAdapter`（`dsh --profile <safe>
   "<prompt>"`，headless 回退）或 `SdkDshAdapter`（`dsh-lark-safe-sdk`，默认优先）逐条执行对话；
   SDK 模式以原生 session 续跑，headless 模式把历史上下文拼接进 prompt（每 scope 上限
   30 条）。呈现复用 `RunPresenter`（默认密度 `detailed`），并受
   `DSH_LARK_GUARDIAN_SAFE_TIMEOUT_MS` 空闲看门狗约束（任务持续无活动事件才调用
   `run.stop()` 并提示超时，活跃任务不会被误杀）；
   同一 scope 同时只允许一个安全任务，忙碌时新消息立即回执；“/safemode stop”与卡片按钮均可
   终止当前任务。`/safemode plugins` 执行 `dsh plugin --profile <name> list`；
   `/safemode exit` 复用同一“受管 service 优先、否则 detached”恢复入口（同样纳入就绪窗口与冷却）；
   若 stopped intent 抑制或重启失败则明确提示并保持 safe，成功时才短暂延迟、断开飞书连接并回到 standby。

dsh 重新在线时（用户手动启动或退出安全模式后），守护立即断开飞书连接并清空安全模式上下文。
守护进程可随时用 `DSH_LARK_GUARDIAN_DISABLED=1` 停止；`guardian status` 只读输出当前状态。

### 10.7 系统服务安装 · Service install

`src/guardian/install.ts`：

- `installGuardian({ env, dshProfile?, bridgeProfile?, dryRun?, run?, rootOverride? })`：
  写入 `~/.dsh-lark/guardian.json`，并按平台写 systemd user unit / LaunchAgent plist /
  Windows 启动项，尝试激活（`systemctl --user enable --now` / `launchctl bootstrap`），失败时
  打印手动命令。
- `uninstallGuardian({ env, run?, rootOverride? })`：停用并删除服务文件，保留状态文件。
- `systemdUnit` / `launchdPlist` / `windowsStartupCmd`：纯函数生成单元文件内容（可测试）。

守护与引擎服务的启动项都按 `PATH` 查找 `node`，安装时所用 Node 的目录排在首位；该版本被版本管理器或
Homebrew 删除后，启动项改用 `PATH` 上的下一个 `node`；
Linux / macOS 的 `PATH` 是安装时的快照，其中若没有固定入口（shim、Homebrew 的 `bin` 等，nvm 即如此），
升级 Node 后需重新执行 `guardian install` 与 `service install`。`src/platform/path.ts`：

- `sanitizeServicePath(nodeBin, inheritedPath?)`：把 Node 可执行文件目录置于首位，过滤
  `_npx`、Guardian update-worker npm cache 与所有 `node_modules/.bin`，并对剩余稳定 PATH 去重。
- `nodeLaunchCommand(nodeBin, inheritedPath?)`：systemd / launchd / XDG 自启动与 portable supervisor 共用的
  `/usr/bin/env PATH=… node`。
- Windows 启动项与计划任务在用户登录时的 `PATH` 前加安装时的 Node 目录，再启动 `node`。

CLI：`dsh-lark-bot setup`（默认安装守护，`--no-guardian` 跳过）、
`dsh-lark-bot guardian run|install|uninstall|status`。

## 11. Channel context、Skill、语言与安全密钥 API

- `renderChannelContext(ChannelContext): string`：生成每轮 fresh/resume 注入的非敏感频道元数据块；
  `available_channel_tools` 只表示模型可调用工具，bridge 在 Agent 前预处理的斜杠命令是独立能力，
  Skill 不可加载时 Agent 必须引导 `/help`，不得从工具清单推断命令不存在。
- `registerDshLarkBotSkill(ctx.skills)`：注册 model/user invocable 的 runtime Skill，并返回 disposer。
- `LanguagePolicyStore.get|set|reset|flush`：profile 级 `{ui:'per-viewer', plain, agent}` 策略。
- `SecretRequestRegistry.register|get|submit|cancel`：10 分钟 owner/scope-bound 一次性请求；submit 在写入前 claim，回执无 value。
- `SecretTargetManager`：仅允许 `dsh-credential/<validated-ref>` 与 `app-secret/current|<profile>`。
- localhost `POST /secret` 与 `lark_request_secret({target, reference, purpose})`：用 sessionId 路由 scope，管理员授权后等待安全表单；响应仅含配置状态。
- `/secret …`、`/language …` 与 `/key set <ref>` 是人工入口；普通聊天和 provider `--api-key` 不接受值。
