// `$TMPDIR` is the session's own folder for temporary files, and `mktemp` makes
// its files there. The detectors see a command before the shell expands it, so
// these two are written out for them: `t=$(mktemp -d); node a.js > "$t/out"` is
// then a write whose place is known.
import { join } from 'node:path';

const MKTEMP =
  /(?<![\w$])(\w+)=(["']?)(?:\$\(mktemp(?: +-d)?\)|`mktemp(?: +-d)?`)\2(?=[\s;&|)]|$)/g;
// `read t`, `for t in`, `unset t` and `local t` give a name another value.
const RESET = /\b(?:read|for|unset|getopts|mapfile|readarray|printf +-v)\b/;

/** The command with `$TMPDIR` and what `mktemp` made written as paths. */
export function withScratchPaths(command: string, scratch: string): string {
  if (!/TMPDIR|mktemp/.test(command) || RESET.test(command)) return command;
  const known = new Map<string, string>();
  if (assignments(command, 'TMPDIR') === 0) known.set('TMPDIR', scratch);
  for (const [, name] of command.matchAll(MKTEMP)) {
    if (name !== undefined && assignments(command, name) === 1) {
      known.set(name, join(scratch, 'mktemp'));
    }
  }
  if (known.size === 0) return command;
  return command.replace(
    /\$(?:(\w+)|\{(\w+)\})/g,
    (whole, bare?: string, braced?: string) =>
      known.get(bare ?? braced ?? '') ?? whole,
  );
}

function assignments(command: string, name: string): number {
  return [...command.matchAll(new RegExp(`(?<![\\w$])${name}\\+?=`, 'g'))]
    .length;
}
