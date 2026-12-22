# 快速开始 · Quick Start

> 本文描述 dsh-lark-bot 面向最终用户的安装与首次使用流程。

## 1. 前置条件

- Node.js `^24.22.3 || >=26.13.1`
- 已安装 DeepSeek Harness（`dsh`）`0.3.0-rc.1` 及以上、`0.4.0` 以下，并配置好模型凭据（例如 `DEEPSEEK_API_KEY`）；
  验证基线为 `0.3.0-rc.4`
- 一个飞书 / Lark 账号

## 2. 安装（唯一路径）

```bash
npx dsh-lark-bot@latest setup --profile dsh-lark
```

> [!TIP]
> `npx` 无需全局安装任何东西。若你已 `npm i -g dsh-lark-bot` 全局装过，`setup` 等价于
> `dsh-lark-bot setup`。装好 dsh 并配好 `DEEPSEEK_API_KEY` 后，**安装 → 启动 → 扫码绑定 = 30 秒**。

`setup` 会：定位本机 dsh → 本机没有 `pnpm` 时在 `~/.dsh-lark/tools` 准备一份（dsh 安装插件要用，
不改全局环境）→ 预批准 pnpm 构建策略（protobufjs 等；既有 profile 同时固定到其
安装元数据记录的精确 pnpm 版本，避免 Corepack/store 主版本冲突）→ 执行标准
`dsh plugin --profile dsh-lark add dsh-lark-bot`，把本插件作为标准 bundle 装进 profile，
并**默认同时安装「安全网守护」**（见第 6 节；不需要时加 `--no-guardian` 跳过）。

开发阶段也可以先 `pnpm install && pnpm build`，再用
`DSH_LARK_SETUP_PACKAGE=/path/to/dsh-lark-bot-x.y.z.tgz node dist/cli.js setup --profile dsh-lark`
安装本地构建产物（可选，不面向普通用户）。

**升级（v0.12.0+ 推荐）：** 一行命令彻底升级包 + guardian + 升级后验证：

```bash
npx dsh-lark-bot@latest upgrade --profile dsh-lark --yes
```

`--check` 只报告版本与运行状态；`--restart` 升级后自动重启 guardian 与受管 profile；
`--rollback` 回滚到上次升级前版本；详见 README「升级」与 docs/MANUAL.md §1.1。

不接触命令行时，profile 管理员可直接在飞书发送 `/upgrade`：发现新版本后点击 owner-bound
确认卡，由 Guardian 更新到卡片中确认的精确 npm 版本、修复 runtime profiles、重启并验证，再回到原
chat/thread 报告结果。失败回执只显示脱敏的可行动原因，取消不做任何变更。每次 `/new` / `/reset` 也会检查
一次 npm，只有存在更新时才额外发送一条简短提醒。实现细节见 [`UPGRADE.md`](UPGRADE.md)。

## 3. 启动并扫码（首次一次性绑定）

```bash
dsh --profile dsh-lark
```

dsh 以标准插件方式加载桥接引擎；首次启动（无凭据时）终端显示二维码：

1. 终端显示二维码。
2. 使用飞书 App 扫码。
3. 选择或创建 PersonalAgent 应用。
4. 绑定成功后，桥接引擎在 dsh 进程内运行并发送欢迎卡片到私聊。
5. 直接发送消息即可开始使用；群聊默认需要 `@bot`。发「菜单」打开控制台，停止、新会话、工作区、模型、权限和
   设置都在上面。

如需让 bot 接收群内未 @ 它的消息，先在目标群 `@bot` 一次以登记群聊，确认发送人已在
`allowed_users`（扫码操作者默认加入，也可用 `/invite user <open_id>`），为应用授予
`im:message.group_msg`，再以以下环境变量启动：

```bash
DSH_LARK_GROUP_NO_AT=true DSH_LARK_GROUP_POLL_MS=3000 dsh --profile dsh-lark
```

这是显式 opt-in：bridge 会处理白名单成员的实时无 @ 消息，并只轮询已登记群聊；历史路径仅处理
启动后的白名单真人消息，不回放历史积压；实时与轮询都再次校验当前用户/群白名单，
请在开启前确认群成员知情并符合组织的数据与隐私政策。开启后可运行 `npx dsh-lark-bot@latest doctor`
验证历史消息权限。

在 Git 仓库中工作时，bot 会为每个会话自动创建独立 git worktree；非 Git 目录则直接使用你指定的目录。

桥接始终由 dsh profile 内插件运行。需要退出终端后常驻 / 登录自启时，可选执行：

```bash
npx dsh-lark-bot@latest service install --profile dsh-lark
npx dsh-lark-bot@latest service status --profile dsh-lark
npx dsh-lark-bot@latest service logs --profile dsh-lark -f
```

`start|stop|restart|uninstall` 管理完整生命周期；这只是 OS 托管同一 profile，不是第二套引擎。
机器睡眠/断网时不能收消息，恢复连接后会向最近活跃会话提示。默认安全网守护见第 6 节。

要在同一群加入多个独立机器人，可为每个 PersonalAgent 创建一个实例：

```bash
npx dsh-lark-bot@latest bot add reviewer --model gateway/review-model
npx dsh-lark-bot@latest bot list
npx dsh-lark-bot@latest bot status reviewer
```

`bot add` 会自动使用 `dsh-lark-<name>` 与 `~/.dsh-lark/bots/<name>/dsh` 创建独立 profile、
provider/凭据目录和用户服务；未显式提供 App ID/Secret 时一定扫码绑定，不继承主 bot App 凭据。
把这些 bot 加入同一群后，可信实例可通过真实 @ 交接；连续 bot 回合默认最多 6 次，任意真人消息
会重置。`bot remove reviewer` 删除服务、实例登记、配置凭据与服务环境快照，但保留该 profile 的
session/worktree/archive 数据。额外实例不受默认 guardian 救援。
已经有一个 PersonalAgent 应用时，
可在启动命令的环境变量中提供凭据跳过扫码：

```bash
DSH_LARK_APP_ID=cli_xxx DSH_LARK_APP_SECRET=<secret> DSH_LARK_TENANT=feishu \
  dsh --profile dsh-lark
```

## 4. 卸载

```bash
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

## 5. 日常使用

### 控制台与命令

发送「菜单」「控制台」「设置」或 `/menu` 打开控制台卡片；机器人进群时会自动发一张。最常用的命令：

| 命令 | 作用 |
| --- | --- |
| `/menu` | 打开控制台卡片 |
| `/new` | 开始新会话 |
| `/stop` | 终止当前 scope 的任务 |
| `/cd <path>` | 切换到该目录的独立会话（切回可继续） |
| `/status` | 查看状态、上下文 / token 与待处理卡 |
| `/config` | 模型 / Provider / 凭据管理卡片 |
| `/permission [ask\|allow\|deny\|bypass\|default] [global\|scope]` | 查看或设置权限（设置需管理员） |
| `/replies busy steer\|queue\|interrupt` | 任务进行中的消息如何处理 |
| `/help` | 查看当前版本的完整命令清单 |

完整命令表见 [`MANUAL.md`](MANUAL.md) §4。

### 配置机器人菜单（可选）

在私聊输入框旁显示固定菜单，需要在飞书开放平台配置一次：

1. 打开[开发者后台](https://open.feishu.cn/app)，进入这个机器人的应用，打开「机器人」能力页。
2. 编辑「机器人自定义菜单」，把菜单状态设为「开启」。
3. 添加菜单项，响应动作选「推送事件」，事件标识（`event_key`）填 `menu`、`stop`、`new`、`status`、`config` 或
   `permission`。
4. 进入「事件与回调 → 事件配置」，订阅方式使用长连接，添加「机器人自定义菜单事件」
   （`application.bot.menu_v6`）。
5. 创建应用版本并发布，约 5 分钟后在私聊里可见。首次使用前先给 bot 发一条私聊消息。

同一后台还可以补两组可选权限：`im:message.reactions:write_only`（消息上的表情回执）、
`application:app_slash_command:read` 与 `application:app_slash_command:write`（输入 `/` 时显示命令面板，bot 启动时自动
注册）。缺少时对应功能不出现，其他功能正常。

### 回复与插话

agent 写的每段文字是一条普通消息；两段文字之间的工具调用折叠进一张持续更新的过程卡，纯文字的快速回答没有卡片。

任务进行中直接发消息就是插话：在当前任务的下一个模型步骤之前交给 agent。想排队或打断，用 `/replies busy` 或控制台
设置页切换。插话需要默认的 `sdk` 适配器。

### 模型与凭据

模型 / provider / 凭据管理直接读写 dsh 自己的配置：写入 `$DSH_HOME/cordis.patch.yml` 与
`$DSH_HOME/.credentials.yaml`（`$DSH_HOME` 缺省 `~/.dsh`），所有 dsh 入口可见，下一个请求生效。
`/model use` 按会话切换模型；`/model default` 写入 `agent-default-model`；`/provider add|update` 管理
`deepseek-official` 与自定义 provider（Base URL 根域名自动补 `/v1`）；`/key set <引用名>` 打开仅请求者可提交的
密码表单，bridge 直接写入 0600 凭据文件。普通消息中的密钥值不会被读取或保存，也不会进入 prompt、会话、任务账本、
归档、日志、诊断包或回复。

SDK / ACP 启动时若未显式设置 provider/model，会读取 dsh 对象形式的
`agent-default-model: { provider, model }`；两处都没有完整 route 时 doctor/bridge 会直接给出配置错误。
首次模型目录刷新失败时，对象形式默认 route 仍作为最小离线条目可用；其他未知模型不会因此被接受。
受管 service 重启会保留旧 env 文件中当前 shell 未覆盖的 `DSH_LARK_*`，因此从新终端执行 restart
不会再把已有 provider/model 静默清空。

任务强度用 `/mode` 双语卡片或 `/mode quick|balanced|deep` 切换：快速适合简单问答，平衡适合大多数任务，深度适合复杂重构与需要更多验证的工作。模式按 scope 持久化并显示在 `/status`；切换仅影响下一轮，不会中断当前任务或清空上下文。`/effort` 是等价别名。

启动后如发现异常，先运行 `npx dsh-lark-bot@latest doctor` 检查 profile、工作目录和本机 dsh 可用性。
无法使用终端时，管理员可在飞书私聊发送 `/doctor`，取得版本、非敏感配置摘要、当前运行状态和
有限最近日志组成的脱敏文件；它不代替终端命令的 adapter 实际握手探测。

### 不用环境变量：在 dsh Web 中设置

本机 dsh Web 的插件页里有 dsh-lark-bot 的配置卡，可修改 App ID / Secret、默认项目文件夹、模型、每会话并行数、
adapter、默认提醒和默认权限。Secret 只写不回显；模型、并行数和提醒从下一任务或提醒生效，其余字段保存后自动重连。

### 适配器

- `DSH_LARK_ADAPTER=sdk`（默认）：常驻 dsh 进程，支持插话、按轮停止、会话续接和逐操作审批。bridge 自动维护
  `$DSH_HOME/profiles/dsh-lark-sdk`。
- `acp`：使用 ACP 协议原生审批，每轮新建会话。profile 为 `$DSH_HOME/profiles/dsh-lark-acp`。
- `headless`：每条消息启动一次 dsh，没有工具回调。

两个 runtime profile 只引用已安装的 dsh 自带组件，不额外下载包。同一 scope 与工作区共用一个 dsh 进程，任务卡上的
「停止」只停止该任务，`/stop` 只停止当前 scope。bridge 重启或切换模型后，`sdk` 续接原会话；dsh 拒绝续接时会提示并
带着聊天记录开新会话。

开发/准入验证还应在 build 后运行 `pnpm check:tui-admission`（唯一 v0.15 manifest、artifact SHA-256、
lock closure 与 local/remote Host Descriptor）及 `pnpm check:tui-tty`（真实 PTY；Windows 需 ConPTY）。

bot 会为每个飞书 scope 默认保存最近 40 条对话（`/retention` 可调），超出保留窗口的消息自动
归档到 `~/.dsh-lark/profiles/<profile>/archives/`（Markdown + JSONL + Git commit，`/archive`
可手动导出）；`/new` 只清空当前 `scope + workspace` 的会话记忆，其他工作区可切回续接。

发送图片时，bot 会先下载到本地 media 目录，按内容识别 PNG/JPEG/WebP/GIF 并补全扩展名；默认
SDK 作为原生图片内容发送并由 dsh 附件库入库。每轮运行前还会把选中的 `deepseek-official` 视觉模型登记到
`llm-deepseek` 配置并声明 `inputModalities: [text, image]`，dsh 据此接受图片。发送文本类文件时，会把文件内容注入给
dsh 处理。

**agent 向你提问**：需要你拍板、确认或补充信息时，agent 弹一张问答卡。可以提交卡片，也可以直接打字作答。等待期间
空闲超时暂停。

**计划门禁**：修改文件、运行脚本等较大或高风险动作前，agent 先发完整计划，再等待你「批准」「批准，本轮不再问」或
「继续规划」。直接打字也可以：「可以」「批准」等词算批准，其他文字算修改意见。一次批准放行随后一次高风险调用。

**逐操作审批**：计划获批后，每个高风险调用弹「允许执行一次 / 拒绝」卡，显示工具、理由和参数。拒绝后 agent 会改用
其他做法。可信环境可设 `DSH_LARK_PLAN_GATE=off` 只关闭计划门禁。

**权限策略**：管理员用 `/permission` 或控制台切换，对运行中的任务立即生效。`ask` 逐次询问；`allow` 自动通过审批，
保留计划确认和文件沙箱；`deny` 拒绝工具调用；`bypass` 跳过计划确认、审批和 dsh 文件沙箱。加 `global` 作用于所有没有
单独设置的会话。

计划、审批和提问卡处理后原地变为结果；失效卡会提示使用最新卡片。若普通消息正常但所有卡片按钮无响应，请在开放平台
「事件与回调 → 回调配置」启用卡片回调 `card.action.trigger` 并重新发布应用；扫码向导会自动申请它。

## 6. 安全网守护（默认安装）· Safety-net guardian

dsh 采用「一切皆插件」架构，任何第三方插件都可能让整个 profile boot 失败。此时桥接引擎与
dsh 一起下线，飞书入口不可用。因此 `setup` **默认安装**一个**独立于 dsh 进程**的最小守护，
在最坏情况下仍保留飞书救援入口：

```bash
# 随 setup 默认安装（无需额外参数）；已安装后也可单独安装 / 重装：
npx dsh-lark-bot@latest guardian install --dsh-profile dsh-lark

# 状态查看 / 卸载
npx dsh-lark-bot@latest guardian status
npx dsh-lark-bot@latest guardian uninstall
```

`guardian status` 的“守护进程 pid”只报告精确 `guardian run` 命令行唯一且存活的常驻进程，
并在系统服务 PID 可用时交叉验证；连续查询同一运行实例会得到同一 PID。无法唯一证明身份时显示“未发现”，不会把
本次状态查询进程误报为守护进程。

不需要守护时，安装命令加 `--no-guardian` 跳过。

dsh 正常运行时守护保持静默（不占用飞书通道）；dsh 下线或无法 boot 后，守护自动接管通道，
在飞书里向 bot 发送控制信号即可全程自救，无需命令行：

| 命令 | 作用 |
| --- | --- |
| `/safemode` | 进入仅核心安全模式（`dsh-base` + `dsh-headless`，无第三方插件），后续消息与 dsh 核心对话 |
| `/safemode status` | 查看守护 / dsh / 安全模式状态 |
| `/safemode plugins` | 列出故障 profile 已安装的插件清单 |
| `/safemode stop` | 终止当前正在运行的安全模式任务（也可点击任务卡片 ⏹ 按钮） |
| `/safemode exit` | 退出安全模式，重启完整 profile 并交还飞书通道 |

安全模式下 agent 具备代码执行能力，可配合上述命令定位 / 修复 / 禁用损坏插件。优先使用官方 SDK 引擎，呈现方式与正常
模式一致；不可用时回退 headless。单任务**空闲超时**默认 10 分钟（`DSH_LARK_GUARDIAN_SAFE_TIMEOUT_MS`，持续无活动
才终止）。dsh 恢复后守护自动断开并回归静默。
守护相关本地状态见下节。

## 7. 本地状态

- 配置文件：`~/.dsh-lark/config.json`
- 守护状态：`~/.dsh-lark/guardian.json`
- 会话状态与每 scope + workspace session 累计 token/context 快照：`~/.dsh-lark/profiles/<profile>/sessions.json`
- 持久任务账本（原始消息/routing/workspace/状态/安全 checkpoint，0600）：`~/.dsh-lark/profiles/<profile>/jobs.json`
- 会话归档：`~/.dsh-lark/profiles/<profile>/archives/`
- 角色定义：`~/.dsh-lark/profiles/<profile>/roles.json`
- scope 目录（chat/thread 与 topic reply anchor messageId）：`~/.dsh-lark/profiles/<profile>/scopes.json`
- 群聊隔离策略：`~/.dsh-lark/profiles/<profile>/isolation.json`
- 工具权限策略：`~/.dsh-lark/profiles/<profile>/permission-policies.json`（全局与按 scope 的 `ask/allow/deny/bypass`，0600）
- 通知偏好：`~/.dsh-lark/profiles/<profile>/notification-preferences.json`（按 scope 保存事件/目标/@/审批提醒延迟，0600）
- 回复策略：`~/.dsh-lark/profiles/<profile>/reply-policies.json`（按 scope 保存进行中消息的处理方式、合并窗口、批量/频率限制和近似去重窗口，0600）
- 执行模式：`~/.dsh-lark/profiles/<profile>/execution-modes.json`（按 scope 保存 `quick/balanced/deep`，0600）
- 工作空间：`~/.dsh-lark/profiles/<profile>/workspaces.json`
- Git worktree：`~/.dsh-lark/profiles/<profile>/worktrees/`
- 媒体目录：`~/.dsh-lark/profiles/<profile>/media/`
- 运行日志：桥接引擎以 JSON Lines 输出到 stderr（由 dsh 宿主进程捕获；`logs/bot.log`
  是 0.6.0 独立服务时代的遗留路径，0.7.0 起不再写入）
- 后台服务环境 / 元数据：`~/.dsh-lark/service/<profile>.env|json`（POSIX 文件为 0600；Windows
  环境快照用当前 access token SID 的 owner-only ACL 收紧）
- 后台服务运维意图：`~/.dsh-lark/service/<profile>.intent.json`（0600；stop/uninstall 后阻止 guardian 回拉）
- 后台服务日志：`~/.dsh-lark/profiles/<profile>/logs/service.log`
- 多机器人实例登记：`~/.dsh-lark/fleet.json`（0600；身份/profile 元数据，不含密钥）
- 多机器人交接计数：`~/.dsh-lark/handoffs.json`（0600；chat 计数与近期 messageId）
- 多机器人独立 dsh 配置：`~/.dsh-lark/bots/<name>/dsh/`（provider 配置、credentials、runtime profiles）
- 守护心跳：`~/.dsh-lark/profiles/<profile>/guardian/heartbeat.json`（桥接引擎周期写入）
- 飞书内更新状态：`~/.dsh-lark/profiles/<profile>/guardian/update.json`（0600；目标版本、请求路由、执行结果与回执状态）

dsh runtime profile（由 bot 自动维护于 `$DSH_HOME/profiles/`，不要手改）：

- `dsh-lark-sdk`：默认 SDK runtime（`dsh-base` + `dsh-sdk-app`）
- `dsh-lark-acp`：ACP runtime（`dsh-base` + `dsh-acp-app`）
- `dsh-lark-safe-sdk`：安全模式优先使用的 SDK runtime，无第三方插件、无 bridge 工具
- `<dsh-profile>-safe`：安全模式的 headless 回退（`dsh-base` + `dsh-headless`）

可通过 `DSH_LARK_HOME` 修改状态根目录；`DSH_LARK_RUN_TIMEOUT_MS` 控制单次运行空闲超时
（持续无活动事件才终止），`DSH_LARK_STOP_GRACE_MS` 控制优雅退出宽限期。

## 8. 卸载

```bash
npx dsh-lark-bot@latest guardian uninstall   # 仅安装过守护时需要
npx dsh-lark-bot@latest service uninstall --profile dsh-lark  # 仅安装过正常后台服务时需要
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

卸载后 profile 不再加载插件；本地状态保留在 `~/.dsh-lark`，如需清除请先备份再删除该目录。
