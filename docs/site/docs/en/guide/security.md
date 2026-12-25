---
title: Security and permissions
description: Choose between four permission levels, decide who can use the bot, and see where keys are stored and where to download.
---

# Security and permissions

The bot can read and write files and run commands on your computer, so decide who may use it and what it must ask you about.

## Four permission levels

Send “menu” and pick Permissions under More. You can change this conversation or the global default. Only admins can do this. Changes apply immediately, including to a running task.

| Permission | Plan approval | Approval for each action | File sandbox |
| --- | --- | --- | --- |
| Ask every time (default) | Required | Asks you about risky actions | On |
| Allow automatically | Required | Approved automatically | On |
| Always deny | Tools are blocked | Tools are blocked | On |
| Bypass all permissions | Skipped | Skipped | Off |

The file sandbox is a protection built into dsh that limits where commands can make changes.

The agent follows the same setting when it changes the bot’s settings. Ask every time: it sends a card first. Auto-allow: it changes them directly, except permissions, the allowlist, model services, keys and notification channels, which still need your approval. Bypass: it never asks. Always deny: it can’t change anything. Settings reserved for admins still need an admin.

The matching commands are `/permission ask`, `allow`, `deny` and `bypass`. Add `global` to change the global default. `/permission default` makes this conversation follow the global default again.

## Risks of bypassing permissions

::: danger Use it only in an environment you fully trust
With this on, the bot can change any file your account can change and run any command on this computer without asking. Anyone who can message the bot can in effect operate the computer. Harmful content in a web page, code or a file could also trick it into running damaging commands.
:::

If you need it:

- Turn it on for a single direct chat and leave the global default alone.
- Run the bot in a virtual machine, a container or a separate computer.
- Switch back to “Ask every time” when you are done.

## What to check when approving

With “Ask every time”, the bot shows a plan first and begins only after you approve it. For a risky command it sends another card with the tool, its arguments and the reason.

- “Allow” covers that one action.
- After a rejection, the bot drops the action and finds another way that fits your request.
- “Never ask again here” switches this conversation to “Bypass all permissions” and needs an admin.

Approval cards in a group are visible to its members, and any member who can use the bot can press the buttons. Keep sensitive work in a direct chat.

## Who can use it

The person who scans the QR code becomes an admin. Admins decide who else is allowed:

```text
/invite user ou_xxx
/invite admin ou_xxx
/invite group oc_xxx
/invite list
/invite remove user ou_xxx
```

Changes take effect at once, without a restart.

- The user list controls direct chats. After you scan, only you are on it, and the bot does not respond to direct messages from anyone else.
- The group list controls groups. While it is empty, the bot works in any group it belongs to. Once you add a group, only listed groups work.
- In an allowed group, every member can direct the bot, and in a project group without even mentioning it. Do not add it to a group you don’t trust, or people you don’t trust to a project group.

`/notify list` shows the conversations and group IDs the bot knows.

If you have never scanned a code and only supplied app credentials through environment variables, the bot has no admin, and anyone who can find it can message it directly. Fill in `allowedUsers` and `admins` under `access` for your profile in `~/.dsh-lark/config.json`, then restart.

## Where keys are stored

| Item | Location |
| --- | --- |
| Feishu or Lark app secret | `~/.dsh-lark` |
| Credentials for notifications to other apps | `~/.dsh-lark` |
| Model keys | `~/.dsh/.credentials.yaml` |

On Linux and macOS, only your system account can read these files.

When you add a model key with `/key set` or from Switch model in the console, a password form opens. What you enter travels through Feishu or Lark to your computer. It is not sent to the model or written to sessions, logs or diagnostics. Never paste a key straight into the chat.

## Download only from official channels

- Source code: [github.com/PlutoKeating/dsh-lark-bot](https://github.com/PlutoKeating/dsh-lark-bot)
- npm packages: [dsh-lark-bot](https://www.npmjs.com/package/dsh-lark-bot) and [dsh-feishu-bot](https://www.npmjs.com/package/dsh-feishu-bot), with identical contents

::: warning There is no .exe installer
This project never offers an .exe or any “download and run” installer. If you come across one that uses this project’s name, do not run it.
:::
