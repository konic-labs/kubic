// Paths a command names through a variable whose value is certain. The
// detectors see a command before the shell expands it, so these are written
// out for them:
//
// - `$TMPDIR`, the session's own folder for temporary files;
// - a variable `mktemp` filled (`t=$(mktemp -d)`), which is in that folder;
// - a variable set to one plain path (`t=.check; mkdir "$t"`).
//
// The value is certain when the command sets the variable once, before the
// first use, as a step of its own that nothing can skip, or that takes every
// use with it when it is skipped (`a && t=b && c "$t"`). Every other variable
// stays as written, and a write to `$x/…` still counts as outside.
import { join, relative, sep } from 'node:path';

const USE = /\$(?:(\w+)|\{(\w+)(?::?-[^}]*)?\})/g;
const TEMPORARY = String.raw`(?:\$TMPDIR|\$\{TMPDIR(?::?-[^}]*)?\})/[\w.-]+`;
const MKTEMP = String.raw`mktemp(?: +(?:-d|--directory|-q|-t +[\w.-]+))*(?: +(?:"${TEMPORARY}"|${TEMPORARY}))?`;
// A step that sets a variable: what stands before it, the name, then what
// `mktemp` prints or a plain path.
const ASSIGNMENT = new RegExp(
  String.raw`(^|[;\n]|&&)[ \t]*(\w+)=(?:(["']?)(?:\$\(${MKTEMP}\)|\x60${MKTEMP}\x60)\3|(["']?)(\.\.|(?:\./)?[\w@%+.-]*[\w@%+-]|[~/][\w@%+./-]*)\4)[ \t]*(?=[;\n]|&&|\|\||$)`,
  'g',
);
// Before an assignment these can make it one that does not run, or runs in a
// shell of its own; anywhere, `eval` and a sourced file can change a variable.
const MAY_SKIP = /\b(?:if|case|while|until|for|select|function)\b|[(){}]/;
// Where a chain of `&&` ends, so that what follows runs whatever came before.
const CHAIN_END = /[;\n]|\|\||(?<![&<>])&(?![&>])/;
// Programs that start others without this shell's variables.
const OTHER_ENVIRONMENT =
  /(?<![\w./-])(?:env|sudo|doas|su|runuser|login|ssh|docker|podman|nerdctl|kubectl|chroot|nsenter|unshare|systemd-run|machinectl)(?![\w./-])/;
// An escaped character, a double-quoted run, or a single-quoted one (group 1).
const QUOTED = /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'([^']*)'/g;
const MAY_CHANGE =
  /(?<![\w./-])(?:eval|source)(?![\w./-])|(?:^|[;&|\n])[ \t]*\.[ \t]/;

// The folder `mktemp` made for a variable, by a name of its own.
const MADE = 'mktemp-';

/**
 * Whether `path` lies below what `mktemp` made. Had it failed, the variable
 * would be empty and the path begin at the root.
 */
export function belowMade(scratch: string, path: string): boolean {
  const [first, ...rest] = relative(scratch, path).split(sep);
  return first?.startsWith(MADE) === true && rest.length > 0;
}

/** The command with the variables whose value is certain written out. */
export function withKnownPaths(command: string, folder?: string): string {
  if (!command.includes('$') || MAY_CHANGE.test(command)) return command;
  const scratch = isSessionFolder(command) ? folder : undefined;
  const known = new Map<string, string>();
  if (scratch !== undefined) known.set('TMPDIR', scratch);
  for (const step of command.matchAll(ASSIGNMENT)) {
    const name = step[2] ?? '';
    const plain = step[5];
    if (plain === undefined && scratch === undefined) continue;
    if (name === 'TMPDIR' || !isCertain(command, name, step)) continue;
    known.set(name, plain ?? join(scratch ?? '', `${MADE}${name}`));
  }
  if (known.size === 0) return command;
  return command.replace(
    USE,
    (whole, bare?: string, braced?: string) =>
      known.get(bare ?? braced ?? '') ?? whole,
  );
}

// `$TMPDIR` is the session's folder only where the command does nothing with
// the name but use it, and in this shell: set, unset, read into or left out
// for another program, it may be empty, and `$TMPDIR/a` begins at the root.
function isSessionFolder(command: string): boolean {
  return (
    !/(?<!\$|\$\{)\bTMPDIR\b/.test(command) &&
    !OTHER_ENVIRONMENT.test(command) &&
    !isQuoted(command, 'TMPDIR')
  );
}

// In single quotes another shell expands the variable, or none does.
function isQuoted(command: string, name: string): boolean {
  const use = new RegExp(String.raw`\$\{?${name}\b`);
  for (const [, single] of command.matchAll(QUOTED)) {
    if (single !== undefined && use.test(single)) return true;
  }
  return false;
}

function isCertain(
  command: string,
  name: string,
  step: RegExpExecArray,
): boolean {
  const before = command.slice(0, step.index);
  if (MAY_SKIP.test(before) || isQuoted(command, name)) return false;
  if (assignments(command, name) !== 1) return false;
  const uses = [
    ...command.matchAll(new RegExp(String.raw`\$\{?${name}\b`, 'g')),
  ];
  if ((uses[0]?.index ?? step.index) < step.index) return false;
  const chain = command.slice(
    step.index + step[0].length,
    uses[uses.length - 1]?.index,
  );
  // After a leading `cd <folder>` the step runs: the folder is there, or the
  // write rules judge the command as typed.
  const chained = step[1] === '&&' && !/^\s*cd +[\w./-]+ *$/.test(before);
  if (chained && CHAIN_END.test(chain)) return false;
  return !new RegExp(
    String.raw`\b(?:for|select|printf +-v) +${name}\b|\b(?:read|unset|mapfile|readarray|getopts)\b[^;&|\n]*(?<![\w$\{])${name}\b`,
  ).test(command);
}

function assignments(command: string, name: string): number {
  return [
    ...command.matchAll(new RegExp(String.raw`(?<![\w$])${name}\+?=`, 'g')),
  ].length;
}
