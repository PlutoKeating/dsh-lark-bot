import { randomUUID } from 'node:crypto';
import type { ExecutionMode } from '../bot/execution-mode-store.js';
import type { PermissionPolicy } from '../bot/permission-policy-store.js';
import type { BusyMode } from '../bot/reply-policy-store.js';
import type { CardDensity } from './density.js';
import { EXECUTION_MODE_NAMES } from './execution-mode-card.js';
import { localizedCard, type CardLocale } from './i18n.js';
import {
  body, button, field, form, header, inlineCode, input as textInput, md, note, select, shortPath, type ButtonOptions,
} from './kit.js';

export const CONSOLE_PAGES = [
  'home', 'permission', 'permission-global', 'settings', 'advanced', 'workspace', 'session', 'role', 'maintenance',
] as const;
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

export const PERMISSION_NAMES: Record<PermissionPolicy, { zh: string; en: string }> = {
  ask: { zh: '每次询问', en: 'Ask every time' },
  allow: { zh: '自动允许', en: 'Allow automatically' },
  deny: { zh: '一律拒绝', en: 'Always deny' },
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
    const key = locale === 'zh_cn' ? 'zh' : 'en';
    const t = (zh: string, en: string): string => key === 'zh' ? zh : en;
    const choose = (
      line: string,
      current: string,
      options: ReadonlyArray<readonly [value: string, text: string]>,
      placeholder = t('请选择', 'Choose'),
    ): object => select({ placeholder, current, options, value: run({ line, quiet: true }) });
    const entry = (name: string, placeholder: string, submit: string, action: RunAction): object => form(
      name,
      textInput('value', placeholder, { required: true }),
      button(submit, run(action), { submitAs: `${name}_submit` }),
    );
    const back = button(t('← 返回', '← Back'), go('home'), { type: 'text' });

    const permissionChoices = (target: '' | ' global', current: PermissionPolicy): object[] =>
      (Object.keys(PERMISSION_NAMES) as PermissionPolicy[]).map((policy) => {
        const selected = policy === current;
        const options: ButtonOptions = {
          ...(selected ? { type: 'primary' } : {}),
          ...(policy === 'bypass' && !selected
            ? {
                confirm: {
                  title: t('全部放行？', 'Bypass all permissions?'),
                  text: t(
                    '所有命令会直接执行：不再确认计划、不再审批工具、不受文件沙箱限制。能给机器人发消息的人都能让它在这台主机上做任何事。',
                    'Every command will run directly: no plan approval, no tool approval, no file sandbox. Anyone who can message the bot can make it do anything on this host.',
                  ),
                },
              }
            : {}),
        };
        return button(
          `${selected ? '✓ ' : ''}${PERMISSION_NAMES[policy][key]}`,
          run({ line: `/permission ${policy}${target}`, quiet: true }),
          options,
        );
      });

    const workspace = input.workspaces.find(({ cwd }) => cwd === input.cwd)?.name;
    const pages: Record<ConsolePage, { title: string; elements: () => object[] }> = {
      home: {
        title: workspace ?? shortPath(input.cwd),
        elements: () => [
          ...(input.running > 0
            ? [button(t('停止任务', 'Stop'), run({ line: '/stop', quiet: true }), { type: 'danger' })]
            : []),
          button(t('新会话', 'New session'), run({ line: '/new' }), { type: 'primary' }),
          button(t('切换项目', 'Switch project'), go('workspace')),
          button(t('切换模型', 'Switch model'), run({ line: '/config' })),
          select({
            placeholder: t('更多', 'More'),
            value: { cmd: 'console', version, menu: true, page: 'home', scope: input.scope },
            options: [
              ['permission', t('权限', 'Permissions')],
              ['settings', t('设置', 'Settings')],
              ['session', t('会话与归档', 'Sessions and archives')],
              ['role', t('角色', 'Role')],
              ['/status', t('状态', 'Status')],
              ['/jobs', t('任务记录', 'Jobs')],
              ['maintenance', t('更新与诊断', 'Updates and diagnostics')],
            ],
          }),
        ],
      },
      permission: {
        title: t('权限 · 这个会话', 'Permissions · this conversation'),
        elements: () => [
          ...permissionChoices('', input.permission.current),
          ...(input.permission.inherits
            ? []
            : [button(t('跟随全局', 'Follow the global default'), run({ line: '/permission default', quiet: true }))]),
          button(
            t(`全局默认：${PERMISSION_NAMES[input.permission.global].zh}`, `Global default: ${PERMISSION_NAMES[input.permission.global].en}`),
            go('permission-global'),
            { type: 'text' },
          ),
          back,
        ],
      },
      'permission-global': {
        title: t('权限 · 全局默认', 'Permissions · global default'),
        elements: () => [
          ...permissionChoices(' global', input.permission.global),
          button(t('← 返回', '← Back'), go('permission'), { type: 'text' }),
        ],
      },
      settings: {
        title: t('设置', 'Settings'),
        elements: () => [
          field(t('中途发消息', 'Messages mid-task'), choose('/replies busy', input.busyMode, [
            ['steer', t('马上告诉它', 'Tell it now')],
            ['queue', t('做完再说', 'Wait')],
            ['interrupt', t('打断它', 'Interrupt')],
          ])),
          field(t('任务强度', 'Effort'), choose('/mode', input.executionMode,
            (Object.keys(EXECUTION_MODE_NAMES) as ExecutionMode[])
              .map((mode) => [mode, EXECUTION_MODE_NAMES[mode][key]] as const))),
          field(t('完成提醒', 'Notify when done'), choose('/notifications', input.notifications, [
            ['off', t('关', 'Off')],
            ['on', t('开', 'On')],
          ])),
          field(t('步骤详情', 'Step details'), choose('/density', input.density, [
            ['compact', t('简洁', 'Brief')],
            ['standard', t('标准', 'Standard')],
            ['detailed', t('详细', 'Detailed')],
          ])),
          button(t('更多设置', 'More settings'), go('advanced')),
          back,
        ],
      },
      advanced: {
        title: t('更多设置', 'More settings'),
        elements: () => [
          field(t('无进展停止', 'Stop when idle'), choose(
            '/timeout',
            input.timeoutMinutes === 0 ? 'off' : String(input.timeoutMinutes),
            [
              ['off', t('不限', 'Never')],
              ...[10, 30, 60, 120].map((minutes) => [String(minutes), t(`${minutes} 分钟`, `${minutes} min`)] as const),
            ],
            input.timeoutMinutes === 0 ? undefined : t(`${input.timeoutMinutes} 分钟`, `${input.timeoutMinutes} min`),
          )),
          field(t('同时任务数', 'Parallel tasks'), choose('/concurrency', String(input.concurrency),
            [1, 2, 3, 4].map((count) => [String(count), String(count)] as const), String(input.concurrency))),
          field(t('提示语言', 'Notice language'), choose('/language set plain', input.language, [
            ['zh', '中文'],
            ['en', 'English'],
            ['bilingual', t('中英双语', 'Both')],
          ])),
          ...(input.group
            ? [field(t('群内会话', 'Group sessions'), choose('/isolation', input.isolation, [
                ['group', t('全群共用', 'Whole group')],
                ['topic', t('按话题', 'Per topic')],
                ['member', t('按成员', 'Per member')],
              ]))]
            : []),
          button(t('← 返回', '← Back'), go('settings'), { type: 'text' }),
        ],
      },
      workspace: {
        title: t('切换项目', 'Switch project'),
        elements: () => [
          note(inlineCode(input.cwd)),
          ...(input.workspaces.length > 0
            ? [choose('/ws use', workspace ?? '',
                input.workspaces.slice(0, 50).map(({ name }) => [name, name] as const),
                t('选择项目', 'Choose a project'))]
            : []),
          entry('workspace_path', t('或输入目录，如 ~/projects/app', 'Or a directory, e.g. ~/projects/app'), t('打开目录', 'Open directory'), { line: '/cd' }),
          ...(workspace === undefined
            ? [entry('workspace_save', t('给当前目录起名，方便下次选', 'Name this directory to pick it later'), t('保存名字', 'Save name'), { line: '/ws save', quiet: true })]
            : []),
          back,
        ],
      },
      session: {
        title: t('会话与归档', 'Sessions and archives'),
        elements: () => [
          button(t('压缩上下文', 'Compact context'), run({ line: '/compact' })),
          button(t('最近聊了什么', 'Recent context'), run({ line: '/resume' })),
          button(t('归档并导出', 'Archive and export'), run({ line: '/archive' })),
          button(t('归档列表', 'Archives'), run({ line: '/archive list' })),
          entry('session_group', t('新群名称', 'New group name'), t('建群开新会话', 'Create group'), { line: '/newg' }),
          back,
        ],
      },
      role: {
        title: input.role ? t(`角色：${input.role}`, `Role: ${input.role}`) : t('角色', 'Role'),
        elements: () => [
          ...(input.roles.length > 0
            ? [choose('/role set', input.roles.find(({ name }) => name === input.role)?.id ?? '',
                input.roles.slice(0, 50).map(({ id, name }) => [id, name] as const),
                t('选择角色', 'Choose a role'))]
            : [md(t('还没有角色。', 'No roles yet.'))]),
          ...(input.role ? [button(t('不用角色', 'Clear role'), run({ line: '/role clear', quiet: true }))] : []),
          back,
        ],
      },
      maintenance: {
        title: t('更新与诊断', 'Updates and diagnostics'),
        elements: () => [
          button(t('检查更新', 'Check for updates'), run({ line: '/upgrade' })),
          button(t('重启机器人', 'Restart the bot'), run({ line: '/restart' })),
          button(t('导出诊断包', 'Export diagnostics'), run({ line: '/doctor' })),
          button(t('通知渠道', 'Notification channels'), run({ line: '/channels list' })),
          button(t('全部命令', 'All commands'), run({ line: '/help' })),
          back,
        ],
      },
    };
    const page = pages[input.page];
    const bypass = input.permission.current === 'bypass';
    const subtitle = [
      input.running > 0 ? t(`${input.running} 个任务进行中`, `${input.running} running`) : t('空闲', 'Idle'),
      shortPath(input.model),
      ...(bypass ? [t('全部放行', 'Permissions bypassed')] : []),
    ].join(' · ');
    return {
      summary: t('控制台', 'Console'),
      header: header(page.title, bypass ? 'orange' : 'blue', input.page === 'home' ? subtitle : undefined),
      body: body(...page.elements()),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
