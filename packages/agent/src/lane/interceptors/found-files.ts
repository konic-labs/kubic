// A command that edits the files another one lists, `sed -i … $(grep -rl old
// src)`: every file listed is below the folders named, so for the detectors the
// first folder stands for the list. Only plain listings count: `find`,
// `grep -rl`, `rg -l` and `git ls-files` over plain folders below the current
// one, narrowed by `grep`, `sort` or `head`.

import { FILE_WORD } from './file-word.js';

const LISTING = /\$\(((?:[^()`\\]|\\.)*)\)/g;
const WORD =
  /[ \t]*(\\[()]|\||(?:'[^']*'|"[^"$`\\]*"|[\w./*?,@%+=:!^-])+)[ \t]*/y;
const FOLDER = new RegExp(`^${FILE_WORD}$`);

// A path with a space in it reaches such a command as two words, and the
// second can name any file. An edit of it is one thing, a delete another.
const TAKES_AWAY =
  /(?<![\w.-])(?:rm|rmdir|unlink|shred|truncate|mv|dd)(?![\w.-])/;

// One of the listing programs under another meaning.
const REDEFINES =
  /\b(?:find|grep|rg|git)\s*\(\s*\)\s*(?:[{([]|[a-z]+\b)|\bfunction\s+(?:find|grep|rg|git)\b|\balias\b/;

const FIND_TESTS = new Set(
  '-type -name -iname -path -ipath -not ! -o -or -a -and -maxdepth -mindepth -size -mtime -newer -empty'.split(
    ' ',
  ),
);

export function withFoundFiles(command: string): string {
  if (
    !command.includes('$(') ||
    TAKES_AWAY.test(command) ||
    REDEFINES.test(command)
  ) {
    return command;
  }
  return command.replace(
    LISTING,
    (whole, inner: string) => listedBelow(inner) ?? whole,
  );
}

// The first of the folders a listing looks in, when it is a plain listing.
function listedBelow(text: string): string | undefined {
  const steps = stepsOf(text);
  if (steps === undefined) return undefined;
  const [first = [], ...filters] = steps;
  const folders = foldersOf(first);
  const plain =
    folders !== undefined &&
    folders.length > 0 &&
    folders.every((folder) => FOLDER.test(folder)) &&
    filters.every(onlyNarrows);
  return plain ? folders[0] : undefined;
}

function stepsOf(text: string): string[][] | undefined {
  const steps: string[][] = [[]];
  WORD.lastIndex = 0;
  while (WORD.lastIndex < text.length) {
    const word = WORD.exec(text)?.[1];
    if (word === undefined) return undefined;
    if (word === '|') steps.push([]);
    else steps.at(-1)?.push(word);
  }
  return steps;
}

function foldersOf([program, ...args]: string[]): string[] | undefined {
  if (program === 'find') {
    const tests = args.findIndex((arg) => /^[-!\\]/.test(arg));
    if (tests === -1) return args;
    const known = args
      .slice(tests)
      .every(
        (arg) => !/^[-!]/.test(arg) || FIND_TESTS.has(arg) || isCount(arg),
      );
    return known ? args.slice(0, tests) : undefined;
  }
  if (program === 'git') {
    return args[0] === 'ls-files' ? args.slice(1) : undefined;
  }
  if (program !== 'grep' && program !== 'rg') return undefined;
  const flags = args.filter((arg) => arg.startsWith('-'));
  const short = flags.filter((flag) => !flag.startsWith('--')).join('');
  const known = flags.every((flag) =>
    /^(?:-[rRlEFPiws]+|--(?:include|exclude|exclude-dir)=.*)$/.test(flag),
  );
  const lists = short.includes('l') && (program === 'rg' || /[rR]/.test(short));
  // The first word is the pattern.
  return known && lists
    ? args.filter((arg) => !arg.startsWith('-')).slice(1)
    : undefined;
}

function isCount(arg: string): boolean {
  return /^-\d+$/.test(arg);
}

function onlyNarrows([program, ...args]: string[]): boolean {
  if (program === 'sort') return args.every((arg) => arg === '-u');
  if (program === 'head')
    return args.every((arg) => /^(?:-n|-?\d+)$/.test(arg));
  return (
    program === 'grep' &&
    args.filter((arg) => !arg.startsWith('-')).length === 1 &&
    args.every((arg) => !arg.startsWith('-') || /^-[vEFPiwx]+$/.test(arg))
  );
}
