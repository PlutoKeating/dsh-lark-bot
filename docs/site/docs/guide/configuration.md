---
title: 配置
description: 在聊天、dsh Web 和环境变量里修改设置，配置机器人菜单，以及了解数据保存在哪里。
---

# 配置

装好就能用，需要调整时先从控制台开始。

## 在聊天里设置

发“菜单”，打开“设置”，从下拉框里选。改动只影响当前会话。

| 设置 | 默认值 |
| --- | --- |
| 任务进行中发消息 | 插进当前任务 |
| 任务强度 | 均衡 |
| 过程卡内容 | 工具和参数 |
| 完成后提醒 | 关 |
| 无进展自动停止 | 5 分钟 |
| 同时运行任务数 | 2 |
| 提示语言 | 中英双语，对所有会话生效，修改需要管理员 |
| 群内会话划分 | 按话题，修改需要管理员 |

## 换模型

点控制台“模型”，或发 `/config`。选一个模型，下一条消息就会使用它，上下文保留。

管理员还可以在这张卡片里添加模型服务和密钥。这里的改动写入 dsh 自己的配置，终端和 dsh Web 里也能看到。

## 在 dsh Web 里设置

打开本机 dsh Web 的插件页，找到 dsh-lark-bot 的配置卡。这里可以修改：

- 服务区域、应用 ID 和应用密钥
- 新会话默认打开的项目文件夹
- 默认模型、并行任务数、提醒和权限
- 运行方式，一般保持 `sdk`

模型、并行任务数和提醒从下一次任务或提醒开始生效。其他改动保存后会自动重连。在聊天里单独改过的设置优先于这里的默认值。

## 机器人菜单和快捷命令

可以在私聊输入框旁固定几个菜单按钮。这需要在开放平台配置一次：

1. 打开开发者后台：[飞书](https://open.feishu.cn/app)或 [Lark](https://open.larksuite.com/app)，进入这个机器人的应用。
2. 打开“机器人”能力页，编辑“机器人自定义菜单”，把状态设为开启。
3. 添加菜单项，响应动作选“推送事件”，事件标识填下表里的值。
4. 进入“事件与回调”，添加“机器人自定义菜单事件”（`application.bot.menu_v6`）。
5. 创建版本并发布，几分钟后就能在私聊里看到。

| 菜单名称 | 事件标识 |
| --- | --- |
| 控制台 | `menu` |
| 停止 | `stop` |
| 新会话 | `new` |
| 状态 | `status` |
| 模型和密钥 | `config` |
| 权限 | `permission` |

先给机器人发过一条私聊消息，菜单才能找到对应的会话。

同一个后台里还有两组可选权限，添加后也要发布新版本：

| 权限 | 作用 |
| --- | --- |
| `im:message.reactions:write_only` | 在你的消息上用表情表示已收到、处理中、已读入 |
| `application:app_slash_command:read`<br>`application:app_slash_command:write` | 输入 `/` 时显示常用命令 |

## 环境变量

适合自动部署。在启动 dsh 之前设置：

```bash
export DSH_LARK_WORKSPACE="$HOME/projects/my-app"
dsh --profile dsh-lark
```

| 变量 | 作用 |
| --- | --- |
| `DSH_LARK_APP_ID`、`DSH_LARK_APP_SECRET` | 使用已有应用，跳过扫码 |
| `DSH_LARK_TENANT` | `feishu` 或 `lark`，默认 `feishu` |
| `DSH_LARK_WORKSPACE` | 新会话默认打开的目录 |
| `DSH_LARK_PERMISSION_DEFAULT` | 默认权限：`ask`、`allow`、`deny`、`bypass` |
| `DSH_LARK_NOTIFICATION_DEFAULT` | 默认提醒：`off`、`completed`、`all` |
| `DSH_LARK_SCOPE_CONCURRENCY` | 每个会话同时运行的任务数 |
| `DSH_LARK_RUN_TIMEOUT_MS` | 多少毫秒没有进展就停止 |
| `DSH_LARK_ACCESS_DEFAULT_DENY` | 设为 `true` 时，没有白名单就拒绝私聊 |

已经装成后台服务的，改完变量后在同一个终端里重启服务：

```bash
npx dsh-lark-bot@latest service restart --profile dsh-lark
```

全部变量见[完整手册](https://github.com/PlutoKeating/dsh-lark-bot/blob/main/docs/MANUAL.md)。

## 数据保存在哪里

机器人的设置、会话、任务记录、归档和日志在 `~/.dsh-lark`。模型配置和模型密钥由 dsh 保存在 `~/.dsh`。备份或迁移时带上这两个目录，并妥善保管，里面有密钥。
