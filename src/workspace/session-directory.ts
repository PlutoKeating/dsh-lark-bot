import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

function slugify(scope: string): string {
  const slug = scope
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.]+/, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'session';
}

/**
 * Sessions work in the project directory itself. Up to v0.23 each one got a git
 * worktree of its own; those conversations stay there, because the worktree may
 * hold work that was never merged.
 */
export async function sessionDirectory(worktreesRoot: string, scope: string, project: string): Promise<string> {
  const hash = createHash('sha256').update(project).digest('hex').slice(0, 10);
  const worktree = join(worktreesRoot, `${slugify(scope)}-${hash}`);
  return (await stat(worktree).catch(() => undefined))?.isDirectory() ? worktree : project;
}
