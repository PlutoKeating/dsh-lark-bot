# 兼容矩阵与升级政策 · Compatibility Matrix & Upgrade Policy

> 本文是 DeepSeek Harness 兼容性的**单一事实来源**，机器可读副本位于
> [`src/config/dsh-compat.ts`](../src/config/dsh-compat.ts)，配套自动化：
> `scripts/check-dsh-upstream.mjs`（上游雷达）与 `scripts/probe-dsh-compat.mjs`
> （真实可用性探测，CI `compat-probe` 任务）。

## 1. 兼容矩阵

> 最后验证：2026-12-22（`src/config/dsh-compat.ts` 的 `verifiedAt`）。

| 组件 | 版本 | 说明 |
| :--- | :--- | :--- |
| DeepSeek Harness CLI（`dsh`） | `0.3.0-rc.4` | 验证基线；`package.json` 声明接受 `>=0.3.0-rc.1 <0.4.0` |
| `@deepseek-ai/dsh-sdk-client` | `0.3.0-rc.4` | `package.json` 精确锁定（`dependencies`） |
| Node.js | `^24.22.3 \|\| >=26.13.1` | `engines` 与 `dsh-compat.ts` 一致，和 dsh 自身要求相同 |

版本约束规则：

- SDK server 与 ACP 组件来自用户已安装的 dsh（`@deepseek-ai/dsh-sdk-app`、`@deepseek-ai/dsh-acp-app`），本包不单独
  安装或锁定它们。`dsh-agent`、`dsh-attachment`、`dsh-llm`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-protocol` 声明为可选
  peer，范围与 dsh 相同。
- 本包不直接依赖 `@deepseek-ai/dsh-tools`；工具以 raw JSON Schema 注册到宿主 registry，避免两份模块级
  scheduler Symbol。
- `dsh-compat.ts` 是唯一事实来源；`scripts/check-dsh-upstream.mjs` 校验它和 `package.json` 的
  `dsh-sdk-client` 版本一致，不一致即报错。
- 模型 / provider / 凭据读写 dsh 0.3 的配置：`$DSH_HOME/profiles/<name>/cordis.patch.yml`、
  `$DSH_HOME/cordis.patch.yml` 与 `$DSH_HOME/.credentials.yaml`（version 1）。格式适配集中在
  `src/config/dsh-settings-store.ts` 与 `src/config/dsh-config.ts`，协议适配集中在 `src/adapters/dsh/`，工具注册集中在
  `src/notify/`。

## 2. 升级政策

DeepSeek Harness 仍是预发布版本（0.3.0-rc 系列），接口可能有破坏性变更。政策：

1. **优先跟随 stable**：`latest` dist-tag 出现非 rc 稳定版（或 rc 更高版本）时，按第 3 节流程升级。
2. **不在 rc 迭代期盲目追新**：除非修复直接影响本 bot 的缺陷，否则保持冻结版本，
   等一个被验证的版本再批量对齐。
3. **升级 = 一次受控发布**：改版本 → 全量回归 → 更新验证日期 → 发版，而不是原地换依赖。

## 3. 升级操作手册（Upgrade Runbook）

以从当前 `0.3.0-rc.4` 升级到 `X.Y.Z` 为例：

1. **确认上游**：`pnpm upstream:report`（或每日 CI `upstream-release-watch` 任务）合并检查
   GitHub Releases 与 npm 全版本/time/dist-tags；阅读自动创建的 `upstream-update` Issue，再人工判断
   SDK/ACP release notes 中的破坏性变更。
2. **更新单一事实来源**：改 `src/config/dsh-compat.ts` 中 `harness` / `sdkClient`（Node 要求变化时一并改 `node`），
   `verifiedAt` 留待验证后填写。
3. **同步锁定**：把 `package.json` 的 `@deepseek-ai/dsh-sdk-client` 改为同一精确版本，按需调整 `engines.dsh`、
   peer 范围与 `dshWorkshop.compatibility`，执行 `pnpm install` 更新锁文件。
4. **全量回归**：`pnpm release:check`（diff 检查 + typecheck + 全部测试 + 构建 +
   上游一致性检查 + 真实 dsh 可用性探测）。发布 workflow 在上传任何包之前也会独立执行同一探针，
   因而普通 CI 失败时不能绕过兼容门禁继续发布。
5. **单独复跑真实可用性探测**：定位兼容问题时可运行 `pnpm compat:probe`（本机），或检查推送后 CI `compat-probe`
   任务。它在临时 DSH_HOME 安装锁定版 dsh，用本地 OpenAI-compatible fixture 走 SDK / ACP 初始化、文本任务、计划与
   一次性审批、`lark_notify` / `lark_ask_user` / `lark_request_plan_approval` 回调，并由
   `scripts/probe-bridge-adapter.mjs` 直接驱动本仓库的 SDK 适配器。
6. **实机回归**：重启 profile（`dsh --profile <name>`，或守护模式下
   `dsh-lark-bot guardian status` 观察接管/交还）后运行 `dsh-lark-bot doctor`，
   确认 dsh profile 中插件装载正常（`dsh --profile <name>` 内引擎启动）；飞书会话内跑一轮真实任务。
7. **更新验证日期**：把 `verifiedAt` 改为当天，同步本文矩阵表与
   `README.md`「兼容性」章节。
8. **发版**：提交、push、打 tag，release 流水线自动发布双包。

## 4. 自动化

| 机制 | 位置 | 作用 |
| :--- | :--- | :--- |
| 上游雷达 | `scripts/check-dsh-upstream.mjs` + `scripts/upstream-release-config.mjs` + `.github/workflows/dsh-upstream.yml`（每日 03:17 UTC + 手动触发） | dsh + dsh-TUI 双源归一；逐版本创建/补充 `upstream-update` Issue；同时校验本地矩阵、workshop、lockfile 与无直接 dsh-tools 依赖 |
| 真实探测 | `scripts/probe-dsh-compat.mjs` + `scripts/probe-bridge-adapter.mjs` + `.github/workflows/ci.yml`（`compat-probe` 任务）+ `.github/workflows/release.yml`（发布前门禁） | 临时 DSH_HOME 安装锁定 dsh，验证 SDK / ACP 初始化、任务、审批、图片能力与 bridge 回调；模拟模型回合设有请求上限，断言漂移时快速失败 |
| 发版前检查 | `pnpm release:check`（= `ci:local` + 上游一致性 + 真实兼容探针） | 本地全量门禁；GitHub Release 在发布包之前重复真实探针 |

## 5. 风险披露

- dsh 仍是 pre-release：即使锁定版本，接口仍可能随 patch 行为变化；以 CI 实测为准。
- 探测任务需要网络与 `pnpm`；失败时优先看 workflow 日志中的 dsh 安装 / 握手错误。
- 发布雷达的首次基线见 `scripts/upstream-release-config.mjs`；基线只控制通知起点，不代表本项目已经兼容该版本。
  GitHub/npm 单源故障会在 Issue 中标注降级，双源均失败则 workflow 失败且不创建不完整通知。
- 各预发布版本的历史审计见 [`DSH_RC7_AUDIT.md`](DSH_RC7_AUDIT.md) 与 [`DSH_RC8_AUDIT.md`](DSH_RC8_AUDIT.md)。
