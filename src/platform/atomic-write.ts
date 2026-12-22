import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface AtomicWriteOptions {
  mode?: number;
}

export async function writeFileAtomic(
  target: string,
  data: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const directory = dirname(target);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.${randomBytes(8).toString('hex')}.tmp`);

  try {
    await writeFile(temporary, data, options.mode === undefined ? undefined : { mode: options.mode });
    await rename(temporary, target);
  } catch (error) {
    await rmSilently(temporary);
    throw error;
  }
}

const LOCK_TIMEOUT_MS = 10_000;

/**
 * Cross-process writer lock shared with dsh: an exclusive `<file>.lock` sibling
 * holding the owner's pid. A lock whose owner has exited is taken over.
 */
export async function withFileLock<T>(filename: string, operation: () => Promise<T>): Promise<T> {
  const lockPath = `${filename}.lock`;
  await mkdir(dirname(filename), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      await writeFile(lockPath, `${process.pid}\n`, { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await ownerExited(lockPath)) {
        await rm(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`file lock timed out at ${lockPath}`);
      await new Promise((resolve) => setTimeout(resolve, 80 + Math.random() * 120));
    }
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true });
  }
}

async function ownerExited(lockPath: string): Promise<boolean> {
  const record = await readFile(lockPath, 'utf8').catch(() => '');
  if (!/^[1-9]\d*\n$/.test(record)) return false;
  try {
    process.kill(Number(record), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function rmSilently(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch {
    // best effort cleanup only
  }
}
