// Where in a command an ask comes from, and a version of the command that
// needs none.
//
// Agents chain commands, and only one part of the chain needs a yes. The
// detectors that raise an ask say that they matched, not where; so the check
// itself is asked again, about one part at a time and then about the part
// without one of its words. What it points at is therefore what the policy
// reacted to, for every capability alike. Display only: nothing here decides.

/** Offsets into the command as typed. */
export interface CommandCause {
  /** Where each chained part after the first one starts. */
  readonly breaks: readonly number[];
  /** The words that make it ask, in order. */
  readonly hits: ReadonlyArray<readonly [number, number]>;
}

interface Part {
  readonly from: number;
  readonly to: number;
}

// Longer than this, a command is shown as it is: each check reads it whole.
const MAX_COMMAND = 4000;
const MAX_PARTS = 24;
const MAX_WORDS = 60;
// Every check reads the command: past this many, a part is marked whole.
const MAX_CHECKS = 150;
// More marked places than this say no more than the whole part does.
const MAX_HITS = 3;
// These change what a path after them means.
const MOVES = /^(?:cd|pushd|popd)\b/;

/**
 * The parts of a chain (`&&`, `||`, `;`, `&`, a line end) and the words of
 * each, at the top level: a quoted text, a substitution and a group stay
 * whole. Undefined when the text cannot be taken apart for certain.
 */
function takeApart(
  command: string,
): { readonly parts: Part[]; readonly words: Part[] } | undefined {
  const parts: Part[] = [];
  const words: Part[] = [];
  // What the open quotes and brackets wait for, innermost last.
  const closers: string[] = [];
  let part = 0;
  let word: number | undefined;
  const endWord = (at: number): void => {
    if (word !== undefined) words.push({ from: word, to: at });
    word = undefined;
  };
  const endPart = (at: number, next: number): void => {
    endWord(at);
    const last = words.at(-1);
    const from = words.find((one) => one.from >= part)?.from;
    if (from !== undefined && last !== undefined) {
      parts.push({ from, to: last.to });
    }
    part = next;
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] ?? '';
    const next = command[at + 1] ?? '';
    const closer = closers.at(-1);
    if (closer !== undefined) {
      if (char === '\\' && closer !== "'") at += 1;
      else if (char === closer) closers.pop();
      else if (closer === "'") continue;
      else if (char === '`') closers.push('`');
      else if (char === '$' && next === '(') {
        closers.push(')');
        at += 1;
      } else if (closer !== '"' && (char === '"' || char === "'"))
        closers.push(char);
      else if (closer === ')' && char === '(') closers.push(')');
      continue;
    }
    if (char === '<' && next === '<' && command[at + 2] !== '<') {
      return undefined;
    }
    if (/\s/.test(char) && char !== '\n') {
      endWord(at);
      continue;
    }
    // `2>&1` and `&>file` are redirections.
    const redirects = char === '&' && (command[at - 1] === '>' || next === '>');
    if (char === '\n' || char === ';' || (char === '&' && !redirects)) {
      const length = char === '&' && next === '&' ? 2 : 1;
      endPart(at, at + length);
      at += length - 1;
      continue;
    }
    if (char === '|') {
      if (next === '|') {
        endPart(at, at + 2);
        at += 1;
      } else endWord(at);
      continue;
    }
    if (char === '#' && word === undefined) return undefined;
    word ??= at;
    if (char === '\\') at += 1;
    else if (char === '"' || char === "'" || char === '`') closers.push(char);
    else if (char === '(') closers.push(')');
  }
  if (closers.length > 0) return undefined;
  endPart(command.length, command.length);
  return { parts, words };
}

/** The command with the text of `swap`'s parts replaced. */
function withSwapped(
  command: string,
  swap: ReadonlyArray<readonly [Part, string]>,
): string {
  let out = '';
  let last = 0;
  for (const [part, text] of swap) {
    out += command.slice(last, part.from) + text;
    last = part.to;
  }
  return out + command.slice(last);
}

/** What makes `command` ask, by the check `asks` that made it. */
export function commandCause(
  command: string,
  asks: (command: string) => boolean,
): CommandCause | undefined {
  if (command.length > MAX_COMMAND) return undefined;
  const taken = takeApart(command);
  if (taken === undefined || taken.parts.length > MAX_PARTS) return undefined;
  const { parts } = taken;
  const textOf = (part: Part): string => command.slice(part.from, part.to);
  const hits: Array<readonly [number, number]> = [];
  const asking: Part[] = [];
  let checks = 0;
  for (const part of parts) {
    // The other parts do nothing, except to change the folder.
    const others = parts
      .filter((other) => other !== part && !MOVES.test(textOf(other)))
      .map((other) => [other, 'true'] as const);
    if (!asks(withSwapped(command, others))) continue;
    asking.push(part);
    const words = taken.words.filter(
      (word) => word.from >= part.from && word.to <= part.to,
    );
    const marked: Array<[number, number]> = [];
    // The path of a redirection belongs to its operator.
    let path = false;
    checks += words.length;
    const whole = words.length > MAX_WORDS || checks > MAX_CHECKS;
    for (const word of whole ? [] : words) {
      const without = [...others, [word, 'x'] as const].sort(
        ([one], [two]) => one.from - two.from,
      );
      const redirected = path;
      path = false;
      if (!redirected && asks(withSwapped(command, without))) continue;
      path = /[<>]$/.test(textOf(word));
      const before = marked.at(-1);
      const touches =
        before !== undefined &&
        command.slice(before[1], word.from).trim() === '';
      if (touches) before[1] = word.to;
      else marked.push([word.from, word.to]);
    }
    if (marked.length === 0 || marked.length > MAX_HITS) {
      hits.push([part.from, part.to]);
    } else hits.push(...marked);
  }
  // Parts that ask only together (`t=/etc; echo a > $t/a`) must not go unsaid
  // because another one asks alone.
  const rest = asking.map((part) => [part, 'true'] as const);
  return hits.length === 0 || asks(withSwapped(command, rest))
    ? undefined
    : { breaks: parts.slice(1).map((part) => part.from), hits };
}

/** A command that asks nothing, and the place it writes to, for display. */
export interface ScratchVersion {
  readonly command: string;
  readonly path: string;
}

// A path below `/tmp`, by any of its names.
const TEMPORARY =
  /(?<![\w./~$@%+-])\/(?:private\/)?(?:var\/)?tmp\/([\w.@%+-]+)((?:\/[\w.@%+-]+)*)/g;

/**
 * The same command with the files it makes in `/tmp` made in the session's own
 * folder instead, wherever it names them. Undefined unless that version asks
 * nothing at all and works as the first one would: the shell must expand the
 * variable, and what is moved must be new.
 */
export function scratchVersion(
  command: string,
  found: (command: string) => readonly string[],
  exists: (path: string) => boolean,
): ScratchVersion | undefined {
  if (command.length > MAX_COMMAND || takeApart(command) === undefined) {
    return undefined;
  }
  const uses = [...command.matchAll(TEMPORARY)].map((use) => ({
    from: use.index,
    to: use.index + use[0].length,
    path: use[0],
    top: use[0].slice(0, use[0].length - (use[2] ?? '').length),
    name: use[1] ?? '',
  }));
  if (uses.length === 0 || uses.length > MAX_PARTS) return undefined;
  // A path is written when the command asks with that one alone left in /tmp.
  const written = new Set(
    uses
      .map((use) => use.path)
      .filter((path) =>
        found(
          withSwapped(
            command,
            uses
              .filter((use) => use.path !== path)
              .map((use) => [use, 'x'] as const),
          ),
        ).includes('outside-write'),
      ),
  );
  const moved = uses.filter((use) => written.has(use.top));
  const makesItsFolder = [...written].every((path) =>
    uses.some((use) => use.path === path && written.has(use.top)),
  );
  if (moved.length === 0 || !makesItsFolder) return undefined;
  if (moved.some((use) => inSingleQuotes(command, use.from))) return undefined;
  const tops = [...new Set(moved.map((use) => use.top))];
  if (tops.some(exists)) return undefined;
  const version = withSwapped(
    command,
    moved.map((use) => [
      use,
      `$TMPDIR/${use.name}${use.path.slice(use.top.length)}`,
    ]),
  );
  if (found(version).length > 0) return undefined;
  const [only, ...more] = new Set(moved.map((use) => use.name));
  return {
    command: version,
    path: more.length === 0 ? `$TMPDIR/${only}` : '$TMPDIR',
  };
}

// Whether the shell reads the character at `at` inside single quotes.
function inSingleQuotes(command: string, at: number): boolean {
  let quote = '';
  for (let index = 0; index < at; index += 1) {
    const char = command[index] ?? '';
    if (char === '\\' && quote !== "'") index += 1;
    else if (quote === '' && (char === "'" || char === '"')) quote = char;
    else if (char === quote) quote = '';
  }
  return quote === "'";
}
