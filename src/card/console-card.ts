import { randomUUID } from 'node:crypto';
import type { ExecutionMode } from '../bot/execution-mode-store.js';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import type { BusyMode } from '../bot/reply-policy-store.js';
import type { CardDensity } from './density.js';
import { localizedCard, type CardLocale } from './i18n.js';

export const CONSOLE_PAGES = ['home', 'permission', 'settings', 'workspace', 'session', 'role', 'maintenance'] as const;
export type ConsolePage = (typeof CONSOLE_PAGES)[number];

export interface ConsoleCardInput {
  page: ConsolePage;
  scope: string;
  group: boolean;
  cwd: string;
  model: string;
  running: number;
  permission: { current: PermissionPolicy; inherits: boolean; global: PermissionPolicy };
  busyMode: BusyMode;
  executionMode: ExecutionMode;
  density: CardDensity;
  notifications: 'off' | 'on';
  language: 'bilingual' | 'zh' | 'en';
  isolation: 'group' | 'topic' | 'member';
  concurrency: number;
  timeoutMinutes: number;
  workspaces: Array<{ name: string; cwd: string }>;
  roles: Array<{ id: string; name: string }>;
  role?: string;
}

/**
 * A console control runs one ordinary bot command, so the card and typed
 * commands share permissions and behavior. `quiet` shows the reply as a toast.
 */
interface RunAction {
  line: string;
  quiet?: boolean;
}

const label = (locale: CardLocale, zh: string, en: string): string => locale === 'zh_cn' ? zh : en;

export const PERMISSION_NAMES: Record<PermissionPolicy, { zh: string; en: string }> = {
  ask: { zh: '每次询问', en: 'Ask every time' },
  allow: { zh: '自动放行工具', en: 'Auto-allow tools' },
  deny: { zh: '直接拒绝', en: 'Always deny' },
  bypass: { zh: '⚠️ 全部放行', en: '⚠️ Bypass all permissions' },
};

export function renderConsoleCard(input: ConsoleCardInput): object {
  // The Feishu SDK drops a repeated identical action on one message as a
  // redelivery and compares only the first 128 characters of the value: every
  // version of this card needs controls of its own, with the long scope last.
  const version = randomUUID().slice(0, 8);
  const run = (action: RunAction) => ({ cmd: 'console', version, ...action, page: input.page, scope: input.scope });
  const go = (page: ConsolePage) => ({ cmd: 'console', version, page, scope: input.scope });

  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => label(locale, zh, en);
    const md = (content: string): object => ({ tag: 'markdown', content });
    const button = (
      text: string,
      value: object,
      extra: { type?: 'primary' | 'danger'; confirm?: string } = {},
    ): object => ({
      tag: 'button',
      text: { tag: 'plain_text', content: text },
      type: extra.type ?? 'default',
      width: 'fill',
      value,
      ...(extra.confirm
        ? {
            confirm: {
              title: { tag: 'plain_text', content: t('确认？', 'Are you sure?') },
              text: { tag: 'plain_text', content: extra.confirm },
            },
          }
        : {}),
    });
    const row = (...items: object[]): object => ({
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: '8px',
      columns: items.map((item) => ({
        tag: 'column', width: 'weighted', weight: 1, vertical_align: 'center', elements: [item],
      })),
    });
    const select = (
      title: string,
      line: string,
      current: string,
      options: Array<[value: string, text: string]>,
    ): object => row(md(title), {
      tag: 'select_static',
      width: 'fill',
      placeholder: { tag: 'plain_text', content: t('请选择', 'Choose') },
      ...(options.some(([value]) => value === current) ? { initial_option: current } : {}),
      options: options.map(([value, text]) => ({ text: { tag: 'plain_text', content: text }, value })),
      behaviors: [{ type: 'callback', value: run({ line, quiet: true }) }],
    });
    const form = (name: string, placeholder: string, submit: string, action: RunAction): object => ({
      tag: 'form',
      name,
      elements: [row(
        {
          tag: 'input',
          name: 'value',
          width: 'fill',
          required: true,
          placeholder: { tag: 'plain_text', content: placeholder },
        },
        {
          tag: 'button',
          name: `${name}_submit`,
          text: { tag: 'plain_text', content: submit },
          type: 'default',
          form_action_type: 'submit',
          value: run(action),
        },
      )],
    });
    const back = button(t('← 返回', '← Back'), go('home'));

    const pages: Record<ConsolePage, () => object[]> = {
      home: () => [
        md([
          `📁 \`${input.cwd}\``,
          `🧠 \`${input.model}\``,
          `🔐 ${label(locale, PERMISSION_NAMES[input.permission.current].zh, PERMISSION_NAMES[input.permission.current].en)}`,
          input.running > 0
            ? t(`⏳ ${input.running} 个任务进行中`, `⏳ ${input.running} running`)
            : t('💤 空闲', '💤 Idle'),
        ].join('\n')),
        row(
          button(t('⏹ 停止', '⏹ Stop'), run({ line: '/stop', quiet: true }), { type: 'danger' }),
          button(t('🆕 新会话', '🆕 New session'), run({ line: '/new' }), { type: 'primary' }),
          button(t('📊 状态', '📊 Status'), run({ line: '/status' })),
        ),
        row(
          button(t('📁 工作区', '📁 Workspace'), go('workspace')),
          button(t('🧠 模型', '🧠 Model'), run({ line: '/config' })),
          button(t('🔐 权限', '🔐 Permissions'), go('permission')),
        ),
        row(
          button(t('🗂 会话', '🗂 Session'), go('session')),
          button(t('🎭 角色', '🎭 Role'), go('role')),
          button(t('⚙️ 设置', '⚙️ Settings'), go('settings')),
        ),
        row(
          button(t('🧾 任务', '🧾 Jobs'), run({ line: '/jobs' })),
          button(t('🛠 维护', '🛠 Maintenance'), go('maintenance')),
          button(t('🔄 刷新', '🔄 Refresh'), go('home')),
        ),
      ],
      permission: () => {
        const warning = t(
          '所有命令会直接执行：不再确认计划、不再审批工具、不受文件沙箱限制。能给机器人发消息的人都能让它在这台主机上做任何事。',
          'Every command will run directly: no plan approval, no tool approval, no file sandbox. Anyone who can message the bot can make it do anything on this host.',
        );
        const choices = (target: '' | ' global', current: PermissionPolicy): object[] => {
          const choice = (policy: PermissionPolicy): object => {
            const name = label(locale, PERMISSION_NAMES[policy].zh, PERMISSION_NAMES[policy].en);
            const selected = policy === current;
            return button(
              selected ? `● ${name}` : name,
              run({ line: `/permission ${policy}${target}`, quiet: true }),
              {
                ...(selected ? { type: 'primary' as const } : {}),
                ...(policy === 'bypass' && !selected ? { confirm: warning } : {}),
              },
            );
          };
          return [row(choice('ask'), choice('allow')), row(choice('deny'), choice('bypass'))];
        };
        return [
          md(t('**🔐 这个会话**', '**🔐 This conversation**') +
            (input.permission.inherits ? t('（跟随全局）', ' (follows the global default)') : '')),
          ...choices('', input.permission.current),
          button(t('跟随全局', 'Follow the global default'), run({ line: '/permission default', quiet: true })),
          { tag: 'hr' },
          md(t('**🌐 全局默认**', '**🌐 Global default**')),
          ...choices(' global', input.permission.global),
          back,
        ];
      },
      settings: () => [
        select(t('任务进行中发消息', 'Messages during a task'), '/replies busy', input.busyMode, [
          ['steer', t('插进当前任务', 'Join the running task')],
          ['queue', t('排队，做完再处理', 'Wait until it finishes')],
          ['interrupt', t('打断，马上改做这个', 'Interrupt and start this')],
        ]),
        select(t('任务强度', 'Effort'), '/mode', input.executionMode, [
          ['quick', t('快速', 'Quick')],
          ['balanced', t('均衡', 'Balanced')],
          ['deep', t('深入', 'Deep')],
        ]),
        select(t('过程卡内容', 'Process card detail'), '/density', input.density, [
          ['compact', t('只显示工具名', 'Tool names only')],
          ['standard', t('工具和参数', 'Tools and arguments')],
          ['detailed', t('再加输出摘要', 'Also show output')],
        ]),
        select(t('完成后提醒', 'Notify when done'), '/notifications', input.notifications, [
          ['off', t('关', 'Off')],
          ['on', t('开', 'On')],
        ]),
        select(t('无进展自动停止', 'Stop when idle'), '/timeout', input.timeoutMinutes === 0 ? 'off' : String(input.timeoutMinutes), [
          ['off', t('不限', 'Never')],
          ...[10, 30, 60, 120].map((minutes): [string, string] => [String(minutes), t(`${minutes} 分钟`, `${minutes} min`)]),
        ]),
        select(t('同时运行任务数', 'Parallel tasks'), '/concurrency', String(input.concurrency),
          [1, 2, 3, 4].map((count): [string, string] => [String(count), String(count)])),
        select(t('提示语言', 'Notice language'), '/language set plain', input.language, [
          ['bilingual', t('中英双语', 'Chinese and English')],
          ['zh', '中文'],
          ['en', 'English'],
        ]),
        ...(input.group
          ? [select(t('群内会话划分', 'Group sessions'), '/isolation', input.isolation, [
              ['group', t('全群共用', 'One for the group')],
              ['topic', t('按话题', 'One per topic')],
              ['member', t('按成员', 'One per member')],
            ])]
          : []),
        back,
      ],
      workspace: () => [
        md(`📁 \`${input.cwd}\``),
        ...(input.workspaces.length > 0
          ? [select(t('切换到', 'Switch to'), '/ws use',
              input.workspaces.find(({ cwd }) => cwd === input.cwd)?.name ?? '',
              input.workspaces.slice(0, 50).map(({ name }): [string, string] => [name, name]))]
          : []),
        form('workspace_path', t('目录路径，例如 ~/projects/app', 'Directory, e.g. ~/projects/app'), t('打开目录', 'Open'), { line: '/cd' }),
        form('workspace_save', t('给当前目录起个名字', 'Name the current directory'), t('保存', 'Save'), { line: '/ws save', quiet: true }),
        back,
      ],
      session: () => [
        row(
          button(t('🆕 新会话', '🆕 New session'), run({ line: '/new' }), { type: 'primary' }),
          button(t('📜 最近上下文', '📜 Recent context'), run({ line: '/resume' })),
        ),
        row(
          button(t('🗄 归档并导出', '🗄 Archive and export'), run({ line: '/archive' })),
          button(t('📚 归档列表', '📚 Archives'), run({ line: '/archive list' })),
        ),
        form('session_group', t('新群名称', 'New group name'), t('建群开新会话', 'Create group'), { line: '/newg' }),
        back,
      ],
      role: () => [
        md(input.role ? t(`当前角色：**${input.role}**`, `Current role: **${input.role}**`) : t('当前没有绑定角色。', 'No role is set.')),
        ...(input.roles.length > 0
          ? [
              select(t('切换角色', 'Switch role'), '/role set', '', input.roles.slice(0, 50).map(({ id, name }): [string, string] => [id, name])),
              button(t('取消角色', 'Clear role'), run({ line: '/role clear', quiet: true })),
            ]
          : []),
        back,
      ],
      maintenance: () => [
        row(
          button(t('🔖 版本', '🔖 Version'), run({ line: '/version' })),
          button(t('⬆️ 更新', '⬆️ Update'), run({ line: '/upgrade' })),
        ),
        row(
          button(t('🩺 诊断包', '🩺 Diagnostics'), run({ line: '/doctor' })),
          button(t('📖 全部命令', '📖 All commands'), run({ line: '/help' })),
        ),
        row(
          button(t('📤 通知渠道', '📤 Notification channels'), run({ line: '/channels list' })),
          button(t('🌐 语言设置', '🌐 Language'), run({ line: '/language show' })),
        ),
        back,
      ],
    };
    return {
      summary: t('控制台', 'Console'),
      header: { title: { tag: 'plain_text', content: t('控制台', 'Console') }, template: input.permission.current === 'bypass' ? 'orange' : 'blue' },
      body: { elements: pages[input.page]() },
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
