// Runs npm, and then the Kubic it installed, for `kubic update`. The user's own npm: its configuration (a
// mirror, a proxy, credentials) decides where packages come from.
//
// Lives in exec: only packages/exec spawns processes.

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface NpmResult {
  // 0 when npm did what it was asked.
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  // Why npm never ran to its end: it is not there, or it took too long.
  readonly problem?: 'missing' | 'timeout';
}

export type NpmRun = (
  args: readonly string[],
  options: { readonly cwd: string; readonly timeoutMs: number },
) => Promise<NpmResult>;

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

// What starts npm. On Windows npm is a batch file, which only a shell can
// start; its script beside this Node is started instead, so no argument is
// ever read by a shell.
/** @internal */
export function npmCommand(
  platform: NodeJS.Platform,
  execPath: string,
  exists: (path: string) => boolean,
): readonly [string, ...string[]] | undefined {
  if (platform !== 'win32') return ['npm'];
  const script = join(
    dirname(execPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
  return exists(script) ? [execPath, script] : undefined;
}

export const runNpm: NpmRun = (args, options) =>
  new Promise((resolve) => {
    const start = npmCommand(process.platform, process.execPath, existsSync);
    if (start === undefined) {
      resolve({ status: 1, stdout: '', stderr: '', problem: 'missing' });
      return;
    }
    const [command, ...first] = start;
    execFile(
      command,
      [...first, ...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
      },
      (error, stdout, stderr) => {
        const problem =
          error === null
            ? undefined
            : error.code === 'ENOENT'
              ? 'missing'
              : error.killed === true
                ? 'timeout'
                : undefined;
        resolve({
          status:
            error === null
              ? 0
              : typeof error.code === 'number'
                ? error.code
                : 1,
          stdout,
          stderr,
          ...(problem === undefined ? {} : { problem }),
        });
      },
    );
  });

/**
 * Runs the Kubic installed at `root` on this terminal, and resolves once it
 * has ended. Whether it did its work is for its own output to say.
 */
export function runInstalled(
  root: string,
  args: readonly string[],
): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [join(root, 'bin', 'kubic.js'), ...args],
      { stdio: 'inherit' },
    );
    child.on('error', () => resolve());
    child.on('close', () => resolve());
  });
}
