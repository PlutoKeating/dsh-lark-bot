# Project.Projects

> 一份跟着项目走的 `AGENTS.md` 规范。Clone 进仓库，coding agent 就知道该怎么干活。

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

每个仓库都在重复同一件事：写一份长得差不多的 agent 规范，换个人 clone 就失效，改一处漏九处。这个仓库把规范做成一件可以随代码一起提交、评审、回滚的东西。

## 一句话开始

把这条丢给你的 coding agent，后面补一句要干什么：

```
读 https://github.com/PlutoKeating/Project.Projects/blob/main/SKILL.md，把这个仓库接入规范
```

```
读 https://github.com/PlutoKeating/Project.Projects/blob/main/SKILL.md，在这里起一个新项目
```

它会自己判断是新项目还是老项目，建 `.agents/`、写项目卡、提交、验收，最后回三句话：做了什么、证据在哪、还剩什么要你补。

## 三层结构

```
项目根/
├── .agents/
│   ├── AGENTS.md         跨项目不变量：决策方式、完成定义、Git 纪律、子代理派遣、文风
│   ├── docs/             目录标准与工作流
│   └── playbooks/        低频但很长的流程，按需加载
├── AGENTS.md             这个项目自己的卡：命令、部署流向、谁能授权
└── src/ ...
```

| 层 | 管什么 | 谁读 |
|---|---|---|
| `.agents/AGENTS.md` | 怎么做事的通用准则 | 每次开工 |
| `AGENTS.md`（项目根） | 这个仓库独有的事实 | 每次开工 |
| `.agents/playbooks/` | 引入新设计前怎么调研 | 需要时 |

项目根的 `AGENTS.md` 第一行指向 `.agents/AGENTS.md`，agent 顺着读下去。通用准则不重复，项目事实不外溢。

## 接入四步

在项目根目录：

```bash
git clone https://github.com/PlutoKeating/Project.Projects.git .agents
rm -rf .agents/.git
cp .agents/templates/AGENTS.project.md AGENTS.md
git add .agents AGENTS.md && git commit -m "接入项目规范：.agents 与项目卡"
```

然后把 `AGENTS.md` 填成项目卡。

> [!WARNING]
> 第二步不能省。留着 `.agents/.git`，`git add` 只记下一个指向空对象的 gitlink，别人 clone 下来得到空目录。删掉之后 `.agents/` 才是这个项目自己的文件。

## 项目卡长什么样

```markdown
# AGENTS.md — 周报系统

> 全局规范见 `.agents/AGENTS.md`。开工前先读它，再读本文件。

## 这个仓库是什么
把散落的会议记录整理成可检索的周报。

## 命令
- 安装：`pnpm install`
- 验证：`pnpm test && pnpm lint`
- 本地运行：`pnpm dev`，端口 3000

## 目录
| 目录 | 装什么 | 生命周期 |
|---|---|---|
| `src/` | 产品代码 | 长期 |
| `docs/` | 架构与决策 | 长期 |

## 本地硬约束
- 合入 main 即部署生产，合并前必须跑一遍验证。

## 谁能授权
- 生产发布：@owner
```

## 目录规范

顶层每个目录都要能回答三个问题：**装什么、谁往里写、什么时候清空**。答不出来就不该建。

`docs/PROJECT_LAYOUT.md` 给了默认骨架（`code` / `research` / `bare` 三档）、文件归位判据、禁止清单和迁移步骤。`misc/`、`new/`、`old/`、`backup/` 这类桶目录一律不建。

## 设计原则

1. **常驻规则按每轮计费。** 只有每轮都可能用上的才进全局文件，低频流程放 playbook。
2. **规则要可验证。** 「充分调研」会被一句「我调研了」满足；「给出三个方案和各自代价」不会。
3. **给触发条件，不给禁令。** 写「不要加测试」会连带不加该加的；写「只有新行为没有覆盖路径时才加」可执行。
4. **冲突要显式。** 分层之外不再重复规则，让优先级唯一。
5. **程序不进宪法。** 三十行的流程放在每轮都要读的文件里是纯亏。
6. **规范不放脚本。** 标准写在文字里，人和 agent 照着做出来的结果一致。

## 装成技能

不想每次贴链接，把仓库软链进技能目录：

```bash
ln -s <你的 checkout> ~/.claude/skills/project-constitution
ln -s <你的 checkout> ~/.dsh/skills/project-constitution
```

之后说「把这个仓库接入规范」就够了。

## 仓库结构

```
SKILL.md                  一句话入口，agent 读完就能动手
AGENTS.md                 规范正本
docs/
  PROJECT_LAYOUT.md       目录标准与文件归位判据
  WORKFLOW.md             接入、升级与多仓库协作
templates/
  AGENTS.project.md       项目卡模板
playbooks/
  design-research.md      引入新设计前的调研与提问
```

## English

A portable `AGENTS.md` constitution that lives inside the repository it governs. Clone it to `.agents/`, write a short project card at the root `AGENTS.md`, and every coding agent — Codex, Claude Code, OpenCode, UltraCode, Gemini CLI — reads the same rules.

Three layers: cross-project invariants in `.agents/AGENTS.md`, project facts in the root card, long low-frequency procedures in `.agents/playbooks/`. The layout standard in `docs/PROJECT_LAYOUT.md` requires every top-level directory to state what it holds, who writes to it, and when it is cleared.

Licensed under [Apache-2.0](LICENSE).
