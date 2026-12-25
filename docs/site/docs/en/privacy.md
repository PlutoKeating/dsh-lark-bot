---
layout: info
title: Privacy Policy
description: dsh-lark-bot has no backend service. Its maintainer does not collect, and cannot access, your messages, code or keys.
---

Effective date: December 22, 2026

dsh-lark-bot is an open source tool that runs on your own computer and is maintained by PlutoKeating as an individual. We operate no backend service, collect no personal information, and cannot access your messages, code or keys. The program contains no analytics, tracking or advertising.

## What stays on your computer

The program keeps the data it needs on your computer, in `~/.dsh-lark` by default. This includes bot credentials, session and task records, settings, archives and logs. DeepSeek Harness keeps its own data in its own directory. You control these files, and deleting the directory removes them.

## Services the program connects to

The program connects to the services below directly from your computer. The data does not pass through us.

- **Feishu or Lark**: to send and receive messages, cards and files, and to create and configure the bot app. What you write in chat and what the bot replies travels through that platform and is stored there.
- **The model service you configured in DeepSeek Harness**: to process your messages and the file contents the agent reads for a task.
- **npm**: to look up new versions, and to download one after you confirm an upgrade.
- **models.dev**: to read a public model catalog, which tells whether a model can read images.
- **Notification channels you turn on**: such as Telegram, WeCom, WeChat or QQ. The program sends notifications there only after you configure them. A notification holds the project folder name, a short excerpt of the request and of the result, with recognizable secrets removed.

Commands the agent runs for a task may also use the network, depending on the task and your permission settings. Each service handles data under its own privacy policy.

## Other people in group chats

When you add the bot to a group, it processes the messages members send to it. In a project group that includes messages that do not mention it, which go to the model service you configured. It reads the member list of project groups so that only people in the group see what happens there. It may also read recent group messages for context. Please let members know the bot is there, and follow your organization’s rules.

## Visiting this website

This website is a set of static pages. It requires no sign-in, sets no cookies and loads no analytics scripts. It is hosted by Cloudflare, which processes the request details needed to deliver pages, such as your IP address and the path you visit. See the [Cloudflare Privacy Policy](https://www.cloudflare.com/privacypolicy/). Your light or dark theme choice is stored in your own browser.

## Information you choose to share

Issues and comments you post on GitHub are public and stored by GitHub. Before attaching a diagnostic bundle or log, check it for anything you do not want to make public.

## Changes

When this policy changes, we update this page and its effective date. Earlier versions are available in the [source repository](https://github.com/PlutoKeating/dsh-lark-bot). If you have questions, please open an issue on [GitHub](https://github.com/PlutoKeating/dsh-lark-bot/issues).
