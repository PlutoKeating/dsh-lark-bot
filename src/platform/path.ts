import { delimiter, dirname } from 'node:path';

/**
 * Produce a predictable `PATH` for a resident OS-service environment.
 *
 * Both the guardian systemd unit and the managed engine service snapshot their
 * environment from the invoking shell. `npx` prepends a private cache bin
 * (`~/.npm/_npx/<hash>/node_modules/.bin`) and `npm`/`npx` synthesise cwd-walk
 * bins (`node_modules/.bin` up the directory tree) that can pin an ephemeral
 * plugin version into a long-lived service. This removes those transient
 * entries, de-duplicates the rest, and prepends the Node binary directory so a
 * service always resolves `node`/`pnpm` from a stable location.
 *
 * Shared by every service entry (`nodeLaunchCommand`) and the managed engine
 * env snapshot (issue #102 / #111).
 */
export function sanitizeServicePath(
  nodeBin: string,
  inheritedPath: string | undefined = process.env.PATH,
): string {
  const entries = [dirname(nodeBin), ...(inheritedPath?.split(delimiter) ?? [])];
  const seen = new Set<string>();
  return entries
    .filter((entry) => {
      if (!entry) return false;
      const normalized = entry.replaceAll('\\', '/');
      if (
        normalized.includes('/node_modules/.bin') ||
        /\/_npx(?:\/|$)/.test(normalized) ||
        /\/guardian\/update-worker\/npm-cache(?:\/|$)/.test(normalized)
      ) {
        return false;
      }
      if (seen.has(entry)) return false;
      seen.add(entry);
      return true;
    })
    .join(delimiter);
}

/**
 * How a POSIX service entry starts Node: looked up on `PATH`, with the Node
 * that installed the entry first. Version managers and Homebrew delete the
 * versioned directory of that Node on upgrade; the lookup then moves on to the
 * current one, where an absolute path would leave the entry dead (issue #118).
 */
export function nodeLaunchCommand(nodeBin: string, inheritedPath?: string): string[] {
  return ['/usr/bin/env', `PATH=${sanitizeServicePath(nodeBin, inheritedPath)}`, 'node'];
}

/** The same lookup for cmd.exe, whose `%PATH%` is the user's own at logon. */
export function windowsNodePathPrefix(nodeDir: string): string {
  return `set "PATH=${nodeDir};%PATH%"`;
}
