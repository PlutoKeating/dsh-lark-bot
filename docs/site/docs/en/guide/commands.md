---
title: Commands
description: Commands you can use with dsh-lark-bot in chat and in a terminal.
---

# Commands

You can do most things by pressing buttons in the console, which opens when you send “menu”. Use this page to look up a command.

Send commands in the chat. In a group, mention the bot first. Parts in square brackets are optional, and a vertical bar means choose one. Send `/help` for the full list in your version.

## Most used

| Command | What it does |
| --- | --- |
| `/menu` | Open the console. Sending “menu” works too |
| `/new` or `/reset` | Start a new session |
| `/stop` | Stop tasks in this conversation |
| `/status` | Current state at a glance: activity, project directory, model, context used |
| `/help` | List all commands |

## Sessions

| Command | What it does |
| --- | --- |
| `/compact` | Summarize the older conversation to free up context |
| `/newg <name>` | Create a group with its own session |
| `/resume` | Show recent context |
| `/retention [N\|default]` | Set how many messages a session keeps |
| `/archive [note]` | Archive and export this session |
| `/archive list` | List archives |
| `/archive send <id>` | Send an archive again |
| `/archive clean` | Remove archives that are past the limits |

## Project folders

| Command | What it does |
| --- | --- |
| `/cd <path>` | Switch to the session for a folder |
| `/ws list` | List saved folders |
| `/ws save <name>` | Save the current folder under a name |
| `/ws use <name>` | Switch to a saved folder |
| `/ws remove <name>` | Remove the saved name. The folder is not deleted |

## Tasks

| Command | What it does |
| --- | --- |
| `/goal <objective>` | Keep the agent going, turn after turn, until the objective is reached |
| `/goal` | Show progress |
| `/goal pause\|resume\|clear` | Pause, continue or clear the goal |
| `/goal edit <objective>` | Change the goal |
| `/replies busy steer\|queue\|interrupt` | Messages during a task: join, wait or interrupt |
| `/replies [show\|default\|set …]` | View or set how replies are combined, spaced out and deduplicated |
| `/mode [quick\|balanced\|deep]` | Set effort. `/effort` is the same |
| `/density [compact\|standard\|detailed]` | Set how much the process card shows |
| `/concurrency [N\|default]` | Set how many tasks may run at once |
| `/timeout [N\|off\|default]` | Stop after this many minutes without progress |
| `/jobs` | List task records |
| `/jobs show <message-id>` | Show one task |
| `/jobs retry <message-id>` | Retry a failed or interrupted task |
| `/ask <question>` | Send a question card |

Only admins, the group owner and group admins can change `/replies` settings.

## Models and roles

| Command | What it does |
| --- | --- |
| `/config` | Open the card for models, model services and keys |
| `/model [use\|default\|reset\|add\|remove …]` | View and switch models |
| `/providers`, `/provider [add\|update\|remove …]` | View and manage model services |
| `/key list\|set\|remove <name>` | Manage keys. You enter the value in a secure form |
| `/secret status\|set\|remove <target> <name>` | Collect or remove other secrets (admin) |
| `/role list\|show\|set\|clear\|save\|remove …` | Manage roles. Saving and removing need an admin |

Anyone can change the model for the current conversation with `/model use`. Changing the default model, model services and keys needs an admin.

## Permissions

| Command | What it does |
| --- | --- |
| `/permission [ask\|allow\|deny\|bypass\|default] [global]` | View or set permissions. Add `global` to change the default for all conversations |
| `/invite user\|admin\|group <id>` | Allow a user or group, or add an admin |
| `/invite list` | Show who is allowed |
| `/invite remove user\|group <id>` | Remove a user or group |
| `/isolation [group\|topic\|member]` | Split group sessions by group, topic or member |

Everything here except viewing needs an admin. See [Security and permissions](/en/guide/security) for what each option means.

## Notifications

| Command | What it does |
| --- | --- |
| `/notifications [show\|on …\|off\|default]` | Set notifications for this conversation |
| `/channels list\|show\|add\|remove\|enable\|disable …` | Manage channels to other apps (admin) |
| `/notify list` | List conversations the bot knows |
| `/notify <conversation> <text>` | Send a message to another conversation (admin) |

## Maintenance

| Command | What it does |
| --- | --- |
| `/version` | Show the installed and latest versions |
| `/upgrade` | Check for an update and confirm it (admin) |
| `/restart` | Restart the bot. It reports back when it is done (admin) |
| `/doctor` | Export diagnostics with sensitive details removed (admin) |
| `/language …` | Set the language of notices and answers. Changes need an admin |

`/safemode` works only when dsh is offline and the guardian has taken over. See [Troubleshooting](/en/guide/troubleshooting).

## Terminal commands

Run these on the computer that runs the bot, with `npx dsh-lark-bot@latest` in front:

| Command | What it does |
| --- | --- |
| `setup --profile dsh-lark` | Install |
| `upgrade --profile dsh-lark --yes` | Update. Add `--restart` to restart right away |
| `doctor` | Check the installation and connection |
| `service install\|status\|logs\|restart\|stop\|start\|uninstall` | Manage the background service |
| `guardian install\|status\|uninstall` | Manage the guardian process |
| `bot add\|list\|status\|remove` | Manage additional bots |

For every option, see the [full manual](https://github.com/PlutoKeating/dsh-lark-bot/blob/main/docs/MANUAL.md) (in Chinese).
