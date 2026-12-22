# 工作流：规范跟着项目走

规范以项目为单位存在。每个仓库在根目录携带一份 `.agents/`，clone 下来就能用，不依赖任何人的家目录。

## 为什么是 `.agents/`

| 候选 | 问题 |
|---|---|
| `.claude/`、`.cursor/`、`.opencode/` | 厂商私有目录，把跨工具的规范塞进去，等于声明它只服务某一家 |
| `.ai/`、`.agent/` | 和根目录的 `AGENTS.md` 对不上号 |
| `vendor/` | 那是第三方代码的位置，这份规范是项目自己的政策 |
| **`.agents/`** | 与 `AGENTS.md` 同名同源，跨厂商中性，`agents` 生态里已有共识 |

和根目录的 `AGENTS.md` 放在一起，一眼能看出「这个项目的 agent 配置都在这儿」。

## 接入：四步

在项目根目录执行：

```bash
git clone https://github.com/PlutoKeating/Project.Projects.git .agents
rm -rf .agents/.git
cp .agents/templates/AGENTS.project.md AGENTS.md
git add .agents AGENTS.md && git commit -m "接入项目规范：.agents 与项目卡"
```

第二步不能省。留着 `.agents/.git`，`git add` 只会记下一个指向空对象的 gitlink，别人 clone 下来得到一个空目录。删掉之后，`.agents/` 才是这个项目自己的文件。

然后把 `AGENTS.md` 填成项目卡：这是什么、命令、文档地图、本地硬约束、谁能授权。第一行那句指针留着，它是 agent 找到规范的唯一入口。

接入后：

```
项目根/
├── .agents/            规范正本
│   ├── AGENTS.md
│   ├── docs/
│   ├── templates/
│   └── playbooks/
├── AGENTS.md           项目卡，第一行指向 .agents/AGENTS.md
├── README.md
├── docs/
└── src/
```

## 为什么不软链

根目录的 `AGENTS.md` 用真实文件。

软链在 Linux 和 macOS 上没问题，Windows 默认要开发者模式或管理员权限，clone 下来会变成一个只含路径的文本文件。仓库一旦跨平台传播，软链就是隐患。

指针那句的代价是多一次 `read`，换来每个平台都成立。

## 升级

### 默认：整份替换

版本以项目里的提交记录为准，够用：

```bash
rm -rf .agents
git clone https://github.com/PlutoKeating/Project.Projects.git .agents
rm -rf .agents/.git
git add -A .agents && git commit -m "升级项目规范"
```

提交信息写清为什么升级、升到什么时候，比写一串 hash 更好查。

### 想精确钉住上游版本：submodule

仓库多、需要统一升级时用：

```bash
git submodule add https://github.com/PlutoKeating/Project.Projects.git .agents
```

升级：

```bash
git submodule update --remote .agents
git add .agents && git commit -m "升级项目规范"
```

代价：别人 clone 要加 `--recurse-submodules`，忘了就是个空目录。仓库不多的时候不值得。

## 什么时候才需要家目录软链

只有一种情况：工作不在任何 git 仓库里——临时脚本、办公文件、调研草稿。

```bash
ln -s <你的 checkout>/AGENTS.md ~/.codex/AGENTS.md
ln -s <你的 checkout>/AGENTS.md ~/.claude/CLAUDE.md
ln -s <你的 checkout>/AGENTS.md ~/.config/opencode/AGENTS.md
ln -s <你的 checkout>/AGENTS.md ~/.gemini/GEMINI.md
```

有仓库时不要用这套，项目里的 `.agents/` 是唯一来源。

## 检查清单

接入完，确认五件事：

- [ ] `.agents/AGENTS.md` 存在，能打开
- [ ] `git ls-files .agents | head` 里有文件，不是一个 `160000` 的 gitlink
- [ ] 根目录 `AGENTS.md` 第一行指向 `.agents/AGENTS.md`
- [ ] 项目卡里「这个仓库是什么」「命令」「谁能授权」都有内容
- [ ] 项目卡的目录表和实际顶层目录一致

## 这条规则本身

`.agents/` 是项目的一部分，不进 `.gitignore`，跟着代码一起提交、评审、回滚。

任何「只存在于某个人机器上」的规范副本都是错的：别人 clone 之后拿不到，等于没有。
