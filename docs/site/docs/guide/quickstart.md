---
title: 快速开始
description: 用两条命令把 DeepSeek Harness 接进飞书或 Lark，扫码后就能在聊天里使用。
---

# 快速开始

安装、启动、扫码，然后像给同事发消息一样给它派活。

## 准备

- Node.js `^24.22.3 || >=26.13.1`。用 `node -v` 查看当前版本。
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（命令名 `dsh`）0.3，并且已经配置好模型。先在终端里确认它能正常回答问题。
- 一个飞书或 Lark 账号，手机上装好 App。

支持 Linux、macOS 和 Windows。你的电脑主动连接飞书，不需要公网地址、域名或服务器。

## 安装

```bash
npx dsh-lark-bot@latest setup --profile dsh-lark
```

这条命令把插件装进一个名为 `dsh-lark` 的 dsh 配置，并安装一个小的守护进程。dsh 出故障时，守护进程会接替它在飞书里回应你。不想安装守护进程，就在命令末尾加 `--no-guardian`。

## 启动并扫码

```bash
dsh --profile dsh-lark
```

1. 第一次启动时，终端会显示二维码。
2. 用飞书或 Lark App 扫码，按提示创建或选择一个机器人应用。
3. 绑定完成后，在飞书或 Lark 里搜索机器人的名字，打开私聊。

扫码的人自动成为管理员。绑定信息保存在本机，以后启动不用再扫。

## 发第一条消息

打开和机器人的私聊，直接说要做什么：

```text
看看这个项目是做什么的，用三句话告诉我
```

想让它处理某个项目，就打开它：

```text
/open ~/projects/my-app
```

机器人会建一个以项目命名的群，把你拉进去。进群直接说要做什么，不用 @。每个项目一个群，换项目就换群。

发“菜单”可以打开控制台，常用操作都在里面。接下来看[日常使用](/guide/features)。

## 让它一直在线

关掉终端，机器人就会下线。想让它随电脑登录自动启动，先停止终端里的 dsh，再把它装成后台服务：

```bash
npx dsh-lark-bot@latest service install --profile dsh-lark
```

电脑睡眠或断网时收不到消息，恢复后会自动重连。

## 更新

管理员在飞书里发 `/upgrade`，确认后自动更新并重启。也可以在终端里执行：

```bash
npx dsh-lark-bot@latest upgrade --profile dsh-lark --yes --restart
```

重启会中断正在进行的任务，设置和会话会保留。从 0.19 更新前，请先读[升级说明](https://github.com/PlutoKeating/dsh-lark-bot/blob/main/docs/UPGRADE.md)，Node.js 和 dsh 都要先升级。

## 卸载

```bash
npx dsh-lark-bot@latest service uninstall --profile dsh-lark
npx dsh-lark-bot@latest guardian uninstall
dsh plugin --profile dsh-lark remove dsh-lark-bot
```

没有装过后台服务，就跳过第一条。会话和设置留在 `~/.dsh-lark`，确认不再需要后可以自己删除。
