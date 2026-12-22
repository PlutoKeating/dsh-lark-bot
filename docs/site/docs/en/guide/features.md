---
title: Everyday use
description: Follow progress, step in mid-task, use the console, and work on several things at once.
---

# Everyday use

Say what you want, watch it work, and add to the request whenever something comes to mind.

## Read its replies

Everything the bot writes arrives as a normal message. The work it does in between, such as reading files, editing code and running commands, is collected in a card.

- The card’s title shows the number of steps, the time taken and any steps that failed. Open it to see each step.
- The card updates as work continues and has a Stop button at the bottom.
- Short answers that need no tools have no card.

To see more or less in the card, open Settings in the console and change “Process card detail”. You can show tool names only, tools and arguments, or output as well.

You can send it images and files, and it can send finished files back to the chat.

## Step in any time

Keep sending messages while a task is running. The bot reads them before its next step, without waiting for the task to end. For example:

> Make the buttons a bit bigger too

A reaction on your message shows whether it is waiting, being worked on or already read. If you see no reactions, check [Troubleshooting](/en/guide/troubleshooting).

If you don’t want new messages to join the running task, open Settings in the console and change “Messages during a task”:

| Option | What happens |
| --- | --- |
| Join the running task | The default. Read before the next step |
| Wait until it finishes | Handled as a new task, which starts right away if a parallel slot is free |
| Interrupt and start this | Stops the current task and starts the new one |

## Answer its questions

When it is unsure, the bot sends a question card. Before a larger change, it shows you a plan. You can press a button or type a reply.

- For a question, whatever you type is the answer.
- For a plan, reply “ok” or “approve” to begin. Anything else is treated as a change request.

A card you have dealt with turns into its result, so you can look back later. Your [permission settings](/en/guide/security) decide which actions need your approval.

## Open the console

Send “menu” and the bot replies with a console card. It also sends one when you add it to a group.

| Button | What it does |
| --- | --- |
| Stop, New session, Status | Stop the task, start over with a clean context, or see what is going on |
| Workspace | Switch or save project folders |
| Model | Change models and manage model services and keys |
| Permissions | Choose which actions need your approval |
| Session | See recent context, archive and export, or create a new group |
| Role | Switch between saved roles |
| Settings | Mid-task messages, effort, card detail, notifications, timeout and more |
| Jobs, Maintenance | See task records, update the bot, or export diagnostics |

You can also pin common actions to a menu next to the message box. See [Configuration](/en/guide/configuration#bot-menu-and-quick-commands).

## Do several things at once

Each group and each topic has its own context and project folder. The simplest approach is one topic per job, or a new group created from Session in the console.

A single conversation can run tasks in parallel too. Set “Messages during a task” to wait, then choose the number of “Parallel tasks”. The default is 2.

If the project folder is a Git repository, the bot prepares a separate working copy for each conversation, so tasks do not overwrite each other’s files.

Groups use one session per topic by default. An admin can switch to one for the whole group or one per member in Settings.

## Switch projects

Enter a folder path under Workspace in the console, or send `/cd ~/projects/app`. Give folders you use often a name, and you can pick them from a list later.

Each folder keeps its own context, so you can switch back and carry on. Switching stops any task still running in the previous folder.

## Give it a role

A role is a fixed set of instructions, such as “review code, don’t change files”. An admin saves it first:

```text
/role save reviewer Reviewer --persona Review code and point out problems. Do not modify files.
```

Then switch to it under Role in the console. A role applies to the current conversation only. Add `--model` to choose the model it uses. A role is guidance, not a restriction. To block actions, use [permissions](/en/guide/security).

## Use more than one bot

To have several bots with different jobs in one group, add another from a terminal:

```bash
npx dsh-lark-bot@latest bot add reviewer
```

Scan the code to get a separate bot with its own sessions, model and keys. Add both to the same group and they can hand work to each other with @ mentions. If no person joins in, they stop after 6 handoffs in a row by default.

## Save and export conversations

Send `/archive`, or press “Archive and export” under Session in the console. The bot saves the conversation and sends it to you as files.

Each conversation keeps its 40 most recent messages by default. Older ones are archived on your computer automatically. Send `/archive list` to see your archives.

## Background work and notifications

When something the bot started in the background finishes, the result comes back to the chat it started from.

To hear from it while you are away, turn on “Notify when done” in Settings. It mentions you when a task completes, fails or has waited too long for approval. You can also [forward notifications](/en/guide/notification-sinks) to other apps.
