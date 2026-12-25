---
title: Quick start
description: Connect DeepSeek Harness to Feishu or Lark with two commands and a QR code, then use it from your chats.
---

# Quick start

Install it, start it, scan a code, and give it work the way you would message a colleague.

## Before you start

- Node.js `^24.22.3 || >=26.13.1`. Run `node -v` to see your version.
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (the `dsh` command) 0.3, with a model already configured. Check in a terminal that it can answer a question.
- A Feishu or Lark account, with the app on your phone.

Linux, macOS and Windows are supported. Your computer connects out to Feishu or Lark, so you need no public address, domain or server.

## Install

```bash
npx dsh-lark-bot@latest setup --profile dsh-lark
```

This adds the plugin to a dsh profile named `dsh-lark` and installs a small guardian process. If dsh breaks, the guardian answers you in chat instead. To skip the guardian, add `--no-guardian`.

## Start and scan

```bash
dsh --profile dsh-lark
```

1. The first time you start it, the terminal shows a QR code.
2. Scan it with the Feishu or Lark app, then create or choose a bot app when prompted.
3. Once it is connected, search for the bot’s name in Feishu or Lark and open a direct chat.

The person who scans becomes an admin. The connection is saved on your computer, so you only scan once.

## Send your first message

In the direct chat, say what you want done:

```text
Take a look at this project and tell me what it does in three sentences
```

To work on a particular project, open it:

```text
/open ~/projects/my-app
```

The bot creates a group named after the project, with you in it. Say what you want done there; no @ needed. Every project has its own group, so switching projects means switching groups.

Send “menu” to open the console, where the common actions live. Next, read [Everyday use](/en/guide/features).

## Keep it online

The bot goes offline when you close the terminal. To start it whenever you log in to your computer, stop dsh in the terminal and install it as a background service:

```bash
npx dsh-lark-bot@latest service install --profile dsh-lark
```

It cannot receive messages while the computer is asleep or offline. It reconnects on its own afterwards.

## Update

An admin can send `/upgrade` in chat and confirm. The bot updates and restarts itself. You can also update from a terminal:

```bash
npx dsh-lark-bot@latest upgrade --profile dsh-lark --yes --restart
```

Restarting interrupts running tasks. Settings and sessions are kept. If you are coming from 0.19, read the [upgrade notes](https://github.com/PlutoKeating/dsh-lark-bot/blob/main/docs/UPGRADE.md) (in Chinese) first, because Node.js and dsh both need to be updated beforehand.

## Uninstall

```bash
npx dsh-lark-bot@latest service uninstall --profile dsh-lark
npx dsh-lark-bot@latest guardian uninstall
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

Skip the first command if you never installed the background service. Sessions and settings stay in `~/.dsh-lark`. Delete that folder when you no longer need them.
