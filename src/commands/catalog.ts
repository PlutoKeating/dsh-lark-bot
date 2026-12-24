export interface CommandDefinition {
  names: readonly [`/${string}`, ...Array<`/${string}`>];
  zh: string;
  en: string;
  area: 'session' | 'workspace' | 'operations' | 'policy' | 'configuration' | 'communication';
  /** Short name shown when the agent asks to run the command. */
  title: { zh: string; en: string };
  /** How the agent may run it; `false` when another tool already does the job or it would stop the agent itself. */
  agent: AgentCommandRules | false;
}

export interface AgentCommandRules {
  /** First arguments that only read, or that ask the person themselves; '' is the bare command. They need no approval. */
  direct: 'all' | readonly string[];
  /** Decides who may do what, or where credentials go: approving tools automatically does not cover it. */
  guarded?: true;
  /** First arguments that end the session the agent is working in, so they wait for its turn to end. */
  afterTurn?: 'all' | readonly string[];
}

export const COMMAND_CATALOG: readonly CommandDefinition[] = [
  {
    names: ['/menu'],
    area: 'operations', zh: '打开控制台卡片（直接发「菜单」也可以）', en: 'open the console card (sending “menu” works too)',
    title: { zh: '控制台', en: 'Console' },
    agent: { direct: 'all' },
  },
  {
    names: ['/new', '/reset', '/clear'],
    area: 'session', zh: '开始新会话', en: 'start a new session',
    title: { zh: '开始新会话', en: 'New session' },
    agent: { direct: [], afterTurn: 'all' },
  },
  {
    names: ['/newg'],
    area: 'session', zh: '`<群名>` — 新建群聊并开始独立会话', en: '`<name>` — create a group and start an independent session',
    title: { zh: '建群开新会话', en: 'New group session' },
    agent: { direct: [] },
  },
  {
    names: ['/cd'],
    area: 'workspace', zh: '`<path>` — 切换到该目录的独立会话', en: '`<path>` — switch to that directory’s independent session',
    title: { zh: '切换目录', en: 'Switch directory' },
    agent: { direct: [], afterTurn: 'all' },
  },
  {
    names: ['/ws'],
    area: 'workspace', zh: '`list|save <name>|use <name>|remove <name>` — 管理工作空间', en: '`list|save <name>|use <name>|remove <name>` — manage workspaces',
    title: { zh: '工作空间', en: 'Workspace' },
    agent: { direct: ['', 'list'], afterTurn: ['use'] },
  },
  {
    names: ['/status'],
    area: 'operations', zh: '看一眼当前状态：在忙什么、项目目录、模型、上下文用量', en: 'current state at a glance: activity, project directory, model, context used',
    title: { zh: '状态', en: 'Status' },
    agent: { direct: 'all' },
  },
  {
    names: ['/jobs'],
    area: 'operations', zh: '`[show <消息ID>|retry <消息ID>]` — 对账并重试任务', en: '`[show <message-id>|retry <message-id>]` — reconcile and retry jobs',
    title: { zh: '任务记录', en: 'Jobs' },
    agent: { direct: ['', 'list', 'show'] },
  },
  {
    names: ['/version'],
    area: 'operations', zh: '查看当前与最新版本', en: 'show installed and latest versions',
    title: { zh: '版本', en: 'Version' },
    agent: { direct: 'all' },
  },
  {
    names: ['/upgrade'],
    area: 'operations', zh: '检查并确认机器人自更新（管理员）', en: 'check and confirm a bot self-update (admin)',
    title: { zh: '更新机器人', en: 'Update the bot' },
    agent: { direct: 'all' },
  },
  {
    names: ['/restart'],
    area: 'operations', zh: '`[now]` — 重启机器人，`now` 跳过确认（管理员）', en: '`[now]` — restart the bot; `now` skips the confirmation (admin)',
    title: { zh: '重启机器人', en: 'Restart the bot' },
    agent: { direct: [''], guarded: true, afterTurn: ['now'] },
  },
  {
    names: ['/doctor'],
    area: 'operations', zh: '生成脱敏诊断包（管理员）', en: 'generate a redacted diagnostic bundle (admin)',
    title: { zh: '导出诊断包', en: 'Export diagnostics' },
    agent: { direct: [] },
  },
  {
    names: ['/resume'],
    area: 'session', zh: '查看当前会话最近上下文', en: 'show recent context for this session',
    title: { zh: '最近上下文', en: 'Recent context' },
    agent: { direct: 'all' },
  },
  {
    names: ['/compact'],
    area: 'session', zh: '把较早的对话压缩成摘要，腾出上下文', en: 'summarize the older conversation to free up context',
    title: { zh: '压缩上下文', en: 'Compact context' },
    agent: { direct: [], afterTurn: 'all' },
  },
  {
    names: ['/goal'],
    area: 'session', zh: '`[<目标>|edit <目标>|pause|resume|clear]` — 让 agent 持续推进到目标完成', en: '`[<objective>|edit <objective>|pause|resume|clear]` — keep the agent going until the objective is reached',
    title: { zh: '持续推进目标', en: 'Goal' },
    agent: false,
  },
  {
    names: ['/stop'],
    area: 'operations', zh: '终止当前 scope 的任务', en: 'stop tasks in the current scope',
    title: { zh: '停止任务', en: 'Stop tasks' },
    agent: false,
  },
  {
    names: ['/timeout'],
    area: 'operations', zh: '`[N|off|default]` — 查看或设置空闲超时', en: '`[N|off|default]` — view or set idle timeout',
    title: { zh: '无进展停止', en: 'Stop when idle' },
    agent: { direct: [''] },
  },
  {
    names: ['/concurrency'],
    area: 'operations', zh: '`[N|default]` — 查看或设置 scope 并行数', en: '`[N|default]` — view or set scope concurrency',
    title: { zh: '同时任务数', en: 'Parallel tasks' },
    agent: { direct: [''] },
  },
  {
    names: ['/permission'],
    area: 'policy', zh: '`[ask|allow|deny|bypass|default] [global|scope]` — 权限；`bypass` 全部放行（设置需管理员）', en: '`[ask|allow|deny|bypass|default] [global|scope]` — permissions; `bypass` turns every check off (admin to set)',
    title: { zh: '权限', en: 'Permissions' },
    agent: { direct: [''], guarded: true },
  },
  {
    names: ['/isolation'],
    area: 'policy', zh: '`[group|topic|member]` — 群会话隔离（设置需管理员）', en: '`[group|topic|member]` — group isolation (admin to set)',
    title: { zh: '群内会话', en: 'Group sessions' },
    agent: { direct: [''] },
  },
  {
    names: ['/role'],
    area: 'configuration', zh: '`list|show|set|clear|save|remove …` — 管理角色', en: '`list|show|set|clear|save|remove …` — manage roles',
    title: { zh: '角色', en: 'Role' },
    agent: { direct: ['', 'list', 'show'] },
  },
  {
    names: ['/notify'],
    area: 'communication', zh: '`<scope|chatId> <text>` / `list` — 跨会话通知（发送需管理员）', en: '`<scope|chatId> <text>` / `list` — cross-session notification (admin to send)',
    title: { zh: '跨会话通知', en: 'Cross-session notification' },
    agent: { direct: ['list'] },
  },
  {
    names: ['/notifications'],
    area: 'communication', zh: '`[show|off|on …]` — scope 提醒策略（支持 `sinks=`）', en: '`[show|off|on …]` — scope notification policy (supports `sinks=`)',
    title: { zh: '完成提醒', en: 'Notifications' },
    agent: { direct: ['', 'show'] },
  },
  {
    names: ['/channels'],
    area: 'configuration', zh: '`list|show|add|remove|enable|disable …` — 管理出站通知渠道（管理员）', en: '`list|show|add|remove|enable|disable …` — manage outbound notification channels (admin)',
    title: { zh: '通知渠道', en: 'Notification channels' },
    agent: { direct: ['list', 'show'], guarded: true },
  },
  {
    names: ['/replies'],
    area: 'communication', zh: '`[show|default|busy steer|queue|interrupt|set …]` — 任务进行中的消息如何处理，以及回复合并、频率与去重', en: '`[show|default|busy steer|queue|interrupt|set …]` — messages sent during a task, plus reply batching, rate, and deduplication',
    title: { zh: '中途消息与回复', en: 'Messages and replies' },
    agent: { direct: ['', 'show'] },
  },
  {
    names: ['/retention'],
    area: 'session', zh: '`[N|default]` — 会话保留条数', en: '`[N|default]` — retained live-message count',
    title: { zh: '保留条数', en: 'Retained messages' },
    agent: { direct: [''] },
  },
  {
    names: ['/archive'],
    area: 'session', zh: '`[note]|send|list|clean …` — 管理归档', en: '`[note]|send|list|clean …` — manage archives',
    title: { zh: '归档', en: 'Archives' },
    agent: { direct: ['list'] },
  },
  {
    names: ['/density'],
    area: 'configuration', zh: '`[compact|standard|detailed]` — 卡片密度', en: '`[compact|standard|detailed]` — card density',
    title: { zh: '步骤详情', en: 'Step details' },
    agent: { direct: [''] },
  },
  {
    names: ['/mode', '/effort'],
    area: 'configuration', zh: '`[quick|balanced|deep]` — 下一轮任务强度', en: '`[quick|balanced|deep]` — next-turn execution strength',
    title: { zh: '任务强度', en: 'Effort' },
    agent: { direct: [''] },
  },
  {
    names: ['/config'],
    area: 'configuration', zh: '模型 / Provider / 凭据管理卡片（`/model`、`/provider(s)`、`/key` 为同一张卡片的别名）', en: 'model / provider / credential management card (`/model`, `/provider(s)`, `/key` are aliases of the same card)',
    title: { zh: '模型与服务商', en: 'Models and providers' },
    agent: { direct: 'all' },
  },
  {
    names: ['/model'],
    area: 'configuration', zh: '`[use|default|reset|add|remove …]` — 查询与管理模型', en: '`[use|default|reset|add|remove …]` — query and manage models',
    title: { zh: '模型', en: 'Model' },
    agent: { direct: [''] },
  },
  {
    names: ['/providers', '/provider'],
    area: 'configuration', zh: '`[add|update|remove …]` — 查询与管理 provider', en: '`[add|update|remove …]` — query and manage providers',
    title: { zh: '服务商', en: 'Provider' },
    agent: { direct: [''], guarded: true },
  },
  {
    names: ['/key'],
    area: 'configuration', zh: '`list|set <引用名>|remove <引用名>` — 凭据引用；值用安全表单', en: '`list|set <reference>|remove <reference>` — credential references; values use a secure form',
    title: { zh: '凭据', en: 'Credential' },
    agent: { direct: ['', 'list', 'set'], guarded: true },
  },
  {
    names: ['/secret'],
    area: 'configuration', zh: '`status|set|remove <目标> <引用>` — 安全采集或删除密钥（管理员）', en: '`status|set|remove <target> <reference>` — securely collect or remove secrets (admin)',
    title: { zh: '密钥', en: 'Secret' },
    agent: { direct: ['status', 'set'], guarded: true },
  },
  {
    names: ['/language'],
    area: 'configuration', zh: '`show|set plain|agent <值>|reset [plain|agent|all]` — 默认语言策略（写需管理员）', en: '`show|set plain|agent <value>|reset [plain|agent|all]` — default language policy (admin writes)',
    title: { zh: '语言', en: 'Language' },
    agent: { direct: ['', 'show'] },
  },
  {
    names: ['/ask'],
    area: 'communication', zh: '`<问题>` — 发送结构化问答卡', en: '`<question>` — send a structured question card',
    title: { zh: '提问', en: 'Question' },
    agent: false,
  },
  {
    names: ['/invite'],
    area: 'policy', zh: '`user|admin|group <id>` — 管理访问白名单', en: '`user|admin|group <id>` — manage access allowlists',
    title: { zh: '访问白名单', en: 'Access list' },
    agent: { direct: ['list'], guarded: true },
  },
  {
    names: ['/help'],
    area: 'operations', zh: '显示本帮助', en: 'show this help',
    title: { zh: '帮助', en: 'Help' },
    agent: { direct: 'all' },
  },
] as const;

export function renderCommandHelp(locale: 'zh' | 'en'): string {
  const title = locale === 'zh' ? '**dsh-lark-bot 命令**' : '**dsh-lark-bot commands**';
  return [title, '', ...COMMAND_CATALOG.map((entry) =>
    `- ${entry.names.map((name) => `\`${name}\``).join(' ')} — ${locale === 'zh' ? entry.zh : entry.en}`,
  )].join('\n');
}

export function renderSkillCommandIndex(): string {
  return COMMAND_CATALOG.map((entry) =>
    `- ${entry.names.map((name) => `\`${name}\``).join(' ')}: ${entry.en}`,
  ).join('\n');
}

export function assertCommandCatalogMatches(handlerNames: readonly string[]): void {
  const catalog = new Set(COMMAND_CATALOG.flatMap((entry) => entry.names));
  const handlers = new Set(handlerNames);
  const missingHandlers = [...catalog].filter((name) => !handlers.has(name));
  const missingCatalog = [...handlers].filter((name) => !catalog.has(name as `/${string}`));
  if (missingHandlers.length || missingCatalog.length) {
    throw new Error(
      `command catalog drift: no handler=${missingHandlers.join(',') || '(none)'}; no catalog=${missingCatalog.join(',') || '(none)'}`,
    );
  }
}

export interface AgentCommand {
  line: string;
  title: CommandDefinition['title'];
  needsApproval: boolean;
  guarded: boolean;
  afterTurn: boolean;
}

/** Rules for one command line the agent wants to run; undefined when it may not run it. */
export function agentCommand(input: string): AgentCommand | undefined {
  const [name = '', first = '', ...rest] = input.trim().split(/\s+/u);
  const definition = COMMAND_CATALOG.find(({ names }) => names.some((candidate) => candidate === name));
  if (!definition || definition.agent === false) return undefined;
  const { direct, guarded, afterTurn } = definition.agent;
  // Exact spelling: `/archive LIST` is a note to the command, not the list.
  const covers = (arguments_: 'all' | readonly string[] | undefined): boolean =>
    arguments_ === 'all' || arguments_?.includes(first) === true;
  return {
    line: [name, first, ...rest].filter(Boolean).join(' '),
    title: definition.title,
    needsApproval: !covers(direct),
    guarded: guarded === true,
    afterTurn: covers(afterTurn),
  };
}

/** Usage of everything the agent may run, one line per command. */
export function renderAgentCommandUsage(): string[] {
  return COMMAND_CATALOG
    .filter(({ agent }) => agent !== false)
    .map(({ names, en }) => `${names.join(' | ')} ${en.replaceAll('`', '')}`);
}
