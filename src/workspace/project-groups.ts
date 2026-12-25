import { renderProjectWelcomeCard, type GroupReading } from '../card/project-card.js';
import { shortPath } from '../card/kit.js';
import { log } from '../core/logger.js';
import type { AppPermissions } from '../onboard/permissions.js';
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
  permissions: Pick<AppPermissions, 'canReadGroups' | 'upgrade'>;
  tenant: LarkTenant;
}

/** One group per project directory, created the first time someone opens it. */
export class ProjectGroups {
  private readonly opening = new Map<string, Promise<{ project: Project; created: boolean }>>();

  constructor(private readonly deps: ProjectGroupsDeps) {}

  /** Two people opening the same directory at once get the same group. */
  open(cwd: string, person: string): Promise<{ project: Project; created: boolean }> {
    const running = this.opening.get(cwd);
    if (running) return running;
    const opening = this.findOrCreate(cwd, person).finally(() => this.opening.delete(cwd));
    this.opening.set(cwd, opening);
    return opening;
  }

  /** Feishu opens the group itself from this address. */
  linkTo(chatId: string): string {
    const host = this.deps.tenant === 'lark' ? 'applink.larksuite.com' : 'applink.feishu.cn';
    return `https://${host}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`;
  }

  /** Greet a new group, or bring the greeting of an older one up to date. */
  async welcome(project: Project, messageId?: string): Promise<void> {
    let card = messageId;
    const show = async (reading: GroupReading): Promise<void> => {
      const content = renderProjectWelcomeCard(project, reading);
      if (card === undefined) card = await this.deps.channel.sendCard(project.chatId, content);
      else await this.deps.channel.updateCard(card, content);
    };
    if (await this.deps.permissions.canReadGroups()) return show({ state: 'on' });
    const { url, granted } = await this.deps.permissions.upgrade();
    await show({ state: 'off', url });
    void granted
      .then((done) => show(done ? { state: 'on' } : { state: 'off' }))
      .catch((error: unknown) => log.fail('project', error, { step: 'welcome-update' }));
  }

  private async findOrCreate(cwd: string, person: string): Promise<{ project: Project; created: boolean }> {
    const { workspaces, channel } = this.deps;
    const known = workspaces.projectIn(cwd);
    if (known) {
      if (await this.deps.groupExists(known.chatId)) {
        const project = { ...known, lastOpened: Date.now() };
        workspaces.bindProject(project);
        return { project, created: false };
      }
      workspaces.unbindProject(known.chatId);
    }
    const name = this.nameFor(cwd);
    const { chatId } = await channel.createChat({
      name,
      chatType: 'private',
      chatMode: 'group',
      inviteUserIds: [person],
      userIdType: 'open_id',
    });
    const project = { chatId, name, cwd, members: [person], lastOpened: Date.now() };
    workspaces.bindProject(project);
    // The group works without its greeting.
    await this.welcome(project).catch((error: unknown) => log.fail('project', error, { step: 'welcome' }));
    return { project, created: true };
  }

  private nameFor(cwd: string): string {
    const saved = this.deps.workspaces.knownProjects().find((project) => project.cwd === cwd)?.name ?? shortPath(cwd);
    return (this.deps.workspaces.nameTaken(saved) ? shortPath(cwd, 2) : saved).slice(0, MAX_GROUP_NAME);
  }
}
