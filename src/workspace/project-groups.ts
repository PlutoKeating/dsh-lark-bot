import { renderProjectWelcomeCard, type GroupAccess } from '../card/project-card.js';
import { distinctPath, shortPath } from '../card/kit.js';
import { log } from '../core/logger.js';
import { GROUP_MESSAGES, type AppPermissions } from '../onboard/permissions.js';
import type { CommandChannel } from '../commands/index.js';
import type { LarkTenant } from '../config/env.js';
import type { Project, WorkspaceStore } from './store.js';

/** Feishu's limit for the name of a group. */
const MAX_GROUP_NAME = 60;

export interface ProjectGroupsDeps {
  workspaces: WorkspaceStore;
  channel: Pick<CommandChannel, 'createChat' | 'sendCard' | 'updateCard'>;
  /** False once a group was dissolved or everybody left it. */
  groupExists: (chatId: string) => Promise<boolean>;
  /** Everybody in a group; undefined while the app may not read that. */
  membersOf: (chatId: string) => Promise<string[] | undefined>;
  permissions: Pick<AppPermissions, 'missing' | 'upgrade'>;
  tenant: LarkTenant;
}

interface Opened {
  project: Project;
  created: boolean;
}

/** One group per project directory, created the first time someone opens it. */
export class ProjectGroups {
  private readonly opening = new Map<string, Promise<Opened | undefined>>();

  constructor(private readonly deps: ProjectGroupsDeps) {}

  /**
   * Two people opening the same directory at once get the same group.
   * Undefined when it has none and this person may not create one.
   */
  open(cwd: string, person: string, mayCreate: boolean): Promise<Opened | undefined> {
    const running = this.opening.get(cwd);
    if (running) return running;
    const opening = this.findOrCreate(cwd, person, mayCreate).finally(() => this.opening.delete(cwd));
    this.opening.set(cwd, opening);
    return opening;
  }

  /** Feishu opens the group itself from this address. */
  linkTo(chatId: string): string {
    const host = this.deps.tenant === 'lark' ? 'applink.larksuite.com' : 'applink.feishu.cn';
    return `https://${host}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`;
  }

  /** Learn who is in these groups now: people come and go without telling the bot. */
  async checkMembers(chatIds: readonly string[]): Promise<void> {
    await Promise.all(chatIds.map(async (chatId) => {
      try {
        const members = await this.deps.membersOf(chatId);
        if (members) this.deps.workspaces.setMembers(chatId, members);
      } catch (error) {
        log.warn('project', 'members-unavailable', { error });
      }
    }));
  }

  /** Greet a new group, or bring the greeting of an older one up to date. */
  async welcome(project: Project, messageId?: string): Promise<void> {
    let card = messageId;
    const show = async (access: GroupAccess): Promise<void> => {
      const content = renderProjectWelcomeCard(project, access);
      if (card === undefined) card = await this.deps.channel.sendCard(project.chatId, content);
      else await this.deps.channel.updateCard(card, content);
    };
    const failed = (error: unknown): undefined => { log.warn('project', 'permissions-unavailable', { error }); };
    const missing = await this.deps.permissions.missing().catch(failed);
    if (missing?.length === 0) return show({ noAt: true, complete: true });
    const noAt = missing !== undefined && !missing.includes(GROUP_MESSAGES);
    const page = await this.deps.permissions.upgrade().catch(failed);
    // Without a page the card keeps a button that asks for one again.
    if (!page) return show({ noAt, complete: false });
    await show({ noAt, complete: false, url: page.url });
    void page.granted
      .then((done) => show(done ? { noAt: true, complete: true } : { noAt, complete: false }))
      .catch((error: unknown) => log.fail('project', error, { step: 'welcome-update' }));
  }

  private async findOrCreate(cwd: string, person: string, mayCreate: boolean): Promise<Opened | undefined> {
    const { workspaces, channel } = this.deps;
    const known = workspaces.projectIn(cwd);
    if (known) {
      if (await this.deps.groupExists(known.chatId)) {
        const project = { ...known, lastOpened: Date.now() };
        workspaces.bindProject(project);
        return { project, created: false };
      }
    }
    if (!mayCreate) return undefined;
    const name = this.nameFor(cwd);
    const { chatId } = await channel.createChat({
      name,
      chatType: 'private',
      chatMode: 'group',
      inviteUserIds: [person],
      userIdType: 'open_id',
    });
    const project = { chatId, name, cwd, members: [person], lastOpened: Date.now() };
    if (known) workspaces.unbindProject(known.chatId);
    workspaces.bindProject(project);
    // The group works without its greeting.
    await this.welcome(project).catch((error: unknown) => log.fail('project', error, { step: 'welcome' }));
    return { project, created: true };
  }

  private nameFor(cwd: string): string {
    const saved = this.deps.workspaces.knownProjects().find((project) => project.cwd === cwd)?.name ?? shortPath(cwd);
    const { workspaces } = this.deps;
    return (workspaces.nameTaken(saved, cwd) ? distinctPath(cwd, (name) => workspaces.nameTaken(name, cwd)) : saved).slice(0, MAX_GROUP_NAME);
  }
}
