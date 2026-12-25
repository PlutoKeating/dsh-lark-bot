import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { log } from '../core/logger.js';
import { distinctPath, shortPath } from '../card/kit.js';

/** A project owns one group; the group never moves to another directory. */
export interface Project {
  chatId: string;
  name: string;
  cwd: string;
  /** People known to be in the group, first of all who opened it. */
  members: string[];
  lastOpened: number;
}

export interface KnownProject {
  name: string;
  cwd: string;
}

interface WorkspaceData {
  projects: Record<string, Project>;
  /** Directories chosen for conversations outside project groups. */
  chats: Record<string, { cwd: string }>;
  /** Names people saved before projects had groups. */
  named: Record<string, string>;
  lastUsed: Record<string, number>;
}

export class WorkspaceStore {
  private data: WorkspaceData = { projects: {}, chats: {}, named: {}, lastUsed: {} };
  private saving: Promise<void> = Promise.resolve();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceData>;
      this.data = {
        projects: parsed.projects ?? {},
        chats: parsed.chats ?? {},
        named: parsed.named ?? {},
        lastUsed: parsed.lastUsed ?? {},
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  cwdFor(scopeId: string): string | undefined {
    return this.projectOf(scopeId)?.cwd ?? this.data.chats[scopeId]?.cwd;
  }

  /** The project of a group, also for the scopes of its topics and members. */
  projectOf(scopeId: string): Project | undefined {
    return this.data.projects[scopeId.split(':', 1)[0]!];
  }

  projectIn(cwd: string): Project | undefined {
    return Object.values(this.data.projects).find((project) => project.cwd === cwd);
  }

  hasProjects(): boolean {
    return Object.keys(this.data.projects).length > 0;
  }

  /** Whether another directory has a group of this name. */
  nameTaken(name: string, cwd: string): boolean {
    return Object.values(this.data.projects).some((project) => project.name === name && project.cwd !== cwd);
  }

  bindProject(project: Project): void {
    this.data.projects[project.chatId] = project;
    this.schedulePersist();
  }

  /** Someone who speaks in the group is in it. */
  joinProject(chatId: string, person: string): void {
    const project = this.data.projects[chatId];
    if (!project || project.members.includes(person)) return;
    this.bindProject({ ...project, members: [...project.members, person] });
  }

  setMembers(chatId: string, people: readonly string[]): void {
    const project = this.data.projects[chatId];
    if (!project) return;
    // Known people keep their place: the first one is asked to let others in.
    const members = [...new Set([...project.members.filter((person) => people.includes(person)), ...people])];
    if (members.join() !== project.members.join()) this.bindProject({ ...project, members });
  }

  projectsOf(person: string): Project[] {
    return Object.values(this.data.projects).filter(({ members }) => members.includes(person));
  }

  /** Its group is gone. Sessions and files stay. */
  unbindProject(chatId: string): void {
    delete this.data.projects[chatId];
    this.schedulePersist();
  }

  /** Every directory worked in so far, latest first, under names that tell them apart. */
  knownProjects(): KnownProject[] {
    const seen = new Map<string, { name: string | undefined; used: number }>();
    const add = (cwd: string, name: string | undefined, used: number): void => {
      const known = seen.get(cwd);
      seen.set(cwd, { name: known?.name ?? name, used: Math.max(known?.used ?? 0, used) });
    };
    for (const { cwd, name, lastOpened } of Object.values(this.data.projects)) add(cwd, name, lastOpened);
    for (const [name, cwd] of Object.entries(this.data.named)) add(cwd, name, this.data.lastUsed[name] ?? 0);
    for (const { cwd } of Object.values(this.data.chats)) add(cwd, undefined, 0);
    const names = [...seen].map(([cwd, { name }]) => name ?? shortPath(cwd));
    return [...seen]
      .map(([cwd, { name, used }], index) => ({
        name: names.filter((other) => other === names[index]).length > 1
          ? distinctPath(cwd, (candidate) => [...seen.keys()].some((other) =>
              other !== cwd && shortPath(other, candidate.split('/').length) === candidate))
          : name ?? shortPath(cwd),
        cwd,
        used,
      }))
      .sort((a, b) => b.used - a.used)
      .map(({ name, cwd }) => ({ name, cwd }));
  }

  async flush(): Promise<void> {
    await this.saving;
  }

  private schedulePersist(): void {
    const snapshot: WorkspaceData = {
      projects: { ...this.data.projects },
      chats: { ...this.data.chats },
      named: { ...this.data.named },
      lastUsed: { ...this.data.lastUsed },
    };
    this.saving = this.saving
      .then(async () => {
        await writeFileAtomic(this.path, `${JSON.stringify(snapshot, null, 2)}\n`, {
          mode: 0o600,
        });
      })
      .catch((error: unknown) => {
        log.fail('workspace', error, { step: 'persist' });
      });
  }
}
