# 升级 · Upgrade

> 前半部分是面向用户的版本迁移说明，后半部分是更新链路的架构（组件、路径、执行顺序与已知边界）。

## 从 0.23 升级到 0.24

`npx dsh-lark-bot@latest upgrade --profile <name> --yes --restart`，或由管理员在飞书发 `/upgrade`。所有数据保留。

- 一个项目一个群：用 `/open <项目名或目录>` 打开。`/cd` 是它的别名，不再改变当前会话的目录；`/ws` 和 `/newg` 已删除，
  保存过的名字可以直接 `/open <名字>`。以前的会话留在原处，目录不变。
- 项目群里不用 @。旧应用要补一次权限：点项目群第一条消息里的「开启免 @」。
- 新会话直接在项目目录里工作，不再自动建 Git worktree。已经建过的 worktree 继续归原会话使用。
- 只写在 `.dsh-lark/AGENTS.md` 里的项目规则以前会复制进 worktree，现在不再读取，请移到项目根目录的 `AGENTS.md`。
- `DSH_LARK_GROUP_POLL_MS` 已删除，可以从环境变量里去掉。

## 从 0.22 升级到 0.23

`npx dsh-lark-bot@latest upgrade --profile <name> --yes --restart`，或由管理员在飞书发 `/upgrade`。所有数据保留，没有需要手动处理的设置。

- 输入 `/` 时的指令列表在升级后的首次启动里补全，飞书客户端可能要过一会儿才刷新。

## 从 0.21 升级到 0.22

`npx dsh-lark-bot@latest upgrade --profile <name> --yes --restart`，所有数据保留，没有需要手动处理的设置。

- 飞书里的 agent 会带上你在其他 dsh profile 安装的插件和 MCP 服务器。不想带上某个插件时，在原 profile 里停用或卸载它。
- agent 可以自己改设置。默认权限 `ask` 下每次都先发卡片问你；`bypass` 会话里不再询问。
- `/model default` 改完立即生效，不用重启。

## 从 0.20 升级到 0.21

`npx dsh-lark-bot@latest upgrade --profile <name> --yes --restart`，配置、会话、归档、角色、权限和白名单保留。

**已删除**

- 运行方式选项（`DSH_LARK_ADAPTER` 与 dsh Web 里的 adapter 字段）：统一使用官方 SDK。旧设置会被忽略，可以删掉。
  `$DSH_HOME/profiles/dsh-lark-acp` 不再使用，可以删掉。
- `DSH_LARK_IMAGE_MAX_DIMENSION` 与可选依赖 `sharp`：图片原样交给 dsh 处理。
- `setup --guardian`：守护本来就默认安装，只保留 `--no-guardian`。
- v0.16.0 以前的会话文件不再迁移：启动时改名为 `sessions.json.v1.bak`，从空状态开始。那时创建的 worktree 留在原处。

**行为变化**

- 所有卡片一行只有一个按钮，次要信息折叠或移除；控制台首页只留常用操作，其余在「更多」里。
- 提示语言默认按租户：飞书中文，Lark 英文。需要中英并列时用 `/language set plain bilingual`。
- 升级前发出的旧卡片按钮可能失效，重新发「菜单」即可。

## 从 0.19 升级到 0.20

0.20 跟随 dsh 0.3。先升级 Node 与 dsh，再升级 bridge。

1. **Node.js**：升到 `^24.22.3 || >=26.13.1`。后台服务会记录 Node 所在路径，换 Node 后要重装服务
   （第 4 步的 `service install`）。
2. **dsh**：按你原来的安装方式升到 `0.3.0-rc.4`（接受 `>=0.3.0-rc.1 <0.4.0`）。dsh 仍是预发布版本。
   dsh 0.3 不再使用 `settings.yaml`，配置在 `$DSH_HOME/profiles/<name>/cordis.patch.yml` 与
   `$DSH_HOME/cordis.patch.yml`。在 dsh 导入旧文件之前，bridge 会只读地沿用其中的模型配置；新的改动只写新位置。
   旧的扁平 `.credentials.yaml` 在下一次写入时转成 version 1 格式。
3. **bridge**：`npx dsh-lark-bot@latest upgrade --profile <name> --yes --restart`。两个 runtime profile 会自动按新格式
   重写，会话、归档、角色、权限和白名单保留。
4. 装过后台服务的，执行 `dsh-lark-bot service install --profile <name>`；最后运行 `dsh-lark-bot doctor`。

**已删除**

- `web` 适配器、Web 会话投影与 `/session` 命令：dsh 0.3 不再提供它们依赖的 Web 事件流。`DSH_LARK_ADAPTER=web`
  等同 `sdk`，并记一条日志。
- 环境变量 `DSH_LARK_WEB_URL`、`DSH_LARK_WEB_PUSH`、`DSH_LARK_SESSION_*`：不再读取，可以删掉。
- 包导出 `dsh-lark-bot/invariant`。

**行为变化**

| 方面 | 0.19 | 0.20 |
| :--- | :--- | :--- |
| 任务进行中的消息 | 并行或排队 | 默认插入当前任务；`/replies busy queue` 恢复排队 |
| 过程展示 | 一张贯穿全程的过程卡 | 文字是普通气泡，两段文字之间的工具折叠成一张卡 |
| 权限 | 按会话 `ask / allow / deny` | 增加 `bypass` 与全局设置，对运行中的任务立即生效 |
| 提问与计划 | 提交卡片或引用卡片回复 | 直接打字也算作答，「可以」「批准」算批准 |
| 处理后的卡片 | 撤回并另发确认 | 原地变为结果 |
| 停止任务 | 关闭该任务的 dsh 进程 | 只取消这一轮，会话可继续 |
| 重启后的会话 | 新会话加聊天记录 | 续接原 dsh 会话 |

**需要补的飞书权限**（都可选，已有应用在开发者后台添加后重新发布）

| 权限 / 事件 | 用途 |
| :--- | :--- |
| `im:message.reactions:write_only` | 消息上的表情回执 |
| `application:app_slash_command:read`、`application:app_slash_command:write` | 自动注册 `/` 面板 |
| `application.bot.menu_v6` 事件 | 机器人菜单，配置步骤见 [`MANUAL.md`](MANUAL.md)「控制台与机器人菜单」 |

**回滚**：`dsh-lark-bot upgrade --rollback` 只回滚 bridge。0.19 不支持 dsh 0.3，需要同时把 dsh 换回 0.19 对应的
版本。

## 1. 更新链路的目标 · Goals

- 任何安装形态（含 v0.7.0 前的遗留形态、旧版本、`npx` 引导）都能可靠、可回滚地升级到最新；
- 升级不丢配置 / 会话 / 凭据；运行中实例不被无提示打断（或提供明确、可接受的生效路径）；
- 版本信息处处一致：profile 包 / runtime profile 链接 / guardian 服务单元 / npm / 兼容矩阵。

## 2. 组件与路径总览 · Components

| 组件 Component | 路径 Path | 说明 Notes |
| :--- | :--- | :--- |
| 包本体 Package | `~/.dsh/profiles/<profile>/node_modules/dsh-lark-bot` | pnpm 安装（vendor tgz 或 npm），`dsh plugin add <name>@<version>` 更新 |
| runtime profile | `$DSH_HOME/profiles/dsh-lark-sdk` | 由 `src/adapters/dsh/managed-profile.ts` 生成，只链接本包，其余组件来自已安装的 dsh；bridge 每次启动 SDK 进程前核对并按需重写 |
| guardian 服务单元 | `~/.config/systemd/user/dsh-lark-guardian.service`（Linux）等 | ExecStart 指向稳定 CLI 入口，PATH 不含 update worker / package-bin 临时目录（见 §5） |
| 正常引擎服务 | `~/.dsh-lark/service/<profile>.json|env|intent.json` + OS 用户服务 | 可选；稳定 CLI runner 启动同一 dsh profile；env 在 POSIX 为 0600、Windows 为 owner-only ACL；intent 记录显式 stop/uninstall |
| dsh profile 进程 | `dsh --profile <name>` | 桥接引擎在进程内运行；换包后需重启才加载新代码 |
| 桥接心跳 | `~/.dsh-lark/profiles/<bridge>/guardian/heartbeat.json` | guardian 判定 dsh 在线状态的依据 |
| 升级状态 | `~/.dsh-lark/upgrade-state.json` | `--rollback` 的版本快照 |
| 飞书内升级交接 | `~/.dsh-lark/profiles/<bridge>/guardian/update.json` | 0600；精确目标版本、原 chat/thread 路由、执行终态与一次性回执 |
| 多机器人 fleet | `~/.dsh-lark/fleet.json` | 每个实例指向独立 dsh profile 与 `bots/<name>/dsh` DSH_HOME；升级状态与重启仍按 profile 管理 |
| 兼容矩阵 | `docs/COMPATIBILITY.md` | 版本 pin 与上游一致性的单一事实来源 |
| 会话/worktree/archive | `<bridge-profile>/sessions.json` + `worktrees/` + `archives/` | 升级不改动；v0.16.0 以前格式的会话文件改名为 `sessions.json.v1.bak` |


## 3. 版本探测 · Version probing（#14 修复后的语义）

- `fetchNpmLatestVersion`（`src/upgrade/versions.ts`）：**最多 3 次尝试 + 退避重试**，每次依次
  使用 `application/vnd.npm.install-v1+json` → `application/json` 两个 Accept 头；
  404 视为“包不存在”不重试；官方源连不上时改问 `npm view`，沿用用户的 npm 镜像与代理；
  `DSH_LARK_UPGRADE_REGISTRY` 可固定到一个 registry。
- `fetchNpmLatestVersionOnce`：单次、15s 超时（与加固路径的每请求超时 `NPM_LATEST_TIMEOUT_MS` 一致，#110）、
  best-effort，供 `/version`、更新通知器与 `doctor` 更新提醒等廉价探测使用；
  **任何失败都不得导致 doctor / upgrade 报错**。
- `doctor` 更新提醒：`DSH_LARK_UPGRADE_CHECK=0` 关闭；发现新版本输出
  `upgrade: 有新版本 X（当前 Y）；执行 dsh-lark-bot upgrade 更新`。
- `/version`、`/upgrade`、`/new` 与桥接周期检测（`src/upgrade/update-check.ts` /
  `src/upgrade/update-notifier.ts`）：内存缓存 **成功 1h、失败仅 15s**（#110，避免一次瞬时卡顿被
  误报为长时间「最新版本查询暂不可用」）；`/version` 展示当前/最新版本；
  `/upgrade` 与每次 `/new` / `/reset` 强制一次 best-effort 探测（`/new` 仅在严格更新时发短文本）；
  桥接按 `DSH_LARK_UPGRADE_CHECK_INTERVAL_MS`（默认 6h）检测，发现新版本默认记日志，
  `DSH_LARK_UPGRADE_NOTIFY=true` + `DSH_LARK_UPGRADE_NOTIFY_CHAT` 时向指定 chat 推送
  一次（按版本去重）。

## 4. 升级执行链路 · Upgrade pipeline

飞书内入口先由 `ChannelUpdateController` 校验 profile admin，生成绑定 scope + actor、十分钟有效的
一次性 offer；确认卡只允许发起人确认或取消。确认后 `GuardianUpdateHandoff` 先以 0600 原子落盘
精确 npm 目标和回复路由，再启动独立 worker；取消不写升级状态、不启动进程。

1. `detectUpgradeState`：读取 own / installed / dsh 进程 / guardian / 心跳；
2. `resolveTarget`：`--rollback` → `--package <name>@<version>` → npm latest；
3. `dsh plugin add <name>@<target>`：profile 内 pnpm 安装（含构建策略预批准）；既有 profile 会先
   把 `.modules.yaml` 记录的精确 pnpm 版本同步到 `package.json#packageManager`，防止 Corepack 在
   源码托管 dsh 的工作目录下误选另一 store 主版本；全新 profile 不提前创建 manifest；
4. guardian 重装：`resolveGuardianCliEntry` **优先 profile 内已装包**；启动项的 PATH 通过
   `sanitizeServicePath` 保留 Node 与稳定用户/系统工具目录，同时过滤 `_npx`、update-worker
   npm cache 和 `node_modules/.bin`（见 §5）；
5. 新版 bridge 首次启动 SDK 进程时按当前版本重写 runtime profile；
7. 先记录 `upgrade-state.json`（支持 `--rollback`；运行中实例先标记 pending restart）；
8. `doctor` 升级后验证；
9. 带 `--restart` 时最后探测正常引擎 service metadata；已安装则通过对应 OS controller 刷新环境并
   重启（显式 upgrade 操作可覆盖先前 stop intent），未安装才回退旧的 detached process 重启，
   避免重复 dsh 实例；成功后清除 pending restart。将 profile 重启放在最后，确保同 cgroup worker
   即使被重启终止，回滚记录与 doctor 也已经完成。

独立 worker 通过目标版本的 `npx <name>@<version> upgrade --restart --package <name>@<version>`
复用上述完整链路。它不继承 bridge cwd，也不复用 `~/.npm`：固定从
`profiles/<bridge>/guardian/update-worker/cwd`（0700）运行，npm cache 按 request id 的 SHA-256
隔离在相邻目录（0700），并以显式 0077 umask 启动 npx，避免历史 cache 权限损坏、源码目录同名
package 遮蔽或异常宿主 umask 破坏 npm 子目录。失败输出只映射为有界安全类别，原始 stdout/stderr
不会落盘或发往飞书。受管 profile 的 systemd cgroup 重启可能同时终止 worker；新 bridge 以实际加载的
包版本协调仍为 running 的交接状态，确认目标已生效后标记 succeeded。终态发送失败保持未交付，
下一次轮询或重启继续向原 chat/thread 重试，因此结果最多成功交付一次。

## 5. 生效机制与关键修复 · Activation & hardening

- **飞书 worker 执行环境（issue #90）**：旧实现继承 bridge cwd 并复用用户全局 npm cache，源码目录
  同名包遮蔽或任一无 execute 位的 cache 目录都会让 `/upgrade` 在数秒内失败，状态却只有 exit code。
  现使用上述中立 cwd、逐请求 cache 与安全 umask，并只保存/回传脱敏的可行动失败类别。
- **guardian 单元路径（issue #15 发现并修复）**：通过 `npx` 引导安装时，`guardian install`
  曾把 ExecStart 指向 `~/.npm/_npx/<hash>/...`——npm 清理缓存后服务失效。现改为优先解析
  `~/.dsh/profiles/<profile>/node_modules/<name>/dist/cli.js`（稳定路径），仅在 profile 内
  无包时回退到当前运行包；`doctor` 会检测单元内容并警告 npx 缓存路径。
- **guardian 单元 PATH（issue #102）**：飞书升级 worker 自带逐请求 npx cache 和多级
  `node_modules/.bin`。`sanitizeServicePath` 在重装启动项时过滤这些短期目录，
  去重后只保留 Node 所在目录及稳定用户/系统 PATH，避免缓存清理后常驻进程或子命令失效。
- 包更新后，**运行中的 dsh 进程仍执行旧代码**：CLI 默认只提示重启命令（不中断会话），
  `--restart` 自动重启 guardian 服务与受管 profile；若安装了 `service`，优先走 OS 服务重启；
  飞书 `/upgrade` 总是走该 guardian 协调的自动重载路径。重载会中断正在执行的任务，但持久会话、
  归档、配置和凭据保留；cordis hmr 仍被禁用，不宣称进程内无重启 HMR。
- **待生效标记**：升级记录 `pendingRestart`（运行中实例且未 `--restart` 时为 true），
  `doctor` 会提示「上次升级待重启生效」；重启后再次 upgrade / 手动清理即不再提示。
- 换包后的首次启动较慢（pnpm 校验 / 构建策略，实测 ~30–90s），属已知现象，等待即可。
- **多机器人实例**：`upgrade --profile <name>` 只升级指定 dsh profile，不会隐式中断或批量重启
  其他实例。管理员应从 `bot list` 取得每个实例的 dsh profile 与 dsh home，逐个以
  `DSH_HOME=<dsh-home> dsh-lark-bot upgrade --profile <dsh-profile> --yes` 执行 upgrade/doctor；
  `--restart` 也只作用于该 profile 对应的用户服务。

## 6. 已知边界与风险清单 · Known boundaries

| 场景 Scenario | 现状 Status | 处置 Handling |
| :--- | :--- | :--- |
| 旧版本 `npx` 引导（< v0.12.0） | v0.13.1 起探测健壮；**在包源码目录内**执行会触发 npm shim 错误 | 文档提示从任意普通目录执行 |
| guardian 单元指向/携带 npx 缓存 | ExecStart 与 PATH 均已修复 + doctor 告警 | 重新 `guardian install` |
| 升级 Node 后守护或引擎服务不再启动（#118） | 启动项按 `PATH` 查找 `node`，不再绑定安装时的版本目录 | 旧版安装无需手动处理：升级会重写守护，任何一次重启（含升级、`/restart`）都会重写引擎服务的启动项；引擎已因此停掉的，用终端执行带 `--restart` 的升级即可恢复。Windows 上在管理员终端安装的计划任务，机器人无权改写，需在管理员终端重新执行 `service install`。Linux / macOS 用 nvm 等没有固定入口的工具时，删除旧 Node 后两者都要重装 |
| Windows 重启后仍是旧代码、计划任务返回 1 | 停止任务只结束 `cmd.exe`，旧进程占住日志；现在按服务结束整棵进程树，并接管此前遗留的进程 | 升级后自动生效 |
| registry 偶发 406 / 慢响应 | #14 重试 + Accept 降级 | 已修复 |
| 运行中实例升级 | CLI 默认提示重启；飞书确认后 Guardian 自动更新并重载，活动任务会中断 | 已支持最小重启窗口；非进程内 HMR |
| 离线 / 镜像 | `--force` 按当前版本重装；`DSH_LARK_UPGRADE_REGISTRY` | 已支持，需回归 |
| Windows | `pnpm.cmd` 解析（#7 cross-spawn）；guardian 用启动项 | 已修复，需回归 |
| 回滚 | `upgrade-state.json` + `--rollback` | 已支持 |
| 运行中实例待生效 | `pendingRestart` 记录 + doctor 提示 | 已实现 |
| runtime profile 漂移 | 每次启动 SDK 进程前核对链接与文件内容，不一致就重写 | 已实现 + 单测覆盖 |
| 多机器人版本漂移 | 每个实例是独立 dsh profile，单次 upgrade 不做 fleet-wide mutation | `bot list` 后逐 profile 升级并 doctor |

### 6.1 npx 引导回归矩阵 · Bootstrap regression matrix

| 场景 Scenario | 覆盖 Coverage |
| :--- | :--- |
| 普通目录 `npx dsh-lark-bot@latest upgrade` | 手动验证（v0.13.1 实测通过）+ #14 探测单测 |
| 包源码目录内 npx | 已知 npm shim 行为（文档提示从普通目录执行） |
| registry 偶发 406 / 慢响应 | 单测：406→JSON 降级、503→重试、404→不重试 |
| 镜像 registry | 单测：`fetchNpmLatestVersionOnce` 自定义 registry URL；`DSH_LARK_UPGRADE_REGISTRY` 文档化 |
| 离线（registry 不可达） | 单测：`--force` 按当前版本继续 |
| 指定版本 | 单测：`--package name@version` |
| 回滚 | 单测：`--rollback` 按 state 重装上一版本 |
| Windows 命令解析 | cross-spawn（#7） |

## 7. 热重载 / 最小重启窗口 · Hot reload & minimal restart window

**现状**：桥接引擎运行在 dsh 进程内（标准插件加载），插件代码在 boot 时装载，cordis hmr
被禁用——**换包必须重启 dsh profile 进程**，重启会中断进程内会话。

**当前方案（飞书自更新 + 最小重启窗口 + 安全网）**：
1. 升级默认不中断会话：只记录 `pendingRestart` 并提示；`--restart` 走
   guardian 服务重启 → dsh profile 重启（systemd-run 重建）；
2. 安全网守护在 dsh 下线期间接管飞书通道（standby→takeover），重启窗口内用户不失联；
3. 升级失败 / 不满意可 `--rollback` 精确回退（`upgrade-state.json`）。
4. 管理员可只在飞书发送 `/upgrade`，确认卡后由独立 worker 固定目标版本并完成更新/重载；
   终态跨重启恢复。`/new` 只负责短提醒，绝不自动开始升级。

**热重载边界与回退**：真正意义的进程内热重载需要把桥接引擎拆出 dsh 核心进程（或启用并验证
cordis hmr 与 SDK runtime 的连接保持），属于架构演进方向，不在当前版本落地；在实现前，
`--restart` + guardian 兜底 + `--rollback` 即为受支持的最小重启窗口与回退路径。

## 8. issue #15 路线图 · Roadmap

- **更新提醒**：doctor 已落地（本分支）；后续增加 bridge 启动日志 / `/status` 展示、低频率
  带缓存的新版本检测与飞书管理员通知（可关闭）。
- **任何情况无痛一键更新**：旧版本 `npx` 引导回归矩阵（Windows / 镜像 / 离线 / 代理）；
  运行中实例“排队重启 / 自动重启”策略细化；升级中断重入。
- **版本热管理与热重载**：版本 pin 一致性 + doctor 漂移自愈（guardian 单元、runtime 链接、
  COMPATIBILITY）；探索热重载或最小重启窗口（cordis hmr、SDK runtime 连接保持），明确回退路径。

## 9. 验收对照 · Acceptance（对应 issue #15）

- [x] 架构审查文档落盘（本文）
- [x] doctor 更新提醒（可关闭，`DSH_LARK_UPGRADE_CHECK=0`）
- [x] `/version` 命令 + 桥接周期检测（日志 / 可选飞书通知，按版本去重）
- [x] `/upgrade` 管理员 owner-bound 确认卡 + Guardian 持久交接 + 跨重启终态回执
- [x] `/new` / `/reset` 每次 best-effort 检查，只有新版本时发送一条短文本
- [x] `npx` 引导回归矩阵（镜像 / 离线 / 指定版本 / 回滚 / 406 / Windows 单测覆盖）
- [x] 运行中实例：`pendingRestart` 记录 + doctor 提示 + `--restart` / `--rollback`
- [x] 版本 pin / runtime 一致性：guardian 单元路径、由 upgrade 检测并修复；runtime profile 由 bridge 启动时核对
- [x] 最小重启窗口 + 安全网兜底 + 回滚；热重载分析落盘（架构演进方向，边界明确）
