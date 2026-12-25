# 用户手册 · User Manual

> 面向普通用户和运维者的完整使用手册。
> Complete manual for end users and operators.

## 1. 安装 · Installation

唯一安装路径（标准 dsh profile bundle）：

```bash
npx dsh-lark-bot@latest setup --profile dsh-lark
```

要求 Node.js `^24.22.3 || >=26.13.1`，dsh `0.3.0-rc.1` 及以上、`0.4.0` 以下（验证基线 `0.3.0-rc.4`）。

`setup` 自动完成：定位本机 dsh → 缺少 `pnpm` 时自动准备一份 → 预批准 pnpm 构建策略 → 执行标准
`dsh plugin --profile dsh-lark add dsh-lark-bot`。安装后包名 `dsh-lark-bot` /
`dsh-feishu-bot` 内容一致，`dsh-lark-bot --version` 可查看版本。

### 1.1 升级 · Upgrade（v0.12.0+）

**完全不接触命令行：** profile 管理员在飞书发送 `/upgrade`。有新版本时点击只允许发起人操作的
确认卡，Guardian 会安装卡片中确认的精确 npm 版本、修复 runtime profiles、重启并验证，然后回到
原 chat/thread 报告结果。升级 worker 使用 0700 中立工作目录和按请求隔离的 npm cache，不受当前
工作目录或 `~/.npm` 历史权限损坏影响；失败时只显示脱敏的可行动类别。取消不会更改任何内容。更新进行中再发 `/upgrade` 会显示目标版本和已进行的时间；更新中途被打断也会告知，随后可以重新发送。重载可能中断正在执行的任务，但配置、会话、归档
和凭据保留。每次 `/new` / `/reset` 也会检查一次 npm，只有发现更新才追加一条简短文本提醒。

**一行命令彻底升级（包本体 + guardian + 升级后验证）：**

```bash
npx dsh-lark-bot@latest upgrade --profile dsh-lark --yes
```

- 默认不打断运行中的 dsh profile（只提示重启命令；配置 / 会话 / 凭据不受影响）；
- `--check`：只报告已装 / 运行中 CLI / npm 最新版本与进程状态，零改动；
- `--restart`：升级后自动重启 guardian 服务，并重启受管 / 后台的 dsh profile 进程；
- `--rollback`：回滚到上次升级前版本（记录在 `~/.dsh-lark/upgrade-state.json`）；
- `--force`：npm 不可达（离线）时按当前运行版本重装；
- `--no-guardian`：跳过守护升级；
- 非交互环境不带 `--yes` 会安全中止（不产生任何变更）。

未使用 `--restart` 时，升级后手动重启 profile 使新版本生效：

```bash
dsh --profile dsh-lark
```

## 2. 启动与首次扫码 · Start & first scan

```bash
dsh --profile dsh-lark
```

首次启动（无凭据时）在终端显示二维码，用飞书 / Lark App 扫码，选择或创建 PersonalAgent
应用。绑定后 `dsh-lark-bot/plugin` 在 dsh 进程内运行桥接引擎（飞书通道 / 会话工作区 / 卡片 /
通知回调）。桥接仍只在 dsh 宿主内运行；如需后台常驻，使用可选 OS 托管：

```bash
npx dsh-lark-bot@latest service install --profile dsh-lark
npx dsh-lark-bot@latest service status --profile dsh-lark
npx dsh-lark-bot@latest service logs --profile dsh-lark -f
```

另有 `start|stop|restart|uninstall`。stop 保留登录自启入口，uninstall 删除入口与私有 env 快照，
但不删配置、会话、日志。异常退出由系统自动重启；guardian 与 `upgrade --restart` 会优先操作受管服务防双实例。
停止意图持久写入 `service/<profile>.intent.json`，因此 guardian 不会撤销显式 stop/uninstall；
install/start 会拒绝同 profile 的既有前台进程，并以生命周期锁避免并发双启动。
机器睡眠 / 断网期间不能接收新消息，恢复后会自动重连并向最近活跃会话提示。

已拥有应用时，可跳过扫码：

```bash
DSH_LARK_APP_ID=cli_xxx DSH_LARK_APP_SECRET=<secret> DSH_LARK_TENANT=feishu \
  dsh --profile dsh-lark
```

## 3. 卸载 · Uninstall

```bash
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

## 4. 飞书内命令 · In-chat commands

命令、状态提示和 bot 自有卡片均提供中文 / English。支持 Card JSON 2.0 国际化的客户端按每位读者的语言
显示同一张卡；普通 Markdown、toast 和旧客户端拿不到读者语言，并列显示中英文。agent 的回答、工具内容与
用户输入保持原文。

不想记命令时发「菜单」，常用操作都在控制台卡片上，见下文「控制台与机器人菜单」。

| 命令 | 作用 |
| --- | --- |
| `/menu` | 打开控制台卡片（直接发「菜单」也可以） |
| `/new` `/reset` `/clear` | 开始新会话 |
| `/open` `/cd` | `[<项目名或目录>]` — 打开项目：进入它的群，没有就建一个 |
| `/status` | 看一眼当前状态：在忙什么、项目目录、模型、上下文用量 |
| `/jobs` | `[show <消息ID>\|retry <消息ID>]` — 对账并重试任务 |
| `/version` | 查看当前与最新版本 |
| `/upgrade` | 检查并确认机器人自更新（管理员） |
| `/restart` | `[now]` — 重启机器人，`now` 跳过确认（管理员） |
| `/doctor` | 生成脱敏诊断包（管理员） |
| `/resume` | 查看当前会话最近上下文 |
| `/compact` | 把较早的对话压缩成摘要，腾出上下文 |
| `/goal` | `[<目标>\|edit <目标>\|pause\|resume\|clear]` — 让 agent 持续推进到目标完成 |
| `/stop` | 终止当前 scope 的任务 |
| `/timeout` | `[N\|off\|default]` — 查看或设置空闲超时 |
| `/concurrency` | `[N\|default]` — 查看或设置 scope 并行数 |
| `/permission` | `[ask\|allow\|deny\|bypass\|default] [global\|scope]` — 权限；`bypass` 全部放行（设置需管理员） |
| `/isolation` | `[group\|topic\|member]` — 群会话隔离（设置需管理员） |
| `/role` | `list\|show\|set\|clear\|save\|remove …` — 管理角色 |
| `/notify` | `<scope\|chatId> <text>` / `list` — 跨会话通知（发送需管理员） |
| `/notifications` | `[show\|off\|on …]` — scope 提醒策略（支持 `sinks=`） |
| `/channels` | `list\|show\|add\|remove\|enable\|disable …` — 管理出站通知渠道（管理员） |
| `/replies` | `[show\|default\|busy steer\|queue\|interrupt\|set …]` — 任务进行中的消息如何处理，以及回复合并、频率与去重 |
| `/retention` | `[N\|default]` — 会话保留条数 |
| `/archive` | `[note]\|send\|list\|clean …` — 管理归档 |
| `/density` | `[compact\|standard\|detailed]` — 卡片密度 |
| `/mode` `/effort` | `[quick\|balanced\|deep]` — 下一轮任务强度 |
| `/config` | 模型 / Provider / 凭据管理卡片（`/model`、`/provider(s)`、`/key` 为同一张卡片的别名） |
| `/model` | `[use\|default\|reset\|add\|remove …]` — 查询与管理模型 |
| `/providers` `/provider` | `[add\|update\|remove …]` — 查询与管理 provider |
| `/key` | `list\|set <引用名>\|remove <引用名>` — 凭据引用；值用安全表单 |
| `/secret` | `status\|set\|remove <目标> <引用>` — 安全采集或删除密钥（管理员） |
| `/language` | `show\|set plain\|agent <值>\|reset [plain\|agent\|all]` — 默认语言策略（写需管理员） |
| `/ask` | `<问题>` — 发送结构化问答卡 |
| `/invite` | `user\|admin\|group <id>` — 管理访问白名单 |
| `/help` | 显示本帮助 |

命令表与 bot 的 `/help` 同源（`src/commands/catalog.ts`）。几个命令还有表中未列的写法：

- `/restart`：重启后台服务，进行中的任务会中断，会话和设置保留；重启完成后在原会话回报版本。机器人没有装成后台服务时
  不执行，并提示安装命令；
- `/compact`：在当前会话里执行 dsh 的 `/compact`，要等任务结束；压缩期间发来的消息在压缩完成后处理；
- `/goal`：执行 dsh 的 `/goal`。目标进行时每一轮都有自己的过程卡，`/stop` 会停下当前一轮并暂停目标（两轮之间也有效），之后用 `/goal resume` 继续；
- `/jobs list`：等同裸 `/jobs`；`/notifications default`：恢复默认提醒策略；
- `/invite list`、`/invite remove user|group <id>`：查看、移除白名单；
- `/channels add --qr <wechat|qq>`、`/channels accept …`：扫码绑定与手动补录通知渠道；
- `/archive send <id> [scope|chatId]`：重发归档，发到其他会话需管理员。

安全网守护接管期间（dsh 下线后）的额外命令：

| 命令 | 作用 |
| --- | --- |
| `/safemode` | 进入仅核心安全模式（`dsh-base` + `dsh-headless`，无第三方插件） |
| `/safemode status` | 查看守护 / dsh / 安全模式状态 |
| `/safemode plugins` | 列出故障 profile 已安装的插件清单 |
| `/safemode stop` | 终止当前正在运行的安全模式任务（也可点击任务卡片 ⏹ 按钮） |
| `/safemode exit` | 退出安全模式，重启完整 profile 并交还飞书通道 |
| `/safemode help` | 查看上述命令帮助 |

### 控制台与机器人菜单

发送 `菜单`、`控制台`、`设置`（或 `menu` / `console` / `settings`）或 `/menu` 打开控制台卡片。机器人被拉进
群时会自动发一张。首页只放最常用的：有任务时的「停止任务」、「新会话」、「打开项目」、「切换模型」，其余在「更多」
下拉框里（权限、设置、会话与归档、角色、状态、任务记录、更新与诊断）。所有卡片一行只有一个按钮，方便手机单手点按。
`/menu <页名>` 可直达某一页（`home|permission|settings|projects|session|role|maintenance`）。每个按钮和下拉框都等于
执行一条普通命令，权限检查与直接发命令一致；「全部放行」会先弹确认。选项改完后卡片原地更新，结果用顶部提示显示。

**`/` 面板**：在飞书输入框输入 `/` 会列出 bot 的全部命令，可继续输入来筛选。列表直接取自命令清单，bot 每次启动时自动
同步：新增的补上，说明有变化的更新，已下线的删除。你在开放平台另外添加的指令会保留；与 bot 命令同名的以 bot 的说明为准。
`/reset`、`/clear` 这类别名不单独列出，直接输入仍然可用。飞书客户端约 5 分钟后刷新，完全退出再打开会更快。需要应用权限
`application:app_slash_command:read` 与 `application:app_slash_command:write`；没有权限时跳过，其他功能不受影响。

飞书电脑端需要 7.70 以上，手机端需要 7.71 以上。手机能弹出、电脑不弹，先在电脑端「关于飞书」里看版本；Linux 版不一定
跟随系统更新，版本太旧就到[飞书下载页](https://www.feishu.cn/download)重新下载安装。

**机器人菜单**（私聊输入框旁的菜单，需在飞书开放平台配置一次）：

1. 打开[开发者后台](https://open.feishu.cn/app)，进入这个机器人的应用，打开「机器人」能力页。
2. 编辑「机器人自定义菜单」，把菜单状态设为「开启」，选择展示样式。
3. 添加菜单项，响应动作选「推送事件」，事件标识（`event_key`）填下表中的值。
4. 进入「事件与回调 → 事件配置」，订阅方式使用长连接，点「添加事件」，添加「机器人自定义菜单事件」
   （`application.bot.menu_v6`）。
5. 创建应用版本并发布，约 5 分钟后在私聊里可见。

| 建议名称 | `event_key` | 效果 |
| --- | --- | --- |
| 控制台 | `menu` | 打开控制台 |
| 停止 | `stop` | 终止当前任务 |
| 新会话 | `new` | 开始新会话 |
| 状态 | `status` | 查看状态 |
| 模型和密钥 | `config` | 打开模型 / Provider / 凭据卡片 |
| 权限 | `permission` | 查看权限策略 |

其他 `event_key` 一律打开控制台。飞书只在单聊显示机器人菜单；bot 需要先收到过这位用户的私聊消息，
才知道菜单操作对应哪个会话，否则会提示先发一条消息。

**表情回执**需要权限 `im:message.reactions:write_only`，见 §5「任务进行中发消息」。

### 模型 / Provider / 凭据管理

常用 bridge 设置位于本机 dsh Web 插件页的 dsh-lark-bot 配置卡，由 npm 包的 `./client` 提供。页面展示当前
profile 实际生效的 App ID、workspace 和模型（包括扫码绑定的结果）；App Secret 只写不回显。

可修改的字段：服务区域、App ID、App Secret、默认 workspace、模型、每会话并行数、默认提醒、默认权限。
模型、并行数和默认提醒从下一任务或提醒开始生效，不中断正在运行的任务；其余字段保存后 bridge 自动重连。
在飞书里用 `/permission` 做过的设置优先于这里的默认权限。Web 不可用时用飞书命令和环境变量配置。

模型与 provider 直接读写 dsh 自己的配置，所有 dsh 入口都能看到改动，下一个请求生效，无需重启 bot：

- 读取顺序由弱到强：各用户 profile 的 `$DSH_HOME/profiles/<name>/cordis.patch.yml`（多个 profile 都有时取最近
  修改的）、home 级 `$DSH_HOME/cordis.patch.yml`。涉及 `llm-deepseek`、`llm-pi-ai`、`agent-default-model` 三行，
  按整行覆盖。
- 写入只落在 home 级 `$DSH_HOME/cordis.patch.yml`。
- 密钥值在 `$DSH_HOME/.credentials.yaml`（`version: 1`，值放在 `refs` 下，文件 0600）。在 dsh 里登录
  DeepSeek 账号后，列表多一个只读的 `deepseek-account` provider。

`$DSH_HOME` 缺省为 `~/.dsh`。

- **交互式管理卡片（推荐）**：`/config`（或 `/providers`、裸 `/provider`、`/model`、`/key`，均为同一张卡片的别名）打开管理卡片；
  可直接选其他模型或恢复默认（下一轮生效且保留上下文）。模型很多时先列出一部分，用“查找模型”按名称找到其余的。
  其他操作在同一张卡片里一步步完成，随时可取消，30 分钟无操作自动过期。文字命令与卡片等价、可混用。
- `/model use <provider/model>`：按会话精确路由并热切换模型（也兼容唯一模型 ID），下一轮消息即用新模型；`/model reset` 恢复默认。
- `/model default <id>`：写入 dsh 的 `agent-default-model`（`{ provider, model }`，provider 由
  桥接自动解析），作为新会话的默认模型。
- `/providers`：打开模型菜单。只列出配置过或能用的服务商；只有当前模型用不了时才提醒。
- **添加服务商**：在菜单里选“管理模型和密钥 → 添加服务商”，选服务商，再在安全表单里填密钥。其他服务商多填一个接口地址。
  填完立即拉取模型列表，服务商拒绝密钥时当场说明；OpenRouter 等服务商不核对密钥就给出列表，密钥不对要到发第一条消息时才知道。
  少数地址不提供模型列表，这时再选协议并填写模型 ID。
- `/provider add|update <id>`：新增 / 更新自定义 provider（`llm-pi-ai`）或 `deepseek-official`；
  自定义 provider 需要 `--api`（`openai-completions` / `openai-responses` / `anthropic-messages`）、
  `--base-url`（根域名如 `https://www.kingapi.xyz` 自动补全为 `/v1`）与至少一个 `--model`。
  `/provider remove <id>` 删除 provider。
- `/model add|remove <provider> <modelId> [--input-modalities text,image]`：增删 provider 的模型目录，交互向导也提供相同字段。
  模型能否看图通常会自动识别；识别不了的（例如私有网关里的自定义名称），带上 `--input-modalities text,image` 再发一次即可声明，
  已有模型的其他设置不变。你写在 dsh 配置里的值始终优先。
- 模型列表由 dsh 直接向各服务商拉取，打开菜单时超过 10 分钟就重新拉取，厂商上新后可以直接选用。拉取失败时显示上次的列表和时间。
  出现新模型时，正在使用的模型不会自动更换。dsh 还没有登记的新模型由管理员首次选用，之后所有人都能选；
  dsh 暂时不支持的（例如 OpenRouter 上 dsh 不认识的模型）会撤回并说明。
- `/key set|remove|list`：引用名与状态读自 `$DSH_HOME/.credentials.yaml`；set 只打开安全密码表单，值由
  本地 bridge 直接写入；普通聊天和 `--api-key` 不消费值。provider 配置只保存 `apiKeyEnv` 引用，
  字面密钥不进入配置或聊天记录。
- **凭据引用必须关联**：`/key set <引用名>` 安全写入凭据文件；provider 要使用该密钥，其
  `apiKeyEnv` 必须引用同一名字（`/provider update <id> --api-key-env <引用名>` 或向导中填写）。
  引用名与 provider ID 相同且 provider 未设 `apiKeyEnv` 时，`/key set` 自动补关联；已存在的
  老配置在下次运行时也会自动补齐。
- **生效时机**：每轮运行前桥接把模型解析为「provider + model」路由。路由或 dsh 配置变化时，SDK 适配器为
  下一轮启动新的 dsh 进程，正在运行的任务在旧进程里跑完。命令执行失败会直接回复错误。

安全表单的数据仍需经过飞书/Lark 平台传输到本机 bridge；平台自身的审计、传输日志与保留策略不受
本项目控制，因此只应在受信私聊中操作。本项目保证该值不成为普通会话消息，并且 bridge 不把它送入
云端 LLM、prompt、session、任务账本、归档、结构化日志、诊断包、确认卡或回复。

除 `/model use`、`/model reset`、`/model`、`/providers`、`/key list` 外，其余写操作均需管理员
（`/invite admin <open_id>` 设置）。密钥值永不回显；在群聊中粘贴密钥会对群成员可见，建议仅在
私聊使用，或优先用 `--api-key-env` 引用环境变量 / 在 dsh Web 页面录入。

### 任务执行模式

- `/mode` 打开 Card JSON 2.0 双语选择器；也可用 `/mode quick|balanced|deep`，`/effort` 等价。
- 卡片上的名称是快速、均衡、深入：`quick` 直接回答并只做必要检查；`balanced` 兼顾速度与可靠性（默认）；`deep` 充分调查并验证假设与结果。
- 选择按 scope 原子持久化到 `execution-modes.json`（0600），重启保留，控制台「设置」展示当前值。
- run 创建时固化模式，切换只影响下一轮；正在运行的任务、会话、工具权限与计划门禁均不改变。

### 多角色 Agent

- `/role save <id> <name> --persona <文案>` 定义角色；`--model` 指定角色模型偏好，`--tools`
  给出工具指引（逗号分隔），`--rules` 给出角色规则（等价于角色级 AGENTS.md）。
- `/role set <id>` 把角色绑定到当前 scope，`/role clear` 解除；`/status` 会显示当前角色。
- 角色定义持久化在 `~/.dsh-lark/profiles/<profile>/roles.json`（0600），重启后绑定仍然生效。
- 模型优先级：每会话 `/model use` > 角色 `--model` > profile 偏好 > dsh 默认模型 > 环境默认。
- 角色 save / remove 仅管理员可执行；set / clear 任意被邀请用户可执行。

### 多机器人实例与 @ 交接

```bash
npx dsh-lark-bot@latest bot add reviewer --model gateway/review-model
npx dsh-lark-bot@latest bot list
npx dsh-lark-bot@latest bot status reviewer
npx dsh-lark-bot@latest bot remove reviewer
```

- `bot add` 为实例创建独立 bridge/dsh profile、`~/.dsh-lark/bots/<name>/dsh` DSH_HOME、
  PersonalAgent 凭据与 OS 用户服务；可扫码，或同时传 `--app-id` / `--app-secret`。执行 add 时设置的
  `DEEPSEEK_API_KEY` 只进入该实例 service；自定义 provider secret 可在启动后用 `/key set` 写入
  独立 `.credentials.yaml`，模型目录和 provider 设置也位于该 DSH_HOME。
- 同群 peer 只有在 bot 类型事件、真实 @ 当前 bot、sender `open_id` 已登记且启用时才能交接；
  `DSH_LARK_BOT_HANDOFF_MAX` 控制连续 bot 回合上限（默认 6、最小 2），任意新鲜真人消息重置。
- `fleet.json` 与 `handoffs.json` 只保存身份/profile/计数元数据，不保存 App Secret；交接内容、卡片
  与回复仍对共享群成员可见。member 隔离下的 bot 交接使用 group/topic scope。
- `bot remove` 删除实例飞书配置凭据、独立 `.credentials.yaml`、服务 env 与系统入口，但保留
  profile 下会话、工作树、归档，以及 DSH_HOME 中不含字面密钥的 provider 设置/runtime session；
  彻底删除须由用户备份后手工清理。
  `default` 主机器人不能由 `bot remove` 删除，需使用标准 service/plugin 生命周期命令。
  默认 guardian 只救援其配置的主实例；额外实例由各自 service 保活。
- 升级按 dsh profile 执行；有多个实例时逐个运行
  `npx dsh-lark-bot@latest upgrade --profile <实例的-dsh-profile> --yes [--restart]`。

### 出站 @ 提及与跨会话通知

- 出站契约支持 `mentions`（`userId` + 可选 `name`），桥接层自动把 `<at>` 提及标记拼入消息体。
- `/notify <scope|chatId> <text>`：管理员向其他已注册会话推送消息；`/notify list` 查看
  bridge 已知的 scope（`<profile>/scopes.json` 持久化 chat/thread 与最近入站 messageId；后者也作为
  topic 问答卡的 reply anchor，重启不丢）。
- agent 侧工具 `lark_notify`：SDK runtime 自动装配；参数 `text`、`scope`（目标会话，
  缺省当前会话）、`chat_id`（直连兜底）、`mention_user_ids`（@ 提及的 open_id 列表）。
  runtime 子进程通过 `http://127.0.0.1:<随机端口>/notify` + 每启动随机 token 回调 bridge，
  不暴露公网。
- `/notifications on [current|scope|chatId] [events=completed,failed,approval,urgent] [mentions=self,ou_x|none] [sinks=channelId1,channelId2] [remind=10]`
  显式开启当前 scope 的主动提醒；默认事件全选、@ 操作者、审批等待 10 分钟提醒一次。普通用户只能
  使用当前会话，管理员可选已登记的跨会话目标；`show` 查看，`off` 关闭。偏好以 0600 原子持久化，
  通知失败只记日志，不改变任务终态。
- **通知转发到其他 IM（纯通知，issue #113）**：把完成 / 失败 / 审批与突发 / 故障通知，作为飞书
  之外的**额外出站投递目标**。先由管理员配置渠道：
  - `/channels list`：查看已配置渠道（不显示凭据）。
  - `/channels add --qr <wechat|qq> [--id <id>] [--label <label>]`：**扫码即建**。
    bot 在飞书会话里发一张二维码**图片**，用户用对应 IM App 扫码即完成绑定；超时/失败自动回退到手动
    填写（见下）。支持：`wechat`（iLink，个人微信）、`qq`（QQ 开放平台 Bot）、`telegram`
    （deep-link 扫码开聊）；另有 `wecom`（企业微信群机器人 webhook）。
  - `/channels add <telegram|wecom|wechat|qq> <label> [--id <id>] --destination <目标> --secret <密钥>`：
    手动添加一个出站渠道。`telegram` 的 `--destination` 是目标 chat_id / `@handle`，`--secret` 是 Bot
    token；`wecom` 的 `--destination` 是群机器人 webhook key（与 `--secret` 相同）；`wechat` 的
    `--destination` 是 `<to_user_id>|<context_token>`，`--secret` 是 iLink Bot token；`qq` 的
    `--destination` 是目标群 `openid`，`--secret` 是 `<app_id>:<client_secret>`。凭据写入
    `<profile>/notification-channels.json`（0600），只被 bridge 读取，命令回显一律只显示
    打码值。
  - `/channels accept <type> <id> <label> <destination> <secret>`：扫码超时后手动补录一个渠道。
  - `/channels show <id>` / `enable <id>` / `disable <id>` / `remove <id>`。
  - 在 `/notifications on … sinks=<id1,id2>` 里把某 channel 加入 scope 的通知目标；也可
    `events=…,urgent` 让 scope 接收突发 / 故障级飞书提醒。
  - `/channels list` 列出已配置的渠道。未配置任何渠道时行为与现状完全一致；这些渠道只推送、
    **不做任何入站交互**（命令、卡片、问答、审批、文件）。
- `/replies set merge=5 batch=3 interval=10 dedupe=60`：当前 scope 的最终回答在 5 秒内合并，每条最多
  3 个任务，两批至少间隔 10 秒；超出部分继续排队。60 秒内同一发送者、同 workspace 的高度近似任务
  在入队前被明确提示并跳过。取值范围：merge 0–300、batch 1–20、interval 与 dedupe 0–3600。默认即时逐条回复。
  `/replies busy steer|queue|interrupt` 设置任务进行中的消息如何处理，见 §5。查看对所有成员开放，修改限 profile 管理员或
  当前群的群主 / 群管理员；策略 0600 持久化，`/replies` 查看当前值。
- agent 侧工具 `lark_send_file`：SDK runtime 与 dsh 宿主自动装配；参数 `path` 与可选
  `file_name`。文件总是发回当前 native session 对应的原聊天 / 话题，不能指定其他目标。bridge
  仅允许当前 workspace、当前会话的实际执行目录、当前 scope 归档目录与实例日志目录；
  校验 realpath、拒绝目录 / symlink 越界与不安全文件名，默认单文件上限 20 MiB。
- 找你的消息都能单独看懂：审批、提问、计划、改设置、填密钥的卡片，以及做完、出错、等待审批的提醒，都写明是哪个项目、
  在做什么、要你决定什么。项目和你的原话由机器人填，原因和摘要由 agent 写，缺了工具不会发出。
- agent 侧工具 `lark_ask_user`（问答卡）：agent 需要你拍板、确认或补充信息时，向当前会话弹单选 / 多选 /
  自由文本问答卡并等待。卡上写明项目、正在做的事和为什么要问。可以提交卡片，也可以直接打字作答（不必引用卡片，选项外的补充也接受）；同时有多张
  问答卡时，直接打字回答最新一张，引用某张卡回复则精确回答那一张。等待期间暂停所属任务的空闲超时。
  dsh 自带的提问也走同样的卡片。与 `/ask`（你主动发结构化问题）方向相反。
- agent 侧工具 `lark_settings` 与 `lark_configure`（agent 自己改设置）：前者读取当前会话与全局的全部设置、可选的模型 /
  角色 / 项目和命令用法；后者按顺序执行一条或多条上表命令，除 `/stop`、`/ask` 外都可用。你直接说要改什么即可，
  agent 判断任务需要时也会主动提出。
  - 是否先问你，由会话的权限策略决定：`ask` 每次修改都发「Agent 想改设置」卡片，点「同意」或「不同意」；`allow`
    直接改，但 `/permission`、`/invite`、`/providers`、`/key`、`/secret`、`/channels` 的修改仍要你同意；`bypass`
    一律直接执行；`deny` 一律拒绝。查看类命令都不需要同意。
  - 仅管理员可用的命令仍然只认管理员：点了同意就看点的人；自动执行时看这一轮里说过话的所有人，有一个不是管理员就不执行。
  - 模型从任务的下一步起更换；权限、空闲超时立即生效；任务强度和角色在本轮剩余部分生效。`/new`
    等本轮结束再执行，排在它们后面的命令一起等；中途停止任务则不再执行。
  - `/key set` 与 `/secret set` 只会弹出安全表单，值由你填写，agent 看不到。
- agent 侧工具 `lark_start_task`（另开一件事）：在群里说「另开一个，查一下登录报错」，或在私聊里说「让 shop 查一下登录报错」，
  agent 就在那个项目的群里新开一个话题并 @ 你，由另一个会话去做，进展和结果都留在话题里，当前会话照常继续。
  同一个群里新开的话题沿用发起会话的权限策略；派到别的群时，取发起会话和目标群中更严的一个。
  你要在目标群里，机器人也要能在那个群工作，否则不会派出。派出去的任务自己不能再往外派，除非你在那个话题里又说了话。
- 继承 dsh 插件：agent 运行在自动生成的 `dsh-lark-sdk` profile。你在其他 dsh profile（例如 `web`）安装的插件、对它们的
  配置，以及 `mcp-manager` 里的 MCP 服务器都会带进来；安装、升级、卸载或改配置后，下一条消息起生效。
  `dsh-lark-bot doctor` 的 `plugin:` 行列出每个插件是否载入，没载入时附 dsh 给出的原因。安全模式不带这些插件。
- agent 侧工具 `lark_request_plan_approval`（计划门禁）：较大或高风险动作前先发完整计划，再用一张带项目和计划摘要的卡片等待批准、
  「开始做，这轮不再问」或修改意见。直接打字同样有效：「可以」「批准」「同意」「好」「开始」「执行」「ok」「yes」等
  算批准，其他文字算修改意见。门禁没有固定截止时间，停止任务时一并取消。

### 安全网守护 · Safety-net guardian

任一第三方 dsh 插件报错都可能让整个 profile 启动失败，桥接引擎随 dsh 一起下线。为保留最坏情况下的救援通道，
`setup` 默认安装一个**独立于 dsh 进程**的最小「安全网守护」：

```bash
# 随 setup 默认安装（无需额外参数）；已安装后也可单独安装 / 重装：
npx dsh-lark-bot@latest guardian install --dsh-profile dsh-lark

# 状态 / 卸载
npx dsh-lark-bot@latest guardian status
npx dsh-lark-bot@latest guardian uninstall
```

`guardian status` 只在能够唯一证明常驻 `guardian run` 进程身份时显示其 PID：Linux / macOS
在服务 PID 可用时与 systemd / launchd 报告交叉验证，Windows 校验 CIM 中的完整命令行。无法证明、候选歧义或
候选已经退出时显示“未发现”；状态查询进程自身永远不会被当作守护进程。

工作方式：

- 桥接引擎启动后每 5 秒向 `~/.dsh-lark/profiles/<profile>/guardian/heartbeat.json` 写入心跳。
- 守护（`DSH_LARK_GUARDIAN_POLL_MS=2000` 轮询）在心跳新鲜或存在 `dsh --profile <name>`
  进程时判定 dsh 在线，保持静默、不占用飞书通道（同 app 飞书长连接仅允许单连接）。
- 曾观察到 dsh 在线且心跳过期 / 无进程（`DSH_LARK_GUARDIAN_STALE_MS=15000`）后，守护接管
  飞书通道；只有管理员（无管理员时回退白名单用户）能触发控制命令。
- `/safemode` 进入仅核心安全模式：优先使用 `$DSH_HOME/profiles/dsh-lark-safe-sdk`（官方 `dsh-base` +
  `dsh-sdk-app`，不加载第三方插件、不挂载 bridge 回调工具），呈现方式与正常模式一致，支持原生会话续接；
  不可用时回退 `$DSH_HOME/profiles/<dsh-profile>-safe`（`dsh-base` + `dsh-headless`），历史上下文自动拼接
  （每 scope 上限 30 条）。任务结束、出错、超时都有明确提示；单任务空闲超时默认 10 分钟
  （`DSH_LARK_GUARDIAN_SAFE_TIMEOUT_MS`，持续无活动才终止）。
- `/safemode plugins` 执行 `dsh plugin --profile <name> list` 展示插件清单。
- `/safemode stop`（或卡片 ⏹ 按钮）终止当前安全模式任务；同一会话同时只允许一个任务，
  忙碌时新消息会立即收到“仍在处理中”回执。
- `/safemode exit` 优先通过已安装的正常引擎 service 重启完整 profile，仅未安装 service 时才
  detached 启动；若 `service stop/uninstall` 的期望停止状态阻止重启，则留在安全模式并明确提示。
  成功启动后短暂延迟、断开飞书连接并交还通道；用户已有会话 / 工作区数据不受影响。
- dsh 重新在线（手动启动或退出安全模式）时，守护自动回归静默。

停止守护：在服务单元环境或启动命令中设 `DSH_LARK_GUARDIAN_DISABLED=1`，或
`npx dsh-lark-bot@latest guardian uninstall`。

## 5. 会话与工作区 · Sessions & workspaces

### 回复如何呈现

- agent 写的每段文字是一条普通消息，写完即发。两段文字之间的工具调用折叠进一张持续更新的过程卡；
  发出下一段文字后，后续工具进入新卡，聊天顺序就是工作顺序。
- 过程卡在首次调用工具或静默 2.5 秒后出现，纯文字的快速回答没有卡片。任务进行中，标题就是当前动作和耗时；
  结束后变成步数和耗时。点开标题可看每一步，下方是正在写的回复预览和「停止」按钮。超过 1 分钟没有新动静或模型
  正在重试时才多一行提醒。单卡满 40 步或约 22 KB 时续新卡。
- `/density` 控制卡片内容：`compact` 只有工具名，`standard`（默认）加关键参数，报错步骤附输出；`detailed`
  每步附输出摘要。参数与输出会先脱敏再截断；模型的思考原文不显示。
- 审批卡、通知、命令回复等出现在过程卡下方后，下一步会另开新卡，最新进度始终在会话底部。
- 任务结束但没有文字时，发「已完成，这一轮没有文字回复」；停止、失败、空闲超时、达到输出上限都有对应提示。
- dsh 在后台任务或子代理完成后自行继续时，结果同样发到原会话。

### 任务进行中发消息

同一工作区有任务在跑时，新消息的默认处理是**插话**：在当前任务的下一个模型步骤之前交给 agent，不打断正在
执行的工具。用 `/replies busy` 或控制台设置页切换：

| 模式 | 行为 |
| --- | --- |
| `steer`（默认） | 插入当前任务 |
| `queue` | 作为新任务并行或排队 |
| `interrupt` | 停止当前任务，再处理这条消息 |

任务在消息插入前就结束时，这条消息作为新任务执行。

你的消息上会出现表情回执：`OneSecond` 等待，`Typing` 处理中（结束后移除），`Get` 已读入当前任务。

### 计划门禁与逐操作审批

- 修改文件、运行脚本等较大或高风险动作先发完整计划，再等待你批准。「开始做」放行随后一次高风险调用，
  「开始做，这轮不再问」放行本轮剩余调用。未批准时写入、删除、移动、非只读命令与 `run_code` 被拒绝。
- 计划获批后，`ask` 策略下每个高风险调用仍弹「允许 / 拒绝」卡。拒绝不会终止任务，agent 会改用其他
  做法。卡片里的命令、参数和理由对群成员可见，敏感操作请改用私聊。审批卡上的「这个会话以后都不问」把当前会话切到
  `bypass`，需管理员。
- 计划、审批、提问卡处理后原地变为结果。策略说明见 §6。
- 可信环境可设 `DSH_LARK_PLAN_GATE=off` 只关闭计划门禁。受管服务在 `service install|start|restart` 时重新
  快照环境，例如 `DSH_LARK_PLAN_GATE=off dsh-lark-bot service restart --profile dsh-lark`；Windows
  PowerShell 先执行 `$env:DSH_LARK_PLAN_GATE = "off"` 再 restart。
- `date`、`id`、`pwd`、`uname`、`whoami` 与仓库内只读 Git 命令无需计划和审批；读取文件内容、枚举路径、外部
  路径、串联、重定向和未知参数都按高风险处理。

### 项目群

- 发 `/open <项目名或目录>`，或在控制台点「打开项目」。项目还没有群时，机器人建一个以项目命名的群并把你拉进去；已有群时
  直接给出入口。直接说「打开 shop」也可以，agent 会替你执行。
- 能认的写法：用过的项目名、完整路径、`~/` 开头的路径，以及和用过的项目放在同一层的文件夹名。多个目录同名时让你选。
- 一个群永久对应一个项目。换项目就换一个群，原来的任务继续跑。群解散后再次打开会建新群。
- 群里直接说话，不用 @。只有 @ 了别人而没 @ 机器人的消息会被忽略。群主聊天是一个会话，每个话题是另一个独立会话。
- 旧版本创建的应用缺少读取群消息的权限：项目群第一条消息里有「开启免 @」按钮，在打开的页面里确认即可，马上生效。
  没开之前在群里 @ 机器人也能用。
- 设置了群白名单时，只有管理员能打开新项目，新群会自动加入白名单。
- 不属于任何项目的群仍要 @ 机器人。以前在私聊或群里用 `/cd` 选过的目录和会话保留，继续在原处使用。

### 私聊里的总台

- 在和机器人的私聊里发「菜单」，看到的是你参与的所有项目：等你处理的排最前，然后是进行中、出错和做完的，点一行进入那个群。
  没有动静的项目不列出，从「打开项目」进。做完或出错的结果保留 12 小时，重启机器人后清空。
- 状态变化时卡片原地更新。再发一次「菜单」，新卡出现在最下面，旧卡撤回。
- 你参与的项目，指你打开的，或你在群里说过话的。
- 项目群里有审批、计划或提问等你处理时，这个群会临时置顶，处理完落回。旧应用用「开启免 @」一并补上这项权限。

### 会话与工作区
- 私聊始终独立；群聊默认按话题隔离 scope。管理员可用 `/isolation group|topic|member` 改为
  整群共享、话题独立或成员独立；切换只影响后续消息路由，旧 scope 数据与已经发出的停止 / 审批 /
  问答卡继续绑定原 scope，`/stop` 也覆盖操作者可达的旧 scope。成员任务卡显示入队时固化的 owner。
  注意：成员模式只隔离 agent 上下文，不隐藏共享群里的输入、进度卡或回复；这些内容仍对群成员可见。
- 每个 scope + workspace 默认保存最近 40 条对话（`/retention` 调整，`DSH_LARK_RETENTION_MSGS` 配置默认值）。
- `sessions.json` 按 `scope + workspace cwd` 保存独立 native session、transcript 与指标。
  `/new` / `/reset` 只清空当前会话。
- 同一 scope 默认允许 2 个任务并行（`/concurrency` 或 `DSH_LARK_SCOPE_CONCURRENCY` 调整，
  1 为严格串行）；并行任务各用独立 dsh session。卡片「停止」只终止对应任务，`/stop` 终止当前 scope 内全部
  任务，不影响其他群。同一工作区的后续消息默认插话，因此并行主要出现在 `queue` 模式。
- bridge 或 dsh 重启、任务停止、模型切换后仍续接原 dsh 会话；dsh 拒绝续接时会提示，并带着聊天
  记录开新会话。
- `/status` 只放一眼想知道的事：标题是空闲、几个任务进行中，或有几个审批 / 提问 / 计划在等你；下面是项目目录
  （主目录写成 `~`，Git 仓库带当前分支）、provider 与模型、上下文已用百分比。排队消息、非默认权限和绑定的角色
  有才显示。统计只算当前 workspace；上下文没有真实用量时不显示，不估算，切换模型后重新统计。点「刷新」原位更新。
  会话 ID、任务 ID 等排障信息在 `/doctor` 诊断包里，版本用 `/version` 查看。
- `/doctor` 是无终端排障入口：只允许管理员，内存生成后直接上传，不落临时文件。报告含版本、
  平台、非敏感配置计数、当前 workspace 的运行/pending/job 摘要、服务状态与当前 bridge 进程内
  有界结构化事件（不读取共享 dsh 宿主 stdout）；
  不含消息正文/transcript/凭据，并再次脱敏已知敏感值与主目录。群文件对成员可见，优先私聊使用。
- 普通 agent 消息先原子写入 `jobs.json` 再排队。重启自动恢复 queued；running 转为 interrupted，
  保留最后阶段但不自动重复可能已有副作用的工具。`/jobs show` 对账后可用 `/jobs retry` 显式重跑；
  中断通知写明项目和你的原话，发「继续」接着做；`/status` 显示排队条数。仅已被 bridge 接收并成功落盘的事件受此保证，
  WebSocket 断开期间平台未投递的事件无法恢复。执行前 running receipt 落盘失败时不会启动任务，
  并明确落 failed 或保留 queued；中断通知持久化并在投递失败后跨启动重试。
- 超出保留窗口的消息自动归档到 `~/.dsh-lark/profiles/<profile>/archives/`：每条归档同时写
  Markdown 转写与 JSONL 原始数据，归档目录初始化为独立 Git 仓库，每次归档 / 清理单独 commit，
  可审计、可回放；`/archive [note]` 可随时手动导出完整会话并把两种格式直接上传到当前聊天，
  上传失败不删除本地归档，可用 `/archive send <id>` 重试；管理员可追加 `[scope|chatId]` 转发到
  `ScopeDirectory` 已登记会话。归档来源仍只从当前 scope + workspace 选择，避免跨会话读取。
- 保留策略：每个 scope + workspace 最多保留 `DSH_LARK_ARCHIVE_MAX`（默认 50）条归档、超过
  `DSH_LARK_ARCHIVE_MAX_AGE_DAYS`（默认 90 天）的归档会被自动清理，`/archive clean` 只清当前 workspace。
- 同一项目的所有会话都直接在项目目录里工作，改动马上能在本机看到。需要隔离时直接告诉 agent「单独开一个 worktree 做」。
  v0.23 及以前自动建的 worktree 仍归原来的会话使用，里面的改动不会丢。

## 6. 权限 · Permissions

### 谁能用

- 首次扫码创建者自动写入白名单并成为管理员。
- `/invite user <open_id>` 允许用户私聊，`/invite group <chat_id>` 允许群聊，`/invite admin <open_id>` 设为管理员。
- 白名单非空时，消息、卡片按钮和机器人菜单都校验白名单。
- 管理员才能执行 `/model default`、`/model add|remove`、`/provider add|update|remove`、`/key set|remove`、
  `/permission` 设置等写操作。

### agent 能做什么

`/permission` 查看或设置策略，设置需管理员：

| 策略 | 计划确认 | 逐操作审批 | dsh 文件沙箱 |
| --- | --- | --- | --- |
| `ask`（默认） | 需要 | 高风险操作弹卡 | 生效 |
| `allow` | 需要 | 自动通过 | 生效 |
| `deny` | 工具调用一律拒绝 | 工具调用一律拒绝 | 生效 |
| `bypass` | 跳过 | 跳过 | 解除 |

- `/permission bypass` 只改当前会话；`/permission bypass global` 改所有没有单独设置的会话；
  `/permission default` 让当前会话重新跟随全局。member 隔离下管理员可在末尾写同一聊天内的 scope。
- 优先级：会话设置 > 全局设置 > `DSH_LARK_PERMISSION_DEFAULT` 或 dsh Web 的默认权限 > `ask`。
- 改动对运行中的任务立即生效：切到 `allow` / `bypass` 时放行等待中的审批，`bypass` 同时批准等待中的计划并解除
  沙箱。
- 设置保存在 `<profile>/permission-policies.json`（0600），`/permission` 显示当前值；不是「每次询问」时 `/status` 也会显示。
- `bypass` 下 agent 可以改动本机任何文件、执行任何命令，只在你信任全部会话成员时使用。

### 飞书应用权限

| 权限 / 事件 | 用途 | 缺少时 |
| --- | --- | --- |
| `card.action.trigger` 回调 | 所有卡片按钮；扫码向导会自动申请 | 按钮无响应 |
| `im:message.reactions:write_only` | 表情回执 | 没有回执 |
| `application:app_slash_command:read` / `:write` | 注册 `/` 面板 | 没有 `/` 面板 |
| `application.bot.menu_v6` 事件 | 机器人菜单 | 菜单点击无响应 |
| `im:datasync.feed_card.time_sensitive:write` | 等你处理的项目群临时置顶；扫码向导会自动申请 | 不置顶 |
| `im:chat.members:read` | 核对项目群成员，离群的人不再看到该项目；扫码向导会自动申请 | 按已知成员显示 |
| `im:message.group_msg` | 项目群里不用 @；扫码向导会自动申请，旧应用点项目群里的「开启免 @」补上 | 群里要 @ 机器人 |

在开发者后台修改权限或事件后，需要创建版本并发布才生效。

## 7. 诊断与排障 · Diagnostics

```bash
npx dsh-lark-bot@latest doctor
```

会检查：

- profile 是否可读
- 访问白名单用户数 / 群聊数
- 工作目录是否存在
- dsh SDK runtime 是否真实可用

桥接引擎日志：前台以 JSON Lines 输出到 stderr；后台服务写入
`profiles/<profile>/logs/service.log`，用 `service logs -f` 查看。
守护状态可用 `npx dsh-lark-bot@latest guardian status` 查看；服务未运行时先检查该日志再运行 `doctor`。

## 8. 卸载 · Uninstall

```bash
npx dsh-lark-bot@latest guardian uninstall        # 仅安装过安全网守护时需要
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

卸载后 profile 不再加载插件；本地状态（配置 / 会话 / 归档 / 角色 / 守护状态）保留在
`~/.dsh-lark`，如需彻底清除请先备份再删除该目录。

## 9. 环境变量 · Environment

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_LARK_HOME` | `~/.dsh-lark` | 本地状态根目录 |
| `DSH_LARK_PROFILE` | `default` | bridge 状态 profile；多实例 service 自动写入 |
| `DSH_LARK_DSH_PROFILE` | `dsh-lark` | 当前实例关联的 dsh profile；多实例 service 自动写入 |
| `DSH_LARK_APP_ID` | 未设置 | 飞书 / Lark 应用 App ID；设置后跳过扫码 |
| `DSH_LARK_APP_SECRET` | 未设置 | 应用密钥，与 App ID 成对设置 |
| `DSH_LARK_TENANT` | `feishu` | `feishu` 或 `lark` |
| `DSH_LARK_WORKSPACE` | 未设置 | 新会话默认工作目录 |
| `DSH_LARK_DSH_COMMAND` | 自动发现 | dsh 启动命令 |
| `DSH_LARK_DSH_ARGS` | 自动发现 | dsh 启动参数 |
| `DSH_LARK_PROVIDER` | 未设置 | 模型 provider；可由对象形式的 dsh 默认模型提供 |
| `DSH_LARK_MODEL` | 未设置 | 默认模型；可由 dsh `agent-default-model` 提供 |
| `DSH_LARK_MODEL_CATALOG_URL` | `https://models.dev/api.json` | 判断模型能否看图的公开目录，可换成兼容镜像 |
| `DSH_LARK_MAX_TOKENS` | 未设置 | SDK agent 输出 token 上限 |
| `DSH_LARK_PLAN_GATE` | `strict` | 设 `off` 只关闭计划门禁，逐操作审批仍生效；受管服务需在该环境下 restart |
| `DSH_LARK_PERMISSION_DEFAULT` | `ask` | 没有单独设置的会话使用的权限策略：`ask` / `allow` / `deny` / `bypass` |
| `DSH_LARK_REPLY_LANG` | 按租户 | 纯文本消息的初始语言：`zh` / `en` / `bilingual`；`/language` 设置后以其为准 |
| `DSH_LARK_GROUP_NO_AT` | `false` | 不属于任何项目的群也免 @，只对用户白名单里的人生效；需要 `im:message.group_msg` |
| `DSH_LARK_ACCESS_DEFAULT_DENY` | `false` | 无白名单时拒绝私聊 |
| `DSH_LARK_EVENT_FRESHNESS_MS` | `600000` | 过期消息拒绝窗口 |
| `DSH_LARK_RUN_TIMEOUT_MS` | `300000` | 单次运行空闲超时（持续无活动事件才终止） |
| `DSH_LARK_STOP_GRACE_MS` | `5000` | 优雅退出宽限期 |
| `DSH_LARK_SCOPE_CONCURRENCY` | `2` | 每个 scope 的并行任务数（1=严格串行） |
| `DSH_LARK_NOTIFICATION_DEFAULT` | `off` | 未设置 scope 覆盖时的提醒默认值：`off` / `completed` / `all` |
| `DSH_LARK_BOT_HANDOFF_MAX` | `6` | 同 chat 连续可信 bot @ 交接上限（最小 2；真人消息重置） |
| `DSH_LARK_RETENTION_MSGS` | `40` | 每个 scope + workspace 保留的消息条数（0=全部保留） |
| `DSH_LARK_ARCHIVE_MAX` | `50` | 每个 scope + workspace 最多保留的归档数（0=不清理） |
| `DSH_LARK_ARCHIVE_MAX_AGE_DAYS` | `90` | 归档最大保留天数（0=不清理） |
| `DSH_LARK_DISABLED` | 未设置 | `1` 时保持桥接引擎停止（插件仍加载） |
| `DSH_LARK_HEARTBEAT_MS` | `5000` | 桥接引擎心跳写入间隔（守护存活信号） |
| `DSH_LARK_GUARDIAN_DISABLED` | `false` | `1` 时安全网守护进程保持停止 |
| `DSH_LARK_GUARDIAN_PROFILE` | `dsh-lark` | 守护监视 / 重启的 dsh profile |
| `DSH_LARK_GUARDIAN_BRIDGE_PROFILE` | `default` | 提供飞书凭据与白名单的桥接状态 profile |
| `DSH_LARK_GUARDIAN_POLL_MS` | `2000` | 守护看门狗轮询间隔 |
| `DSH_LARK_GUARDIAN_STALE_MS` | `15000` | 心跳超时阈值（超时且无 dsh 进程则接管） |
| `DSH_LARK_GUARDIAN_ENGINE_DEAD_MS` | `120000` | dsh 进程存活但心跳持续超时该时长即判定引擎已死并接管 |
| `DSH_LARK_GUARDIAN_SAFE_ADAPTER` | `auto` | 安全模式引擎：`auto` 优先 SDK 流式、失败回退 headless；`sdk` 强制 SDK；`headless` 跳过预置 |
| `DSH_LARK_GUARDIAN_SAFE_TIMEOUT_MS` | `600000` | 安全模式单任务空闲超时（持续无活动事件才停止并出超时卡） |
| `DSH_LARK_GUARDIAN_CARD_DENSITY` | `detailed` | 安全模式任务卡片密度（compact / standard / detailed） |
| `DSH_LARK_CHANNEL_PING_TIMEOUT_SEC` | `30` | 通道活性看门狗：无入站帧判定死连接并强制重连的秒数（issue #108） |
| `DSH_LARK_CHANNEL_KEEPALIVE` | `true` | 是否启用应用层通道 keepalive 看门狗（探测 + 强制重连） |
| `DSH_LARK_CHANNEL_KEEPALIVE_MS` | `15000` | 应用层通道 keepalive 探测间隔（毫秒） |
| `DSH_LARK_CHANNEL_HEALTH_POLL_MS` | `5000` | 通道健康快照轮询间隔（毫秒） |
| `DSH_LARK_UPGRADE_CHECK` | `1` | 是否查询 npm 最新版本（`doctor`、`/version`、`/upgrade`、`/new`）；`0` 关闭 |
| `DSH_LARK_UPGRADE_CHECK_INTERVAL_MS` | `21600000` | 周期检查新版本的间隔（毫秒，0 关闭） |
| `DSH_LARK_UPGRADE_NOTIFY` | `false` | 发现新版本时向飞书推送通知；默认只记日志 |
| `DSH_LARK_UPGRADE_NOTIFY_CHAT` | 未设置 | 接收更新通知的 chat_id |
| `DSH_LARK_UPGRADE_REGISTRY` | 空 | 把版本查询与 `/upgrade` 下载固定到一个 npm registry；不设时使用 `~/.npmrc` 与官方源 |
| `DSH_LARK_UPGRADE_PROXY` | 安装时的 `HTTPS_PROXY` | `/upgrade` 下载时使用的 HTTP 代理 |
| `DSH_LARK_QQ_PORTAL_HOST` | `q.qq.com` | `/channels add --qr qq` 绑定时使用的主机 |
| `DSH_LARK_WECHAT_ILINK_URL` | `https://ilinkai.weixin.qq.com` | `/channels add --qr wechat` 绑定时使用的地址 |
| `DSH_LARK_SETUP_PACKAGE` | 未设置 | 仅开发用：`setup` 安装的包版本或本地 tgz |

`DSH_LARK_*_URL`（notify / ask / plan / approval / file / secret）与 `DSH_LARK_NOTIFY_TOKEN` 由 bridge 每次启动
生成，不要手工设置。

环境变量在启动 dsh profile 前导出即可（`DSH_LARK_*`、`DEEPSEEK_API_KEY` 等会随 dsh 进程传入
桥接引擎）。bridge 会先使用完整显式 provider/model；缺失时回退到 dsh 对象形式
`agent-default-model`，仍不完整则给出明确配置错误。受管 bridge/guardian service 在
install/start/restart 时把旧 service env 的受管键与当前 `DSH_LARK_*` 环境合并（当前 shell 显式值
优先），因此稀疏 shell 重启不会删除已有 route；修改值后仍需在新环境下执行 service restart 才会生效。
模型目录冷启动请求失败时，`agent-default-model` 指向的模型仍可使用；配置中没有出现的未知模型继续拒绝。
