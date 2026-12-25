---
title: Forward notifications
description: Send notices about finished, failed and waiting tasks to Telegram, WeCom, QQ or WeChat.
---

# Forward notifications

Get a notice in another app you use when a task finishes, fails or needs your approval.

These apps only receive notices. You still reply, approve and assign work in Feishu or Lark.

## Supported apps

| App | Type | What you need |
| --- | --- | --- |
| Telegram | `telegram` | A bot token and the chat ID that receives notices |
| WeCom | `wecom` | The webhook key of a group bot |
| QQ | `qq` | QQ on your phone to scan a code, or the credentials of a QQ Open Platform bot |
| WeChat | `wechat` | An iLink bot token, a user ID and a context token |

WeChat relies on iLink, a third-party protocol that may stop working at any time and may put your account at risk. Prefer another app if you can.

## Add a channel

This needs an admin. The commands below contain secrets, so send them in your direct chat with the bot. They stay in the chat history, and you can recall them once the channel has been added.

### Telegram

1. In Telegram, create a bot with @BotFather and note its token.
2. Send the new bot a message, or add it to the group that should receive notices.
3. Send this command. For `--destination`, use the chat ID or the `@name` of a channel:

```text
/channels add telegram Phone --id tg --destination 123456789 --secret <bot-token>
```

### WeCom

1. Add a group bot in a WeCom group and copy its webhook address.
2. Take the part after `key=` and use the same value in both places:

```text
/channels add wecom Project --id wecom --destination <key> --secret <key>
```

### QQ

Send this command, then scan the code the bot sends you with QQ on your phone:

```text
/channels add --qr qq --id qq --label QQ
```

Wait for the message that says the channel was added. You have 90 seconds. If it times out, send the command again.

If you already have a QQ Open Platform bot, you can add it by hand. Use the group’s openid as the destination:

```text
/channels add qq Alerts --id qq --destination <group-openid> --secret <AppID>:<AppSecret>
```

### WeChat

Get the token, user ID and context token from iLink first, then add the channel by hand:

```text
/channels add wechat WeChat --id wx --destination <user-id>|<context_token> --secret <token>
```

## Choose which conversations to forward

After adding a channel, send this in each conversation you want to forward:

```text
/notifications on sinks=tg,wecom
```

After `sinks=`, list the `--id` values you chose, separated by commas. Notices also go to Feishu or Lark and mention you there.

Each notice names the project and quotes a short part of the request and the result, so you need not look up the chat.

To receive only some notices, add `events=`:

```text
/notifications on events=completed,failed sinks=tg
```

| Event | When you are notified |
| --- | --- |
| `completed` | A task finishes |
| `failed` | A task fails |
| `approval` | An approval has waited 10 minutes. Use `remind=5` for 5 minutes |
| `urgent` | The bot loses its connection and reconnects |

When the bot loses or regains its connection, every enabled channel is notified, whatever the conversation settings. The notice in Feishu or Lark itself can only arrive once the connection is back.

Send `/notifications show` to see the current settings, or `/notifications off` to turn them off.

## Manage channels

| Command | What it does |
| --- | --- |
| `/channels list` | List all channels |
| `/channels show <id>` | Show one channel with its secret masked |
| `/channels disable <id>` | Pause a channel |
| `/channels enable <id>` | Turn it back on |
| `/channels remove <id>` | Delete it |

To change a channel, remove it and add it again. Credentials are stored only on your computer.

## If notices don’t arrive

1. Send `/channels list` and check that the channel is enabled.
2. Send `/notifications show` and check the channel ID.
3. Check that your computer can reach the service. Some networks block Telegram, for example.
4. Look in the log for entries that start with `sink:`. They give the reason for the failure:

```bash
npx dsh-lark-bot@latest service logs --profile dsh-lark -n 200
```
