---
title: Everyday use
description: Follow progress, step in mid-task, use the console, and work on several things at once.
---

# Everyday use

Say what you want, watch it work, and add to the request whenever something comes to mind.

## Read its replies

Everything the bot writes arrives as a normal message. The work it does in between, such as reading files, editing code and running commands, is collected in a card.

- While a task runs, the card’s title says what it is doing right now and for how long. When it ends, the title shows the number of steps and the total time. Open it to see each step.
- There is a Stop button at the bottom.
- Short answers that need no tools have no card.

To see more or less in the card, open Settings in the console and change “Step details” to Brief, Standard or Detailed.

You can send it images and files, and it can send finished files back to the chat.

## Step in any time

Keep sending messages while a task is running. The bot reads them before its next step, without waiting for the task to end. For example:

> Make the buttons a bit bigger too

A reaction on your message shows whether it is waiting, being worked on or already read. If you see no reactions, check [Troubleshooting](/en/guide/troubleshooting).

If you don’t want new messages to join the running task, open Settings in the console and change “Messages mid-task”:

| Option | What happens |
| --- | --- |
| Tell it now | The default. Read before the next step |
| Wait | Handled as a new task, which starts right away if a parallel slot is free |
| Interrupt | Stops the current task and starts the new one |

## Answer its questions

When it is unsure, the bot sends a question card. Before a larger change, it shows you a plan. You can press a button or type a reply.

- For a question, whatever you type is the answer.
- For a plan, reply “ok” or “approve” to begin. Anything else is treated as a change request.

A card you have dealt with turns into its result, so you can look back later. Your [permission settings](/en/guide/security) decide which actions need your approval.

## Open the console

Send “menu” and the bot replies with a console card. It also sends one when you add it to a group. There is one button per row, so you can hit it with your thumb while walking.

| Where | What it does |
| --- | --- |
| Stop | Appears while a task is running |
| New session | Start over with a clean context |
| Open a project | Go to the group of a project, or create it |
| Switch model | Change models and manage model services and keys |
| More | Permissions, settings, sessions and archives, role, status, jobs, updates and diagnostics |

You can also pin common actions to a menu next to the message box. See [Configuration](/en/guide/configuration#bot-menu-and-quick-commands).

## Do several things at once

Each group and each topic has its own context. Different projects run side by side in their own groups; for another job in the same project, start a new topic, or just say “start another one and look into the login error” and the bot opens the topic itself. You can hand out work from the direct chat too: “have my-app look into the login error” goes to the my-app group.

A single conversation can run tasks in parallel too. Set “Messages mid-task” to Wait, then choose the number of “Parallel tasks” under More settings. The default is 2.

Tasks of one project share its folder, so you see every change at once. When two jobs would edit the same files, tell the agent to “use a separate worktree”.

Groups use one session per topic by default. An admin can switch to one for the whole group or one per member under Settings → More settings.

## One group per project

Press Open a project in the console, or send `/open ~/projects/app`. The bot creates a group named after the project, with you in it; opening the project again takes you back to the same group. A project you have used can be opened by name, as in `/open app`.

Say what you want done in the group; no @ needed. To switch projects, switch groups. Tasks already running carry on.

Bots created by older versions lack one permission. The first message in the group then has a “Stop needing @” button: open it and confirm once.

## See every project in the direct chat

Send “menu” in the direct chat with the bot, and one card shows every project with news. Those waiting for you come first, and a tap takes you to the group. The card updates itself when something changes.

When a project needs your approval or answer, its group moves to the top of your chat list until you have dealt with it.

## Let the agent change settings

Just say it: “use a stronger model”, “think harder about this one”, “make this the default model”. The agent can change whatever commands and cards can, and may suggest a change when the task needs one. Model, permissions, effort, role and timeout apply to the task that is running; starting a new session waits until the turn ends.

Your [permission setting](/en/guide/security) decides whether it asks first. When it does, a “Change these settings?” card shows the reason and the exact changes, with Approve and Decline.

## Use your dsh plugins

Plugins and MCP servers installed in your other dsh profiles, such as dsh Web, also work for the agent in Feishu. New ones apply from the next message. `npx dsh-lark-bot@latest doctor` shows whether each plugin loaded, and why not.

## Give it a role

A role is a fixed set of instructions, such as “review code, don’t change files”. An admin saves it first:

```text
/role save reviewer Reviewer --persona Review code and point out problems. Do not modify files.
```

Then switch to it under More → Role in the console. A role applies to the current conversation only. Add `--model` to choose the model it uses. A role is guidance, not a restriction. To block actions, use [permissions](/en/guide/security).

## Use more than one bot

To have several bots with different jobs in one group, add another from a terminal:

```bash
npx dsh-lark-bot@latest bot add reviewer
```

Scan the code to get a separate bot with its own sessions, model and keys. Add both to the same group and they can hand work to each other with @ mentions. If no person joins in, they stop after 6 handoffs in a row by default.

## Save and export conversations

Send `/archive`, or press “Archive and export” under More → Sessions and archives in the console. The bot saves the conversation and sends it to you as files.

Each conversation keeps its 40 most recent messages by default. Older ones are archived on your computer automatically. Send `/archive list` to see your archives.

## Background work and notifications

When something the bot started in the background finishes, the result comes back to the chat it started from.

To hear from it while you are away, turn on “Notify when done” in Settings. It mentions you when a task completes, fails or has waited too long for approval. You can also [forward notifications](/en/guide/notification-sinks) to other apps.
