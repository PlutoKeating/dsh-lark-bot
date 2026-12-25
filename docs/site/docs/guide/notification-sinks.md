---
title: 转发通知到其他应用
description: 把任务完成、失败和等待审批的通知，转发到 Telegram、企业微信、QQ 或微信。
---

# 转发通知到其他应用

任务做完、失败或等你审批时，在你常用的应用里也收到一条通知。

这些应用只接收通知。回复消息、审批和下达任务仍在飞书或 Lark 里进行。

## 支持哪些应用

| 应用 | 类型 | 需要准备 |
| --- | --- | --- |
| Telegram | `telegram` | 机器人 token 和接收通知的 chat ID |
| 企业微信 | `wecom` | 群机器人的 webhook key |
| QQ | `qq` | 用手机 QQ 扫码，或准备开放平台机器人的凭据 |
| 微信 | `wechat` | iLink 机器人 token、用户 ID 和 context token |

微信使用第三方 iLink 协议，可能随时失效，也可能给账号带来风险。优先选择其他应用。

## 添加渠道

需要管理员操作。下面的命令含有密钥，请在和机器人的私聊里发送。发出的消息会留在聊天记录中，添加成功后可以撤回。

### Telegram

1. 在 Telegram 里找 @BotFather 创建机器人，记下 token。
2. 给新机器人发一条消息，或把它拉进要接收通知的群。
3. 发送下面的命令，`--destination` 填 chat ID 或频道的 `@名称`：

```text
/channels add telegram 我的手机 --id tg --destination 123456789 --secret <机器人token>
```

### 企业微信

1. 在企业微信群里添加群机器人，复制 webhook 地址。
2. 取地址里 `key=` 后面的部分，两处填同一个值：

```text
/channels add wecom 项目群 --id wecom --destination <key> --secret <key>
```

### QQ

发送下面的命令，用手机 QQ 扫描机器人发来的二维码：

```text
/channels add --qr qq --id qq --label QQ
```

等到出现添加成功的提示即可。请在 90 秒内完成，超时就重新发送命令。

已有 QQ 开放平台机器人时，也可以手动添加，接收方填群的 openid：

```text
/channels add qq 通知群 --id qq --destination <群openid> --secret <AppID>:<AppSecret>
```

### 微信

需要先从 iLink 取得 token、用户 ID 和 context token，再手动添加：

```text
/channels add wechat 微信 --id wx --destination <用户ID>|<context_token> --secret <token>
```

## 选择转发哪些会话

添加渠道后，在需要转发的会话里发送：

```text
/notifications on sinks=tg,wecom
```

`sinks=` 后面是添加渠道时用的 `--id`，多个用逗号分开。通知会同时发到飞书或 Lark，并 @ 你。

每条通知都写明项目、当时的要求和结果的一小段，不用回飞书翻聊天记录。

只想接收部分通知，加上 `events=`：

```text
/notifications on events=completed,failed sinks=tg
```

| 事件 | 什么时候通知 |
| --- | --- |
| `completed` | 任务完成 |
| `failed` | 任务失败 |
| `approval` | 审批等待超过 10 分钟，用 `remind=5` 可改为 5 分钟 |
| `urgent` | 机器人断线重连 |

机器人断线和恢复时，会通知所有已启用的渠道，不受会话设置影响。飞书或 Lark 自身的断线通知，要等网络恢复后才能送达。

`/notifications show` 查看当前设置，`/notifications off` 关闭。

## 管理渠道

| 命令 | 作用 |
| --- | --- |
| `/channels list` | 列出所有渠道 |
| `/channels show <ID>` | 查看一个渠道，密钥会打码 |
| `/channels disable <ID>` | 暂停使用 |
| `/channels enable <ID>` | 重新启用 |
| `/channels remove <ID>` | 删除 |

想修改渠道，先删除再重新添加。凭据只保存在你的电脑上。

## 收不到通知

1. 发 `/channels list`，确认渠道已启用。
2. 发 `/notifications show`，确认渠道 ID 写对了。
3. 检查电脑能否访问对应的服务。例如，有些网络无法直接访问 Telegram。
4. 在日志里查找 `sink:` 开头的记录，里面有失败原因：

```bash
npx dsh-lark-bot@latest service logs --profile dsh-lark -n 200
```
