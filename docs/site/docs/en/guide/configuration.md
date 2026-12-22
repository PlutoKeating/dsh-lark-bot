---
title: Configuration
description: Change settings in chat, dsh Web or environment variables, set up the bot menu, and find where data is stored.
---

# Configuration

It works as installed. When you want to change something, start with the console.

## Settings in chat

Send “menu”, open Settings and choose from the lists. Changes apply to the current conversation only.

| Setting | Default |
| --- | --- |
| Messages during a task | Join the running task |
| Effort | Balanced |
| Process card detail | Tools and arguments |
| Notify when done | Off |
| Stop when idle | 5 minutes |
| Parallel tasks | 2 |
| Notice language | Chinese and English. Applies to every conversation and needs an admin |
| Group sessions | One per topic. Changing it needs an admin |

## Change the model

Press Model in the console, or send `/config`. Choose a model and your next message uses it, with the context kept.

Admins can also add model services and keys from this card. These changes are saved in dsh’s own configuration, so they appear in the terminal and dsh Web too.

## Settings in dsh Web

Open the plugins page in dsh Web on your computer and find the dsh-lark-bot card. You can change:

- The region, app ID and app secret
- The project folder new sessions open
- The default model, parallel tasks, notifications and permissions
- The runtime mode, which is normally left as `sdk`

The model, parallel tasks and notifications apply from the next task or notification. The bot reconnects after other changes. Anything you set in a chat takes priority over these defaults.

## Bot menu and quick commands

You can pin menu buttons next to the message box in the direct chat. This needs a one-time setup in the developer console:

1. Open the developer console for [Feishu](https://open.feishu.cn/app) or [Lark](https://open.larksuite.com/app) and go to the bot’s app.
2. On the bot capability page, edit the custom bot menu and turn it on.
3. Add menu items. Set each one to push an event, and use an event key from the table below.
4. Under events and callbacks, add the custom bot menu event (`application.bot.menu_v6`).
5. Create a version and publish it. The menu appears in the direct chat after a few minutes.

| Menu name | Event key |
| --- | --- |
| Console | `menu` |
| Stop | `stop` |
| New session | `new` |
| Status | `status` |
| Models and keys | `config` |
| Permissions | `permission` |

Send the bot a direct message first, so that the menu can find your conversation.

Two more sets of permissions in the same console are optional. Publish a new version after adding them:

| Permission | What it is for |
| --- | --- |
| `im:message.reactions:write_only` | Reactions that show whether your message is waiting, in progress or read |
| `application:app_slash_command:read`<br>`application:app_slash_command:write` | A list of common commands when you type `/` |

## Environment variables

These suit automated setups. Set them before you start dsh:

```bash
export DSH_LARK_WORKSPACE="$HOME/projects/my-app"
dsh --profile dsh-lark
```

| Variable | What it does |
| --- | --- |
| `DSH_LARK_APP_ID`, `DSH_LARK_APP_SECRET` | Use an existing app and skip the QR code |
| `DSH_LARK_TENANT` | `feishu` or `lark`. The default is `feishu` |
| `DSH_LARK_WORKSPACE` | The folder new sessions open |
| `DSH_LARK_PERMISSION_DEFAULT` | Default permission: `ask`, `allow`, `deny` or `bypass` |
| `DSH_LARK_NOTIFICATION_DEFAULT` | Default notifications: `off`, `completed` or `all` |
| `DSH_LARK_SCOPE_CONCURRENCY` | Tasks each conversation may run at once |
| `DSH_LARK_RUN_TIMEOUT_MS` | Stop after this many milliseconds without progress |
| `DSH_LARK_ACCESS_DEFAULT_DENY` | Set to `true` to refuse direct chats when no one is on the allowlist |

If you use the background service, restart it from the same terminal after changing a variable:

```bash
npx dsh-lark-bot@latest service restart --profile dsh-lark
```

The [full manual](https://github.com/PlutoKeating/dsh-lark-bot/blob/main/docs/MANUAL.md) (in Chinese) lists every variable.

## Where data is stored

The bot’s settings, sessions, task records, archives and logs are in `~/.dsh-lark`. dsh keeps model settings and model keys in `~/.dsh`. Include both folders when you back up or move to another computer, and keep the copies safe, because they contain keys.
