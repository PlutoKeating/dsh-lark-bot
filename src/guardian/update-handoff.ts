import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { ownPackageInfo } from '../adapters/dsh/own-package.js';
import { captureOutput } from './process.js';
import { npmCommand, npmRoutes } from '../upgrade/npm.js';

export interface GuardianUpdateRoute {
  chatId: string;
  /** Anchors the report in its topic. */
  messageId?: string;
  threadId?: string;
  requesterId: string;
}

export interface GuardianUpdateWorkerRequest {
  id: string;
  stateFile: string;
  packageName: string;
  targetVersion: string;
  dshProfile: string;
}

export interface GuardianUpdateState {
  schemaVersion: 1;
  id: string;
  status: 'running' | 'succeeded' | 'failed';
  packageName: string;
  targetVersion: string;
  dshProfile: string;
  route: GuardianUpdateRoute;
  startedAt: string;
  /** Written by the worker itself, so that a worker that died is told apart from a slow one. */
  workerPid?: number;
  finishedAt?: string;
  errorCode?: GuardianUpdateErrorCode;
  error?: string;
  delivered?: boolean;
}

export type GuardianUpdateErrorCode =
  | 'filesystem-access'
  | 'registry-unavailable'
  | 'version-unavailable'
  | 'bootstrap-unavailable'
  | 'interrupted'
  | 'upgrade-failed';

export function guardianUpdateFailureHint(
  code: GuardianUpdateErrorCode | undefined,
): { zh: string; en: string } {
  switch (code) {
    case 'filesystem-access':
      return {
        zh: '更新工作目录不可访问；请发送 `/doctor` 检查文件权限后重试。',
        en: 'The private update workspace is inaccessible. Send `/doctor` to check file permissions, then retry.',
      };
    case 'registry-unavailable':
      return {
        zh: '下载太慢或网络中断；已下载的部分会保留，请稍后重新发送 `/upgrade`。',
        en: 'The download was too slow or interrupted. What is already downloaded is kept; send `/upgrade` again later.',
      };
    case 'version-unavailable':
      return {
        zh: 'npm 源上还没有这个版本；请过几分钟重新发送 `/upgrade`。',
        en: 'The npm registry does not have this version yet. Send `/upgrade` again in a few minutes.',
      };
    case 'bootstrap-unavailable':
      return {
        zh: '无法启动 npm/npx；请发送 `/doctor` 检查 Node.js 与 npm。',
        en: 'npm/npx could not start. Send `/doctor` to check Node.js and npm.',
      };
    case 'interrupted':
      return {
        zh: '更新中途被打断，可能是机器人或电脑重启了；已下载的部分会保留，请重新发送 `/upgrade`。',
        en: 'The update was cut off, perhaps by a restart of the bot or the computer. What is already downloaded is kept; send `/upgrade` again.',
      };
    default:
      return {
        zh: '升级命令未完成；请发送 `/doctor` 检查后重试。',
        en: 'The upgrade command did not complete. Send `/doctor`, then retry.',
      };
  }
}

export interface GuardianUpdateHandoffOptions {
  file: string;
  packageName: string;
  dshProfile: string;
  launch?: (request: GuardianUpdateWorkerRequest) => Promise<void>;
  now?: () => Date;
  id?: () => string;
  runningTimeoutMs?: number;
}

export interface GuardianUpdateWorkerOptions {
  run?: typeof captureOutput;
  delayMs?: number;
  timeoutMs?: number;
  now?: () => Date;
}

export type StartGuardianUpdateResult =
  | { accepted: true; id: string }
  | { accepted: false; reason: 'busy'; id: string; targetVersion: string; startedAt: string };

async function loadState(file: string): Promise<GuardianUpdateState | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as GuardianUpdateState;
    return parsed.schemaVersion === 1 && typeof parsed.id === 'string' ? parsed : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function saveState(file: string, state: GuardianUpdateState): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function workerIsGone(state: GuardianUpdateState): boolean {
  if (state.workerPid === undefined) return false;
  try {
    process.kill(state.workerPid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function validPackageName(value: string): boolean {
  return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(value);
}

function validVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

/** Covers every attempt together; the handoff gives up on the worker after 35 minutes. */
const WORKER_TIMEOUT_MS = 30 * 60_000;

async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(path, 0o700);
}

function classifyWorkerFailure(
  code: number,
  stdout: string,
  stderr: string,
): Pick<GuardianUpdateState, 'errorCode' | 'error'> {
  // A warning is about something the package manager already got past.
  const output = `${stderr}\n${stdout}`.split('\n').filter((line) => !/\bWARN\b/iu.test(line)).join('\n');
  if (/\b(?:EACCES|EPERM)\b|permission denied|access is denied/iu.test(output)) {
    return {
      errorCode: 'filesystem-access',
      error: 'upgrade worker could not access its private working files',
    };
  }
  if (/\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|E50\d|ENETUNREACH|EHOSTUNREACH|EIDLETIMEOUT|ERR_SOCKET_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_\w+|\w+_NETWORK_ERROR)\b|socket hang up|network aborted|registry unavailable/iu.test(output)) {
    return {
      errorCode: 'registry-unavailable',
      error: 'upgrade worker lost its connection to the npm registry',
    };
  }
  if (/\b(?:ETARGET|E404|ERR_PNPM_FETCH_404|ERR_PNPM_NO_MATCHING_VERSION)\b/u.test(output)) {
    return {
      errorCode: 'version-unavailable',
      error: 'the npm registry does not have the target version',
    };
  }
  if (/\bENOENT\b|not found|not recognized/iu.test(output)) {
    return {
      errorCode: 'bootstrap-unavailable',
      error: 'upgrade worker could not start the npm bootstrap command',
    };
  }
  return {
    errorCode: 'upgrade-failed',
    error: `upgrade worker exited with code ${code}`,
  };
}

async function defaultLaunch(request: GuardianUpdateWorkerRequest): Promise<void> {
  // This module is bundled into several entry files (`plugin.js`, `cli.js`),
  // so import.meta.url is not a stable way to locate the CLI after build.
  const cliPath = join(ownPackageInfo().root, 'dist', 'cli.js');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [
      cliPath,
      'guardian-update-worker',
      '--state-file', request.stateFile,
      '--request-id', request.id,
    ], {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, DSH_LARK_UPDATE_WORKER: '1' },
    });
    child.once('spawn', () => {
      if (process.platform !== 'win32') child.unref();
      resolve();
    });
    child.once('error', reject);
  });
}

export async function runGuardianUpdateWorker(
  request: { stateFile: string; id: string },
  options: GuardianUpdateWorkerOptions = {},
): Promise<void> {
  const state = await loadState(request.stateFile);
  if (!state || state.id !== request.id || state.status !== 'running') {
    throw new Error('guardian update request is missing, stale, or already complete');
  }
  if (!validPackageName(state.packageName) || !validVersion(state.targetVersion)) {
    throw new Error('guardian update request contains an invalid package or version');
  }
  await saveState(request.stateFile, { ...state, workerPid: process.pid });
  const delayMs = options.delayMs ?? 1_500;
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  const spec = `${state.packageName}@${state.targetVersion}`;
  const run = options.run ?? captureOutput;
  const workerRoot = join(dirname(request.stateFile), 'update-worker');
  const cacheRoot = join(workerRoot, 'npm-cache');
  // Kept after a failure, so that the next request resumes the download.
  const cacheDir = join(cacheRoot, state.targetVersion);
  const cwd = join(workerRoot, 'cwd');
  let result = { code: 1, stdout: '', stderr: '' };
  let failure: ReturnType<typeof classifyWorkerFailure> = {};
  try {
    await ensurePrivateDirectory(workerRoot);
    await rm(cwd, { recursive: true, force: true });
    await ensurePrivateDirectory(cacheRoot);
    for (const entry of await readdir(cacheRoot)) {
      if (entry !== state.targetVersion) await rm(join(cacheRoot, entry), { recursive: true, force: true });
    }
    await ensurePrivateDirectory(cacheDir);
    await ensurePrivateDirectory(cwd);
    const { command, prefix } = npmCommand('npx');
    const deadline = Date.now() + (options.timeoutMs ?? WORKER_TIMEOUT_MS);
    for (const { registryArgs, env } of npmRoutes()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      // An installation cut off halfway would break every later attempt; the downloads beside it are sound.
      await rm(join(cacheDir, '_npx'), { recursive: true, force: true });
      result = await run(
        command,
        [
          ...prefix,
          '--yes',
          '--cache', cacheDir,
          ...registryArgs,
          spec,
          'upgrade',
          '--profile', state.dshProfile,
          '--yes',
          '--restart',
          '--package', spec,
        ],
        remaining,
        { cwd, umask: 0o077, env },
      );
      if (result.code === 0) break;
      failure = Date.now() >= deadline - 100
        ? { errorCode: 'registry-unavailable', error: 'upgrade worker ran out of time' }
        : classifyWorkerFailure(result.code, result.stdout, result.stderr);
      if (failure.errorCode !== 'registry-unavailable' && failure.errorCode !== 'version-unavailable') break;
    }
  } catch (error) {
    failure = classifyWorkerFailure(
      1,
      '',
      error instanceof Error ? `${error.name}: ${error.message}` : 'unknown worker failure',
    );
  }
  const latest = await loadState(request.stateFile);
  if (!latest || latest.id !== request.id) return;
  // The reloaded bridge may have reconciled and even delivered success while
  // this worker was still unwinding from `npx`. Never reopen that terminal
  // result or turn one successful update into duplicate notifications.
  if (latest.status === 'succeeded') return;
  const finished: GuardianUpdateState = {
    ...latest,
    status: result.code === 0 ? 'succeeded' : 'failed',
    finishedAt: (options.now ?? (() => new Date()))().toISOString(),
    delivered: false,
    ...(result.code === 0 ? {} : failure),
  };
  await saveState(request.stateFile, finished);
  if (failure.errorCode === 'filesystem-access') await rm(cacheDir, { recursive: true, force: true });
}

/**
 * Durable handoff from the live bridge to an update worker that can outlive
 * the bridge process while the guardian keeps the Feishu safety net present.
 */
export class GuardianUpdateHandoff {
  private readonly launch: (request: GuardianUpdateWorkerRequest) => Promise<void>;
  private readonly now: () => Date;
  private readonly id: () => string;
  private startQueue: Promise<void> = Promise.resolve();
  private deliveryQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: GuardianUpdateHandoffOptions) {
    this.launch = options.launch ?? defaultLaunch;
    this.now = options.now ?? (() => new Date());
    this.id = options.id ?? randomUUID;
  }

  /** The update in progress, if its worker is still alive and within its time. */
  async running(): Promise<GuardianUpdateState | undefined> {
    const state = await loadState(this.options.file);
    return state?.status === 'running' && !this.isOverdue(state) && !workerIsGone(state) ? state : undefined;
  }

  private isOverdue(state: GuardianUpdateState): boolean {
    const age = this.now().getTime() - Date.parse(state.startedAt);
    return !(age <= (this.options.runningTimeoutMs ?? 35 * 60_000));
  }

  async start(
    targetVersion: string,
    route: GuardianUpdateRoute,
  ): Promise<StartGuardianUpdateResult> {
    let release!: () => void;
    const previous = this.startQueue;
    this.startQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.startExclusive(targetVersion, route);
    } finally {
      release();
    }
  }

  private async startExclusive(
    targetVersion: string,
    route: GuardianUpdateRoute,
  ): Promise<StartGuardianUpdateResult> {
    const current = await this.running();
    if (current) {
      return {
        accepted: false,
        reason: 'busy',
        id: current.id,
        targetVersion: current.targetVersion,
        startedAt: current.startedAt,
      };
    }
    const id = this.id();
    const state: GuardianUpdateState = {
      schemaVersion: 1,
      id,
      status: 'running',
      packageName: this.options.packageName,
      targetVersion,
      dshProfile: this.options.dshProfile,
      route,
      startedAt: this.now().toISOString(),
    };
    await saveState(this.options.file, state);
    try {
      await this.launch({
        id,
        stateFile: this.options.file,
        packageName: this.options.packageName,
        targetVersion,
        dshProfile: this.options.dshProfile,
      });
    } catch (error) {
      await saveState(this.options.file, {
        ...state,
        status: 'failed',
        finishedAt: this.now().toISOString(),
        error: 'failed to start guardian update worker',
        delivered: false,
      });
      throw error;
    }
    return { accepted: true, id };
  }

  /**
   * Resolve the intentional race where a managed service restart terminates
   * its detached worker in the same service cgroup. The freshly loaded
   * package version is authoritative evidence that replacement completed.
   */
  async reconcile(runningVersion: string): Promise<'unchanged' | 'succeeded' | 'failed'> {
    const state = await loadState(this.options.file);
    if (!state || state.status !== 'running') return 'unchanged';
    if (state.targetVersion === runningVersion) {
      await saveState(this.options.file, {
        ...state,
        status: 'succeeded',
        finishedAt: this.now().toISOString(),
        delivered: false,
      });
      return 'succeeded';
    }
    const gone = workerIsGone(state);
    if (gone || this.isOverdue(state)) {
      // The worker records its result as the last thing it does before exiting.
      if ((await loadState(this.options.file))?.status !== 'running') return 'unchanged';
      await saveState(this.options.file, {
        ...state,
        status: 'failed',
        finishedAt: this.now().toISOString(),
        errorCode: 'interrupted',
        error: gone
          ? 'update worker exited without a result'
          : 'update worker did not complete before the recovery deadline',
        delivered: false,
      });
      return 'failed';
    }
    return 'unchanged';
  }

  /** Deliver an update result once; failed delivery remains pending. */
  async deliverResult(
    deliver: (state: GuardianUpdateState) => Promise<void>,
  ): Promise<boolean> {
    let release!: () => void;
    const previous = this.deliveryQueue;
    this.deliveryQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.deliverResultExclusive(deliver);
    } finally {
      release();
    }
  }

  private async deliverResultExclusive(
    deliver: (state: GuardianUpdateState) => Promise<void>,
  ): Promise<boolean> {
    const state = await loadState(this.options.file);
    if (!state || state.status === 'running' || state.delivered === true) return false;
    await deliver(state);
    const latest = await loadState(this.options.file);
    if (latest?.id === state.id && latest.status !== 'running') {
      await saveState(this.options.file, { ...latest, delivered: true });
    }
    return true;
  }
}
