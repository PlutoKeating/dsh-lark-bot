---
title: Troubleshooting
description: What to do when the bot is silent, buttons don’t work or dsh won’t start.
---

# Troubleshooting

Send `/status` first. If nothing comes back, check the computer that runs the bot.

## The bot does not respond

On the computer that runs the bot, run:

```bash
npx dsh-lark-bot@latest doctor
```

It checks the installation, the model settings and whether dsh can start. Then go through this list:

1. Is dsh running? The bot goes offline when you close the terminal, unless you [installed the background service](/en/guide/quickstart#keep-it-online).
2. Is the computer asleep or offline?
3. In a group, did you mention the bot? Project groups need no mention once that is turned on; in other groups it only handles messages that mention it.
4. Are you or the group on the allowlist? See [Who can use it](/en/guide/security#who-can-use-it). Restart the bot after changing the list.

If you use the background service, view its log like this:

```bash
npx dsh-lark-bot@latest service logs --profile dsh-lark -n 200
```

## dsh won’t start

The guardian process installed with the bot takes over the chat after dsh goes offline. An admin can send `/safemode` in Feishu or Lark to enter a safe mode that loads only the core components. From there you can:

- Describe the problem and let it help you find and fix the cause.
- Send `/safemode plugins` to see which plugins are installed.
- Send `/safemode stop` to stop what it is working on.
- Send `/safemode exit` to start the full dsh again.

The guardian runs on the same computer as dsh, so it cannot respond when that computer is off or offline.

## Buttons do nothing

If messages work but no button does, the app probably has card callbacks turned off. Open the app in the developer console, go to events and callbacks, add `card.action.trigger` to the callback settings, then create a version and publish it.

If only one card does nothing, it may have been handled already or expired. Use the latest card.

## Reactions, the menu or quick commands are missing

These need extra app permissions or events. See [Bot menu and quick commands](/en/guide/configuration#bot-menu-and-quick-commands). Permission changes take effect after you publish a new version. Quick commands are registered when the bot starts, so restart it once after publishing.

## The QR code won’t scan

Make the terminal window larger so that the whole code is visible, then start again. If you already have an app, you can supply its credentials through [environment variables](/en/guide/configuration#environment-variables) and skip the code.

## A task stopped halfway

- If the card says it is waiting, look for a question, plan or approval you have not answered.
- A task stops by itself after a while without progress, 5 minutes by default. You can raise this in Settings in the console.
- After a restart or crash, tasks that had not started continue automatically. Tasks that had started are marked as interrupted and are not repeated on their own. Send `/jobs` to see them and `/jobs retry <message-id>` to try again.

## The model returns an error

Send `/config` to check the current model and key. Then run dsh directly in a terminal and confirm that the same model works.

If the error appears when you send an image, switch to a model that supports images.

## Do I need a server or public address?

No. Your computer connects out to Feishu or Lark. An ordinary home or office network is enough.

## Where does my code go?

Your code stays on your computer. Content the bot reads for a task is sent to the model service you configured in dsh, and chat messages travel through Feishu or Lark. This project has no servers. See the [privacy policy](/en/privacy).

## Report a problem

An admin can send `/doctor` to get diagnostics with sensitive details removed. Check the contents, then describe what you did and what you saw in [GitHub Issues](https://github.com/PlutoKeating/dsh-lark-bot/issues).
