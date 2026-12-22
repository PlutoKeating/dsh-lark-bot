import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every temporary directory of a run lives under one parent, removed when the run ends. */
export default async function setup(): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lark-bot-test-'));
  process.env.TMPDIR = root;
  return () => rm(root, { recursive: true, force: true });
}
