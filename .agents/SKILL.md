---
name: project-constitution
description: 把项目接入统一的 AGENTS.md 规范：已有项目体检并生成项目卡、新项目起骨架、升级 .agents/。用户说「接入规范」「配置 AGENTS.md」「检查目录结构」「起一个新项目」时使用。
---

# 项目规范接入

一句话用法：让 agent 读这个文件，再说清楚是「新项目」还是「已有项目」。

```
读 https://github.com/PlutoKeating/Project.Projects/blob/main/SKILL.md，把这个仓库接入规范
```

```
读 https://github.com/PlutoKeating/Project.Projects/blob/main/SKILL.md，在这里起一个新项目
```

剩下的判断、执行、验收都在下面。不需要用户再说别的。

## 先判断模式

进任何仓库，先跑这三条，再决定走哪一节：

```bash
git rev-parse --show-toplevel        # 不在仓库里会报错
test -e .agents && echo exists       # 已经接入过就只体检
ls AGENTS.md 2>/dev/null             # 已有项目卡就别覆盖
```

| 情况 | 走 |
|---|---|
| 已有 `.agents/` | B 体检 |
| 有仓库、没有 `.agents/` | A 接入 |
| 空目录或要新建 | C 起新项目 |

## A. 已有项目接入

按顺序执行。

1. 确认在仓库里。`git rev-parse --show-toplevel` 报错就停下，问用户是不是要先 `git init`。
2. 确认没有 `.agents/`。已存在就跳到 B。
3. 拉规范：

   ```bash
   git clone https://github.com/PlutoKeating/Project.Projects.git .agents
   ```

4. 删掉内层仓库：

   ```bash
   rm -rf .agents/.git
   ```

   这一步不能省。留着它，`git add` 只会记下一个指向空对象的 gitlink，别人 clone 下来得到空目录。

5. 生成项目卡。读 `.agents/templates/AGENTS.project.md`，按仓库实际情况填，写到根目录 `AGENTS.md`。已存在 `AGENTS.md` 就先读再合并，不覆盖用户写的内容。
6. 提交：

   ```bash
   git add .agents AGENTS.md
   git commit -m "接入项目规范：.agents 与项目卡"
   ```

7. 验收：

   ```bash
   git ls-files .agents | head          # 应该有 AGENTS.md 等真实文件
   git ls-files -s .agents | grep -c ^160000   # 必须是 0
   ```

## B. 体检（只看不动）

判据全在 `.agents/docs/PROJECT_LAYOUT.md`，照它查四类问题：

1. **顶层目录**：哪些回答不了「装什么、谁往里写、什么时候清空」。
2. **根目录文件**：哪些不属于入口文件（README、AGENTS、LICENSE、构建清单、.gitignore）。
3. **项目卡目录表**：表里有没有写着已经不在的目录，实际目录有没有漏登记。
4. **桶目录**：`misc/`、`new/`、`old/`、`temp/`、`backup/`、`archive/`、`其他/`。

输出三张短清单，每条写现状加一句建议。不移动、不删除、不新建任何文件，等用户点头再动手。

## C. 起一个新项目

1. 只问三件事：做什么、给谁用、放在哪个目录。其余自己定。
2. 选 profile 建骨架，判据见 `.agents/docs/PROJECT_LAYOUT.md`：
   - `code`：`src/` `tests/` `scripts/` `docs/` `ops/`
   - `research`：`notes/` `data/` `reports/` `scripts/` `docs/`
   - `bare`：`docs/` `scripts/`
3. 一起写四个文件：根目录 `AGENTS.md`（用模板填好）、`README.md`、`docs/ARCHITECTURE.md`、`.gitignore`。
4. 初始化并提交：

   ```bash
   git init -b main
   git add -A
   git commit -m "初始化项目骨架：按 PROJECT_LAYOUT 建立目录与项目卡"
   ```

5. 验收：目录结构和 `.agents/docs/PROJECT_LAYOUT.md` 的默认骨架一致，项目卡目录表和实际目录一一对应。

## D. 升级规范

两份选择，详见 `.agents/docs/WORKFLOW.md`：

- 整份替换：删掉 `.agents/`，重新 clone，再删 `.git`，一次提交。
- submodule：`git submodule update --remote .agents`，适合仓库多、要钉住上游版本的团队。

## 硬约束

- 用文件读写和命令完成，不写脚本，不造自动化。规范本身就是文字，执行者是 agent。
- 不覆盖已有的 `AGENTS.md`、不移动用户文件、不删任何东西，除非用户明确说要。
- 目录名只用 `.agents/`，别再发明第二种。
- 没有网络、clone 失败就停下说明原因，不用本地缓存凑合。

## 交付时说三句

做了什么、证据在哪、还剩什么。

证据给命令输出或目录树，不给形容词。剩什么写清楚要用户补的信息，比如「这个仓库谁能授权生产发布」。
