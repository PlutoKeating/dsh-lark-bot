import { randomUUID } from 'node:crypto';
import type { KnownProject, Project } from '../workspace/store.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, inlineCode, link, md, note } from './kit.js';

/** Sent where someone asked for the project: the way into its group. */
export function renderProjectOpenedCard(
  project: Project,
  url: string,
  reader: string,
  /** The conversation this card is for, when the bot was taken off the group of the project. */
  silentFor?: string,
): object {
  const allow = { cmd: 'console', version: randomUUID().slice(0, 8), line: `/invite group ${project.chatId}`, quiet: true, scope: silentFor };
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    return {
      summary: zh ? `打开 ${project.name}` : `Open ${project.name}`,
      header: header(project.name, 'blue'),
      body: body(
        ...(project.members.includes(reader)
          ? []
          : [md(zh
              ? `进不去的话，请 <at id="${project.members[0]}"></at> 拉你进群。`
              : `If you cannot enter, ask <at id="${project.members[0]}"></at> to add you to the group.`)]),
        ...(silentFor === undefined ? [] : [
          md(zh
            ? '机器人已被移出这个群的白名单，在群里不会回应。管理员可以让它回来。'
            : 'The bot was taken off the allowlist for this group and does not answer there. An administrator can bring it back.'),
          button(zh ? '让机器人回到这个群' : 'Bring the bot back', allow),
        ]),
        link(zh ? '进入项目群' : 'Go to the project group', url),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export interface GroupAccess {
  /** The bot hears messages that do not mention it. */
  noAt: boolean;
  /** The app has every permission. */
  complete: boolean;
  /** Where the owner adds the missing ones. */
  url?: string;
}

/** The first message of a project group. */
export function renderProjectWelcomeCard(project: Project, access: GroupAccess): object {
  const refresh = { cmd: 'project-permissions', version: randomUUID().slice(0, 8) };
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const turnOn = access.noAt ? (zh ? '补上权限' : 'Add permissions') : (zh ? '开启免 @' : 'Stop needing @');
    return {
      summary: project.name,
      header: header(project.name, 'blue'),
      body: body(
        md(access.noAt
          ? (zh ? '在这个群里直接说要做什么，不用 @ 我。' : 'Say what you want done in this group. No need to @ me.')
          : (zh ? '在这个群里 @ 我，说要做什么。' : '@ me in this group and say what you want done.')),
        md(zh ? '想同时做另一件事，就新开一个话题。' : 'To work on something else at the same time, start a new thread.'),
        note(inlineCode(project.cwd)),
        ...(access.complete ? [] : [access.url ? link(turnOn, access.url) : button(turnOn, refresh, { type: 'primary' })]),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

/** Several directories match what someone called the project. */
export function renderProjectChoiceCard(query: string, projects: readonly KnownProject[], scope: string): object {
  const version = randomUUID().slice(0, 8);
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? `打开哪个 ${query}？` : `Which ${query}?`;
    return {
      summary: title,
      header: header(title, 'blue'),
      body: body(...projects.slice(0, 10).map(({ cwd }) =>
        button(cwd, { cmd: 'console', version, line: `/open ${cwd}`, scope }))),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
