import { useData } from 'vitepress';
import { computed, type ComputedRef } from 'vue';

export const REPO = 'https://github.com/PlutoKeating/dsh-lark-bot';
export const INSTALL = 'npx dsh-lark-bot@latest setup --profile dsh-lark';
export const START = 'dsh --profile dsh-lark';

export interface Cell { title: string; text: string; note?: string; href?: string }

const zh = {
  prefix: '',
  skip: '跳到正文',
  nav: { label: '主导航', highlights: '亮点', docs: '文档', other: 'EN', theme: '浅色主题' },
  footer: '站点信息',
  home: '首页',
  crumbs: '面包屑导航',
  missing: { title: '这一页不存在', text: '链接可能已经改动。' },
  docs: {
    menu: '全部文档',
    outline: '本页内容',
    groups: [
      { title: '开始', items: [['quickstart', '快速开始'], ['features', '日常使用'], ['commands', '命令速览']] },
      { title: '设置', items: [['configuration', '配置'], ['security', '安全与权限'], ['notification-sinks', '转发通知到其他应用']] },
      { title: '帮助', items: [['troubleshooting', '排障与常见问题']] },
    ],
  },
  hero: {
    title: '在飞书里写代码',
    lead: 'dsh-lark-bot 把你电脑上的 DeepSeek Harness 接进飞书和 Lark。发条消息它就开工，过程看得见，随时能插话。',
    start: '快速开始',
    source: '查看源代码',
    meta: '开源免费 · 在你自己的电脑上运行 · 没有后端服务',
  },
  chat: {
    label: '对话示意',
    name: '项目群',
    ask: '登录页在手机上错位了，修一下',
    first: '我先看看登录页的布局。',
    cardOne: { title: '✅ 3 步 · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: '原因找到了：表单写死了 480px 宽。我改成自适应，再跑一遍测试。',
    interject: '顺便把按钮也调大一点',
    received: '任务进行中发来，已插入',
    cardTwo: { title: '✅ 4 步 · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['bash', 'pnpm test'], ['bash', 'git diff --stat']] },
    last: '改好了。表单在小屏上会占满宽度，按钮高度从 36px 调到 44px，测试全部通过。',
    note: '示意对话，内容因任务和模型而异。',
  },
  highlights: {
    title: '像和同事聊天一样',
    lead: '它说的每句话都是一条正常消息，工具调用收进卡片。想看细节就展开，不想看就往下读。',
    cells: [
      { title: '随时插话', text: '任务做到一半想改主意，直接发消息。它会在下一步之前读到，不用等任务结束。', href: '/guide/features' },
      { title: '点按钮就行', text: '发“菜单”打开控制台：停止、新会话、换项目、换模型、改权限，都在一张卡片里。', href: '/guide/features' },
      { title: '一次做几件事', text: '每个群、每个话题各有自己的上下文和项目目录，几项任务可以同时进行。', href: '/guide/features' },
    ] satisfies Cell[],
  },
  control: {
    title: '放行多少，你来定',
    lead: '只有管理员能改权限，改完立即生效，正在运行的任务也一样。',
    cells: [
      { title: '每次询问', text: '默认方式。动手前先给你看计划，有风险的命令弹出卡片，由你允许或拒绝。', href: '/guide/security' },
      { title: '自动允许', text: '命令不再逐条询问。重要改动仍会先给计划，文件沙箱照常生效。', href: '/guide/security' },
      { title: '全部放行', text: '不问计划、不问命令，也不受沙箱限制。只在你完全信任的环境里打开。', href: '/guide/security' },
    ] satisfies Cell[],
  },
  local: {
    title: '一切都在你的电脑上',
    lead: '本项目没有服务器，也不要求注册账号。消息经飞书送达，代码留在本机，模型用你自己在 dsh 里配置的。',
    cells: [
      { title: '不用公网', text: '本机主动连接飞书。不需要域名、服务器或内网穿透。', href: '/guide/quickstart' },
      { title: '崩溃了也有回应', text: 'dsh 起不来时，独立的守护进程会接管对话，陪你在安全模式里修好它。', href: '/guide/troubleshooting' },
      { title: '代码公开', text: '以 AGPL-3.0 许可证开源。每一行都能查看、修改和自己构建。', href: '/about' },
    ] satisfies Cell[],
  },
  close: { title: '两条命令，扫码就用', note: '需要 Node.js 24 和已经配置好的 DeepSeek Harness。第二条命令会显示二维码，用飞书扫一扫。', copy: '复制', copied: '已复制', docs: '查看安装步骤' },
};

const en: typeof zh = {
  prefix: '/en',
  skip: 'Skip to content',
  nav: { label: 'Main', highlights: 'Highlights', docs: 'Docs', other: '中文', theme: 'Light theme' },
  footer: 'Site information',
  home: 'Home',
  crumbs: 'Breadcrumb',
  missing: { title: 'Page not found', text: 'The link may have changed.' },
  docs: {
    menu: 'All docs',
    outline: 'On this page',
    groups: [
      { title: 'Start', items: [['quickstart', 'Quick start'], ['features', 'Everyday use'], ['commands', 'Commands']] },
      { title: 'Set up', items: [['configuration', 'Configuration'], ['security', 'Security and permissions'], ['notification-sinks', 'Forward notifications']] },
      { title: 'Help', items: [['troubleshooting', 'Troubleshooting']] },
    ],
  },
  hero: {
    title: 'Code from your chat',
    lead: 'dsh-lark-bot connects the DeepSeek Harness on your computer to Feishu and Lark. Send a message and it gets to work. Follow along, and step in whenever you like.',
    start: 'Get started',
    source: 'View the source',
    meta: 'Free and open source · Runs on your computer · No backend service',
  },
  chat: {
    label: 'Example conversation',
    name: 'Project group',
    ask: 'The login page breaks on phones. Can you fix it?',
    first: 'Let me look at the login page layout first.',
    cardOne: { title: '✅ 3 steps · 12s', steps: [['read', 'src/pages/login.tsx'], ['grep', 'min-width'], ['read', 'src/styles/form.css']] },
    second: 'Found it: the form has a fixed width of 480px. I’ll make it fluid and run the tests.',
    interject: 'Make the buttons a bit bigger too',
    received: 'Sent mid-task, already inserted',
    cardTwo: { title: '✅ 4 steps · 38s', steps: [['edit', 'src/styles/form.css'], ['edit', 'src/components/button.css'], ['bash', 'pnpm test'], ['bash', 'git diff --stat']] },
    last: 'Done. The form now fills small screens, buttons grew from 36px to 44px, and all tests pass.',
    note: 'An illustration. Results depend on the task and model.',
  },
  highlights: {
    title: 'Like chatting with a colleague',
    lead: 'Everything it says arrives as a normal message. Tool calls fold into a card you can open for details or scroll past.',
    cells: [
      { title: 'Step in any time', text: 'Changed your mind halfway? Send a message. The agent reads it before its next step, without waiting for the task to end.', href: '/guide/features' },
      { title: 'Tap, don’t type', text: 'Send “menu” to open the console: stop, start fresh, open projects, switch models, and change permissions from one card.', href: '/guide/features' },
      { title: 'Several things at once', text: 'Every group and topic keeps its own context and project folder, so tasks can run side by side.', href: '/guide/features' },
    ],
  },
  control: {
    title: 'You decide what it may do',
    lead: 'Only admins can change permissions. Changes apply immediately, including to tasks already running.',
    cells: [
      { title: 'Ask every time', text: 'The default. You see a plan before work starts, and risky commands wait for you to allow or reject them.', href: '/guide/security' },
      { title: 'Allow automatically', text: 'Commands stop asking one by one. Major changes still start with a plan, and the file sandbox stays on.', href: '/guide/security' },
      { title: 'Bypass all permissions', text: 'No plan approval, no command approval, no sandbox. Use it only in an environment you fully trust.', href: '/guide/security' },
    ],
  },
  local: {
    title: 'It all runs on your computer',
    lead: 'This project has no servers and no accounts. Messages travel through Feishu or Lark, your code stays on your machine, and the model is the one you configured in dsh.',
    cells: [
      { title: 'No public address', text: 'Your computer connects out to Feishu or Lark. You need no domain, server or tunnel.', href: '/guide/quickstart' },
      { title: 'Still there after a crash', text: 'When dsh cannot start, a separate guardian process takes over the chat and helps you repair it in safe mode.', href: '/guide/troubleshooting' },
      { title: 'Open code', text: 'Licensed under AGPL-3.0. Read it, change it, and build it yourself.', href: '/about' },
    ],
  },
  close: { title: 'Two commands and a QR code', note: 'You need Node.js 24 and a configured DeepSeek Harness. The second command shows a QR code to scan with Feishu or Lark.', copy: 'Copy', copied: 'Copied', docs: 'See installation steps' },
};

export function useText(): ComputedRef<typeof zh> {
  const { lang } = useData();
  return computed(() => (lang.value === 'en' ? en : zh));
}
