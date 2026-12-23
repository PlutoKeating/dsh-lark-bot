import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ownPackageInfo } from '../adapters/dsh/own-package.js';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';

/** Where to say that the bot is back. */
export interface RestartRoute {
  chatId: string;
  /** Anchors the report in its topic. */
  messageId: string;
  threadId?: string;
}

export type RestartDecision = 'cancelled' | 'stale' | 'started';

export interface ChannelRestartOptions {
  /** The dsh profile that runs the bot. */
  profile: string;
  /** Remembers across the restart who has to hear about it. */
  file: string;
  /** Whether an operating-system service owns this bot and can start it again. */
  installed(): Promise<boolean>;
  /** Restart the service; only a failure lets this process see the end of it. */
  restart(): Promise<void>;
  onFailed(route: RestartRoute, reason: string): Promise<void>;
  /** Leaves time to answer the tap and update the card. */
  delayMs?: number;
}

/** Restarts the whole bot from chat and reports back once it is running again. */
export class ChannelRestart {
  private readonly offers = new Map<string, { scope: string; actorId: string }>();
  private restarting = false;

  constructor(private readonly options: ChannelRestartOptions) {}

  get profile(): string {
    return this.options.profile;
  }

  installed(): Promise<boolean> {
    return this.options.installed();
  }

  offer(scope: string, actorId: string): string {
    const id = randomUUID();
    this.offers.set(id, { scope, actorId });
    return id;
  }

  async decide(input: {
    offerId: string;
    scope: string;
    actorId: string;
    decision: 'confirm' | 'cancel';
    route: RestartRoute;
  }): Promise<RestartDecision> {
    const offer = this.offers.get(input.offerId);
    if (offer?.scope !== input.scope || offer.actorId !== input.actorId) return 'stale';
    this.offers.delete(input.offerId);
    if (input.decision === 'cancel') return 'cancelled';
    await this.start(input.route);
    return 'started';
  }

  async start(route: RestartRoute): Promise<void> {
    // A second restart would fail on the service lock and take back the report of the first.
    if (this.restarting) return;
    this.restarting = true;
    await mkdir(dirname(this.options.file), { recursive: true });
    await writeFileAtomic(this.options.file, `${JSON.stringify(route)}\n`, { mode: 0o600 });
    setTimeout(() => {
      this.options.restart().catch(async (error: unknown) => {
        this.restarting = false;
        await rm(this.options.file, { force: true });
        await this.options.onFailed(route, error instanceof Error ? error.message : String(error));
      }).catch((error: unknown) => log.fail('restart', error, { step: 'report-failure' }));
    }, this.options.delayMs ?? 1_000);
  }

  /** Called once the new process serves the chat. */
  async deliver(send: (route: RestartRoute) => Promise<void>): Promise<void> {
    let content: string;
    try {
      content = await readFile(this.options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    await rm(this.options.file, { force: true });
    await send(JSON.parse(content) as RestartRoute);
  }
}

/** Runs `service restart` in a process of its own: this one ends in the middle of it. */
export async function restartServiceDetached(dshProfile: string, logFile: string): Promise<void> {
  const log = await open(logFile, 'w', 0o600);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [join(ownPackageInfo().root, 'dist', 'cli.js'), 'service', 'restart', '--profile', dshProfile],
        { detached: process.platform !== 'win32', stdio: ['ignore', log.fd, log.fd], windowsHide: true },
      );
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (code) throw new Error((await readFile(logFile, 'utf8')).trim().slice(-500) || `exit code ${String(code)}`);
  } finally {
    await log.close();
  }
}
