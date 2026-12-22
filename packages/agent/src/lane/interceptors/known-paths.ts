// Paths a command names through a variable whose value is certain. The
// detectors see a command before the shell expands it, so these are written
// out for them:
//
// - `$TMPDIR`, the session's own folder for temporary files;
// - a variable `mktemp` filled (`t=$(mktemp -d)`), which is in that folder;
// - a variable set to one plain path (`t=.check; mkdir "$t"`), or to one
//   right below `$TMPDIR` (`t=$TMPDIR/a.json`);
// - the variable of a loop over files of the workspace, inside that loop
//   (`for f in src/*.js; do sed -i … "$f"; done`).
//
// The value is certain when the command sets the variable once, before the
// first use, as a step of its own (not as text in quotes, a comment or a
// here-document) that nothing can skip, or that takes every
// use with it when it is skipped (`a && t=b && c "$t"`). Every other variable
// stays as written, and a write to `$x/…` still counts as outside.
import { join, relative, sep } from 'node:path';
import { codeBefore } from './code-before.js';
import { FILE_WORD } from './file-word.js';
import { withFoundFiles } from './found-files.js';

const USE = /\$(?:(\w+)|\{(\w+)(?::?-[^{}]*)?\})/g;
const TEMPORARY = String.raw`(?:\$TMPDIR|\$\{TMPDIR(?::?-[^{}]*)?\})/[\w.-]+`;
const MKTEMP = String.raw`mktemp(?: +(?:-d|--directory|-q|-t +[\w.-]+))*(?: +(?:"${TEMPORARY}"|${TEMPORARY}))?`;
// A step that sets a variable: what stands before it, the name, then what
// `mktemp` prints, a plain path or one right below `$TMPDIR`.
const ASSIGNMENT = new RegExp(
  String.raw`(^|[;\n]|&&)[ \t]*(\w+)=(?:(["']?)(?:\$\(${MKTEMP}\)|\x60${MKTEMP}\x60)\3|(["']?)(\.\.|(?:\./)?[\w@%+.-]*[\w@%+-]|[~/][\w@%+./-]*)\4|("?)(${TEMPORARY})\6)[ \t]*(?=[;\n]|&&|\|\||$)`,
  'g',
);
// Before an assignment these can make it one that does not run, or runs in a
// shell of its own; anywhere, `eval` and a sourced file can change a variable,
// and with `shopt` a glob can name `.git`.
const MAY_SKIP =
  /\b(?:if|case|while|until|for|select|function)\b|[(){}]|\[\[(?![\s\S]*\]\])/;
// Where a chain of `&&` ends, so that what follows runs whatever came before.
const CHAIN_END = /[;\n]|\|\||(?<!(?<!\\)[&<>])&(?![&>])/;
// A chain that starts with the assignment and may end in the background.
const IN_BACKGROUND = /^[ \t]*(?:&&|\|\|)[\s\S]*(?<!(?<!\\)[&<>])&(?![&>])/;
// A line that goes on with the one before.
const GOES_ON = /(?:&&|\|[|&]?)\s*\n$/;
// Programs that start others without this shell's variables.
const OTHER_ENVIRONMENT =
  /(?<![\w./-])(?:env|sudo|doas|su|runuser|login|ssh|docker|podman|nerdctl|kubectl|chroot|nsenter|unshare|systemd-run|machinectl)(?![\w./-])/;
// An escaped character, a double-quoted run with its end (group 1), or a
// single-quoted one (group 2).
const QUOTED = /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*("?)|'([^']*)'/g;
const MAY_CHANGE =
  /(?<![\w./-])(?:eval|source|shopt|setopt|GLOBIGNORE)(?![\w./-])|(?:^|[;&|\n])[ \t]*\.[ \t]/;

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

/** The command with the paths whose value is certain written out. */
export function withKnownPaths(command: string, folder?: string): string {
  if (!command.includes('$') || MAY_CHANGE.test(command)) return command;
  return withVariables(withLoopFiles(withFoundFiles(command)), folder);
}

/**
 * The same for the variables set to a plain path alone. A loop and a listing
 * name no hidden file, so a check for `.git` and `.kubic` needs no more.
 */
export function withSetPaths(command: string): string {
  if (!command.includes('$') || MAY_CHANGE.test(command)) return command;
  return withVariables(command, undefined);
}

function withVariables(command: string, folder: string | undefined): string {
  const scratch = isSessionFolder(command) ? folder : undefined;
  const known = new Map<string, string>();
  if (scratch !== undefined) known.set('TMPDIR', scratch);
  const steps = [...command.matchAll(ASSIGNMENT)];
  for (const step of steps.length > MAX_STEPS ? [] : steps) {
    const name = step[2] ?? '';
    const plain = step[5];
    if (plain === undefined && scratch === undefined) continue;
    if (name === 'TMPDIR' || !isCertain(command, name, step)) continue;
    const temporary = step[7]?.replace(/^.*\//, '') ?? `${MADE}${name}`;
    known.set(name, plain ?? join(scratch ?? '', temporary));
  }
  if (known.size === 0) return command;
  return command.replace(
    USE,
    (whole, bare?: string, braced?: string) =>
      known.get(bare ?? braced ?? '') ?? whole,
  );
}

const FILE_WORDS = String.raw`${FILE_WORD}(?:[ \t]+${FILE_WORD})*[ \t]*`;
const LOOP = new RegExp(
  String.raw`(?<=(?:^|[;&|\n({]|\b(?:do|then|else)\s)[ \t]*)for[ \t]+(\w+)[ \t]+in[ \t]+(${FILE_WORDS})[;\n]\s*do\b`,
  'g',
);
const LOOP_EDGE = /(?<![\w./-])(do|done)(?![\w./-])/g;

// More loops and variables than anybody writes: they stay as they are.
const MAX_LOOPS = 50;
const MAX_STEPS = 100;

// Each file of such a loop is as safe to write as the others, so the first
// one stands for all, and only inside the loop: around it the variable may be
// empty. Several loops may share a name when all of them are such loops.
function withLoopFiles(command: string): string {
  const loops = [...command.matchAll(LOOP)];
  if (
    loops.length > MAX_LOOPS ||
    loops.some((loop) => codeBefore(command, loop.index) === undefined)
  ) {
    return command;
  }
  const names = new Set(
    loops
      .map((loop) => loop[1] ?? '')
      .filter(
        (name) =>
          loops.filter((loop) => loop[1] === name).length ===
            loopsOver(command, name) &&
          !changesName(command, name) &&
          !isQuoted(command, name),
      ),
  );
  let out = command;
  // From the last loop to the first, so what is written out moves no loop that
  // is still to come.
  for (const loop of loops.reverse()) {
    const name = loop[1] ?? '';
    if (!names.has(name)) continue;
    const file = (loop[2] ?? '').trim().split(/\s+/)[0] ?? '';
    const start = loop.index + loop[0].length;
    const end = loopEnd(out, start);
    if (end === undefined) continue;
    const body = out
      .slice(start, end)
      .replace(USE, (whole, bare?: string, braced?: string) =>
        (bare ?? braced) === name ? file : whole,
      );
    out = out.slice(0, start) + body + out.slice(end);
  }
  return out;
}

function loopEnd(command: string, from: number): number | undefined {
  let depth = 1;
  LOOP_EDGE.lastIndex = from;
  for (;;) {
    const edge = LOOP_EDGE.exec(command);
    if (edge === null) return undefined;
    depth += edge[1] === 'do' ? 1 : -1;
    if (depth === 0) return edge.index;
  }
}

function loopsOver(command: string, name: string): number {
  return [
    ...command.matchAll(
      new RegExp(String.raw`\b(?:for|select)\s+${name}\b`, 'g'),
    ),
  ].length;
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

// In single quotes another shell expands the variable, or none does. A double
// quote without an end is a character like any other.
function isQuoted(command: string, name: string): boolean {
  const use = new RegExp(String.raw`\$\{?${name}\b`);
  const quoted = new RegExp(QUOTED);
  for (;;) {
    const match = quoted.exec(command);
    if (match === null) return false;
    const [, end, single] = match;
    if (end === '') quoted.lastIndex = match.index + 1;
    if (single !== undefined && use.test(single)) return true;
  }
}

function isCertain(
  command: string,
  name: string,
  step: RegExpExecArray,
): boolean {
  const before = command.slice(0, step.index);
  // Up to and with the separator, which can be escaped (`\\;`) and is what
  // closes a comment when it is a line end.
  const separator = step[1] ?? '';
  const code = codeBefore(command, step.index + separator.length);
  if (code === undefined || !code.endsWith(separator)) return false;
  if (MAY_SKIP.test(code) || GOES_ON.test(code)) return false;
  if (isQuoted(command, name)) return false;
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
  if (IN_BACKGROUND.test(chain)) return false;
  const chained = step[1] === '&&' && !/^\s*cd +[\w./-]+ *$/.test(before);
  if (chained && CHAIN_END.test(chain)) return false;
  return loopsOver(command, name) === 0 && !readsInto(command, name);
}

function changesName(command: string, name: string): boolean {
  return assignments(command, name) > 0 || readsInto(command, name);
}

function readsInto(command: string, name: string): boolean {
  return new RegExp(
    String.raw`\bprintf +-v +${name}\b|\b(?:read|unset|mapfile|readarray|getopts|declare|typeset|local|export)\b[^;&|\n]*(?<![\w$\{])${name}\b`,
  ).test(command);
}

function assignments(command: string, name: string): number {
  return [
    ...command.matchAll(new RegExp(String.raw`(?<![\w$])${name}\+?=`, 'g')),
  ].length;
}
