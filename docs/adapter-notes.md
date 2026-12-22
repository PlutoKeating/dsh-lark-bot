# dsh Adapter 接入说明 · Adapter Notes

> 本文档告诉接手工程师：**在哪里、按什么接口、把 DeepSeek Harness（`dsh`）作为 agent 后端插进桥接层**。所有路径均相对仓库根目录，参考源码见 `reference/`（已 clone，不提交）。
> This document tells the engineer **where and how to plug DeepSeek Harness (`dsh`) into the bridge as the agent backend**. Paths are relative to the repo root; reference sources live under `reference/` (cloned, not committed).

---

## 1. 核心结论 · TL;DR

- 桥接层的 agent 后端是**抽象接口 `AgentAdapter`**，dsh adapter 在 `src/adapters/dsh/`。
- **SDK**（默认）：`@deepseek-ai/dsh-sdk-client` 驱动受管 profile 中的 SDK server，提供 token 级流式、会话续接、
  插话、按轮停止和逐操作审批。
- **ACP**：`session/request_permission` 映射为飞书审批卡；每轮新建会话，不支持插话。
- **headless**：`DSH_LARK_ADAPTER=headless`，每条消息一个 dsh 子进程，没有工具回调。

---

## 2. 桥接层 adapter 接口 · The AgentAdapter Contract

契约定义在 `src/adapters/types.ts`，摘要见 [`API.md`](API.md) §3。实现时注意：

- `run()` 返回的 `events` 必须以 `done` 或 `error` 结束；`stop()` 只停止自己这一轮。
- 每段文字结束发 `text_end`，presenter 据此划分气泡；工具步骤用同一 `id` 的 `tool_use` / `tool_result` 配对。
- 模型调用失败重试时发 `attempt_discarded`，带上被丢弃的工具 id。
- 可选能力按实际支持提供：`steer`（插话）、`canResume`（续接）、`refreshPermissions`（全部放行）、`rootSessionId`
  （子代理归属）、`onFollowUp`（dsh 自行开始的后续轮次）。桥接层在缺少某项能力时有对应的降级路径。
- adapter 不负责翻译文案，也不接触用户 locale。

---

## 3. 要改 / 新增的文件 · Files to Touch

已落地文件（均为本次接入的实际路径）：

| 路径 | 说明 |
| :--- | :--- |
| `src/adapters/types.ts` | `AgentAdapter` / `AgentRun` / `AgentEvent` / 审批类型契约 |
| `src/adapters/index.ts` | `buildAgentAdapter(env, prefs)` 按 `DSH_LARK_ADAPTER` 构建 |
| `src/adapters/dsh/sdk-adapter.ts` | `SdkDshAdapter`（默认）：按 `scope + workspace` 管理常驻 dsh 进程 |
| `src/adapters/dsh/sdk-session.ts` | 单个会话的轮次、插话、中断与事件归属 |
| `src/adapters/dsh/sdk-translate.ts` | SDK 通知 → `AgentEvent`；图片组成原生 image block |
| `src/adapters/dsh/sdk-extension.ts` | 协议扩展的方法名与类型 |
| `src/adapters/dsh/sdk-server.ts` | 继承官方 SDK server，实现 `lark/steer`、`lark/interrupt`、`lark/permission` 与流式通知 |
| `src/adapters/dsh/managed-profile.ts` | 受管 profile 的内容、校验与重写 |
| `src/adapters/dsh/sdk-runtime.ts` | `ensureSdkProfile` / `resolveSdkLaunch`（`dsh-lark-sdk` profile） |
| `src/adapters/dsh/acp-adapter.ts` | `AcpDshAdapter`：ACP client + `session/request_permission` |
| `src/adapters/dsh/acp-runtime.ts` | `ensureAcpProfile` / `resolveAcpLaunch`（`dsh-lark-acp` profile） |
| `src/adapters/dsh/event-channel.ts` | 有序事件队列（流式事件中转） |
| `src/adapters/dsh/adapter.ts` | `DshAdapter`（headless 子进程） |
| `src/policy/tool-policy.ts` | 高风险分类、生成式 persona 策略段落与统一拒绝协议 |

---

## 4. dsh 接入路线 · Integration Routes

### 路线 A：SDK client（默认）

- 包：`@deepseek-ai/dsh-sdk-client`，经受管 profile `dsh-lark-sdk` 启动 dsh，stdio JSON-RPC 通信。
- 每个 `scope + workspace` 一个常驻进程，进程内可同时有多个 session；模型路由或 dsh 配置变化时为下一轮启动新进程，
  旧进程跑完手头任务再关闭。
- `lark/interrupt` 取消一轮而不关闭进程；取消没有及时生效才关闭进程。
- `lark/steer` 把消息插入当前轮的下一个模型步骤；`lark/permission` 切换 dsh 的权限预设，用于全部放行。
- 工具审批由装配在 runtime 内的 `dsh-lark-bot/approval` 与 `tools/pre-execute` 门禁经 bridge `/approval` 完成。

### 路线 B：ACP 服务器（审批）

- 本地 dsh 经受管 profile `dsh-lark-acp` 启动 `@deepseek-ai/dsh-acp-app`，stdio JSON-RPC 通信。
- `session/update` 的 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`usage_update` 翻译成 `AgentEvent`；
  `PromptResponse.usage` 提供累计 token。
- `session/request_permission` 映射一次性允许 / 拒绝。
- 每轮新建会话，历史以文本拼入 prompt；没有插话。

### 路线 C：headless

- `DshAdapter`（`src/adapters/dsh/adapter.ts`），`DSH_LARK_ADAPTER=headless` 使用。没有工具回调，计划、提问与审批
  不适用；`bypass` 策略通过 `DSH_PERMISSION_MODE` 解除文件沙箱。
## 4.1 Runtime profile（自动维护）

SDK / ACP 模式需要对应 runtime profile：

| 模式 | profile | 组合 |
| --- | --- | --- |
| sdk | `$DSH_HOME/profiles/dsh-lark-sdk` | `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-sdk-app`，SDK server 行换为 `dsh-lark-bot/sdk-server` |
| acp | `$DSH_HOME/profiles/dsh-lark-acp` | `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-acp-app` |
| 安全模式 | `$DSH_HOME/profiles/dsh-lark-safe-sdk` | 同 sdk，不挂 bridge 工具 |

`ensureSdkProfile` / `ensureAcpProfile` 在启动时核对并按需重写 profile，不运行包管理器：组件来自已安装的 dsh，只链接
本包。stdout 保留给 JSON-RPC 协议。overlay 禁用 dsh 自带的提问、插件管理、定时任务等在聊天里无法使用的行；agent 提问走
`lark_ask_user`（`dsh-lark-bot/ask` + bridge `POST /ask`），计划确认走 `lark_request_plan_approval`
（`dsh-lark-bot/plan` + bridge `POST /plan`）。SDK 还装配 `dsh-lark-bot/approval`，ACP 使用原生 permission 请求。

---

## 5. 关键差异与坑 · Key Differences & Pitfalls

1. **流式差异**：SDK 有 token 级流式；ACP 按 server 发出的文本块更新。两种都走 `AgentEvent` 事件流。
2. **会话续接**：SDK 会话可跨 bridge 重启续接；dsh 拒绝续接时，bridge 提示用户并带着聊天记录开新会话，不把底层错误
   暴露给用户。ACP 与 headless 每轮新建会话。
3. **审批**：两条路线都映射一次性 allow/reject 飞书卡；registry 按 scope + owner session + request id 精确结算，
   并发 run、单卡失败与 callback abort 不会取消其他任务。计划门与逐工具审批共用
   `src/policy/tool-policy.ts` 的高风险分类器但保留不同语义；拒绝用 `[policy-denial layer=...]` 署名并经
   `/approval` 回传结构化 reason/to-change。上游 `[sandbox: ...]` 只被识别，不被插件覆盖。
4. **dsh 是预发布版本**：接口会破坏性变更；协议 adapter 隔离在
   `src/adapters/dsh/`，宿主工具 registry 兼容 seam 隔离在 `src/notify/` 的 raw-schema 边界。
   锁定版本、升级政策与自动化探测见 [`COMPATIBILITY.md`](COMPATIBILITY.md)；
   版本常量统一取自 `src/config/dsh-compat.ts`。
5. **Node 版本**：`^24.22.3 || >=26.13.1`，与 dsh 自身要求相同。
6. **版本锁定**：SDK client 精确锁定，SDK server 与 ACP 组件随用户安装的 dsh；两端版本相差较大时先升级 dsh。
7. **宿主注册单实例边界**：bridge 工具使用宿主接受的 raw JSON Schema，approval answerer 使用 structural event
   listener，本包不直接 import `dsh-tools`，避免 scheduler Symbol 双实例。
8. **图片**：入站文件按 magic bytes 识别 PNG/JPEG/GIF/WebP。SDK 以 base64 image block 发送，由 dsh 附件库入库；ACP
   只在 runtime 宣告 image capability 时发送，否则显式失败。图片不以路径代替，也不替换附件。
9. **多机器人交接**：adapter 契约不增加 bot 专用事件；bridge 先验证飞书 bot sender、真实 @ 与
   fleet peer 身份，再把带来源标记的文本交给普通 run。运行 prompt 只注入登记 peer 的 name/open_id，
   agent 通过既有 `lark_notify` + `mention_user_ids` 交接；跨进程回合限制位于 bridge/bot seam，
   不污染协议层。附加实例使用各自独立装配的 SDK/ACP/headless runtime。

---

## 6. 参考源码速查 · Source Map

| 内容 | 路径 |
| :--- | :--- |
| adapter 接口定义 | `reference/lark-coding-agent-bridge/src/agent/types.ts` |
| adapter 注册 | `reference/lark-coding-agent-bridge/src/agent/index.ts` |
| codex adapter 范例 | `reference/lark-coding-agent-bridge/src/agent/codex/adapter.ts` |
| claude adapter 范例 | `reference/lark-coding-agent-bridge/src/agent/claude/adapter.ts` |
| dsh ACP 服务器 | `reference/deepseek-harness/packages/acp/acp/`（README + `src/index.ts`） |
| dsh SDK client | `reference/deepseek-harness/packages/sdk/client/`（README + `src/client.ts`） |
| dsh 架构/仓库总览 | `reference/deepseek-harness/AGENTS.md`、`docs/ARCHITECTURE.md` |
