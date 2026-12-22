// Grep operation.
// Regex search over walked files with line numbers and a match cap.
// replay:"safe" — searching has no side effects.

import { refuseLinkEscape } from './links.js';
import { pathMatcher } from './path-matcher.js';
import type { OpContext, Operation, ToolInvocation } from './types.js';
import { OpError } from './types.js';
import {
  searchTree,
  WALK_MAX_DEPTH,
  WALK_MAX_ENTRIES,
  walkNotice,
} from './walk.js';

export const GREP_DEFAULT_MAX = 100;

// / Pi's GREP_MAX_LINE_LENGTH: a matching line is clipped at this many
// characters and the result says so (`linesTruncated`) instead of flooding
// the context with one minified line. The line NUMBER still points at the
// real line; only the text is partial.
export const GREP_MAX_LINE_LENGTH = 500;

// Files above this are never searched: the same 8 MiB text
// bound read and edit share (READ_MAX_BYTES / EDIT_MAX_BYTES), so a file the
// read tool can show is a file grep can search. The file costs one stat and
// is never opened.
/** @internal */
export const GREP_MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Lines of context a call may ask for on each side of a match. */
export const GREP_MAX_CONTEXT = 10;

// Total result budget: the rendered lines, context and separators included,
// together stay at or below this, matching read's output cap
// (READ_RESULT_MAX_BYTES) and Pi's DEFAULT_MAX_BYTES. The search stops at
// the last whole line that fits and names the cap.
/** @internal */
export const GREP_RESULT_MAX_BYTES = 51200;

/** A NUL byte in the decoded content is grep's binary rule. */
const NUL = '\u0000';

export interface GrepArgs {
  pattern: string;
  root?: string;
  include?: string;
  maxMatches?: number;
  context?: number;
  ignoreCase?: boolean;
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
  /**
   * The lines right before and after, when the call asked for context. A line
   * between two matches belongs to one of them only, and none of them matches.
   */
  before?: string[];
  after?: string[];
}

export interface GrepResult {
  pattern: string;
  /** The search matched either case. */
  ignoreCase?: boolean;
  matches: GrepMatch[];
  truncated: boolean;
  /**
   * At least one line was clipped at `GREP_MAX_LINE_LENGTH`. Optional
   * so an older/partial result stays valid.
   */
  linesTruncated?: boolean;
  /** Files not searched because they contain a NUL byte. */
  skippedBinary?: number;
  /** Files not searched because they are over `GREP_MAX_FILE_BYTES`. */
  skippedOversized?: number;
  /** Text files read, so an empty result says what it covers. */
  searched?: number;
  /** Names the cap (walk, maxMatches, result bytes or size) that stopped the
   * search, or the include filter no file passed. */
  notice?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateGrepArgs(raw: unknown): GrepArgs {
  if (!isRecord(raw))
    throw new OpError('invalid_args', 'grep args must be an object');
  for (const key of Object.keys(raw)) {
    if (
      key !== 'pattern' &&
      key !== 'root' &&
      key !== 'include' &&
      key !== 'maxMatches' &&
      key !== 'context' &&
      key !== 'ignoreCase'
    ) {
      throw new OpError(
        'invalid_args',
        `grep: unknown argument "${key}" (strict sampling)`,
      );
    }
  }
  if (typeof raw.pattern !== 'string' || raw.pattern.length === 0) {
    throw new OpError(
      'invalid_args',
      'grep: pattern must be a non-empty string',
    );
  }
  try {
    new RegExp(raw.pattern);
  } catch {
    throw new OpError('invalid_args', `grep: invalid regex: ${raw.pattern}`);
  }
  if (
    raw.root !== undefined &&
    (typeof raw.root !== 'string' || raw.root.length === 0)
  ) {
    throw new OpError('invalid_args', 'grep: root must be a non-empty string');
  }
  if (raw.include !== undefined && typeof raw.include !== 'string') {
    throw new OpError('invalid_args', 'grep: include must be a string');
  }
  if (
    raw.maxMatches !== undefined &&
    (!Number.isInteger(raw.maxMatches) || (raw.maxMatches as number) < 1)
  ) {
    throw new OpError(
      'invalid_args',
      'grep: maxMatches must be a positive integer',
    );
  }
  if (
    raw.context !== undefined &&
    (!Number.isInteger(raw.context) ||
      (raw.context as number) < 0 ||
      (raw.context as number) > GREP_MAX_CONTEXT)
  ) {
    throw new OpError(
      'invalid_args',
      `grep: context must be a whole number from 0 to ${GREP_MAX_CONTEXT}`,
    );
  }
  if (raw.ignoreCase !== undefined && typeof raw.ignoreCase !== 'boolean') {
    throw new OpError('invalid_args', 'grep: ignoreCase must be a boolean');
  }
  return {
    pattern: raw.pattern,
    root: raw.root as string | undefined,
    include: raw.include as string | undefined,
    maxMatches: raw.maxMatches as number | undefined,
    context: raw.context as number | undefined,
    ignoreCase: raw.ignoreCase as boolean | undefined,
  };
}

type MatchedLine = Omit<GrepMatch, 'path'>;

// The matching lines of a text, 1-indexed, without their line ending. The
// whole text is tried first: most files hold no match, and one scan costs far
// less than splitting them. A negative lookaround can see a line's end where
// the whole text has the next line, so such a pattern goes line by line.
function lineMatcher(args: GrepArgs): (text: string) => Iterable<MatchedLine> {
  const flags = args.ignoreCase === true ? 'i' : '';
  const context = args.context ?? 0;
  const one = new RegExp(args.pattern, flags);
  const anywhere = /\(\?<?!/u.test(args.pattern)
    ? undefined
    : new RegExp(args.pattern, `m${flags}`);
  return function* (text) {
    if (anywhere?.test(text) === false) return;
    const lines = text.split('\n');
    const at = (i: number): string => (lines[i] as string).replace(/\r$/u, '');
    // A final newline ends the last line; it does not start another.
    const end = lines.at(-1) === '' ? lines.length - 1 : lines.length;
    // The first line no match has claimed yet.
    let free = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = at(i);
      if (!one.test(line)) continue;
      const found = { line: i + 1, text: line };
      if (context === 0) {
        yield found;
        continue;
      }
      const before: string[] = [];
      for (let j = Math.max(free, i - context); j < i; j += 1) {
        before.push(at(j));
      }
      // Up to the next match, which starts its own entry.
      const after: string[] = [];
      while (after.length < context && i + 1 < end && !one.test(at(i + 1))) {
        i += 1;
        after.push(at(i));
      }
      free = i + 1;
      yield { ...found, before, after };
    }
  };
}

/**
 * A match as the model reads it: `path:line: text`, its context lines as
 * `path-line- text`, and `--` first when it does not touch the match before.
 */
export function grepMatchText(match: GrepMatch, previous?: GrepMatch): string {
  const { path, line, text, before, after } = match;
  const row = `${path}:${line}: ${text}\n`;
  if (before === undefined || after === undefined) return row;
  const first = line - before.length;
  const touches =
    previous === undefined ||
    (previous.path === path &&
      previous.line + (previous.after?.length ?? 0) + 1 === first);
  const beside = (lines: readonly string[], from: number): string =>
    lines.map((each, i) => `${path}-${from + i}- ${each}\n`).join('');
  return `${touches ? '' : '--\n'}${beside(before, first)}${row}${beside(after, line + 1)}`;
}

export const grepOperation: Operation<GrepArgs, GrepResult> = {
  name: 'grep',
  // Walk rules and caps, the line clip and the file
  // skips are part of what the model must know: a silent skip
  // or a silent cut reads as "no such file / no more matches".
  description: `Search file contents line by line with a JavaScript regex. Returns "path:line: text" lines under a header, at most maxMatches (default 100). context adds up to that many lines (at most 10) before and after each match as "path-line- text", with "--" between groups; they do not count against maxMatches. ignoreCase matches either case. Lines are clipped at ${GREP_MAX_LINE_LENGTH} characters (the header says so when they are). include keeps only the files whose path matches: a glob ("*.ts", "src/**/*.{ts,tsx}") or, with no glob character, a substring ("src/ui"). root may also name one file. Binary files (a NUL byte) are skipped and counted; files over ${GREP_MAX_FILE_BYTES} bytes are skipped and counted, and the result is then truncated. The search skips .git, node_modules and paths a .gitignore excludes, and never follows symlinks; it walks at most ${WALK_MAX_ENTRIES} entries and ${WALK_MAX_DEPTH} directory levels, and when a cap stops it the header names which one.`,
  replay: 'safe',
  validateArgs: validateGrepArgs,
  execute: async (_inv: ToolInvocation, args: GrepArgs, ctx: OpContext) => {
    const root = args.root ?? '.';
    refuseLinkEscape(ctx, 'grep', root);
    const max = args.maxMatches ?? GREP_DEFAULT_MAX;
    const wanted = args.include ? pathMatcher(args.include, 'path') : undefined;
    const linesOf = lineMatcher(args);
    const matches: GrepMatch[] = [];
    // A match beyond `max` was actually seen (not merely a window that ended
    // exactly at the cap) — the one condition under which `truncated` is
    // exact rather than conservative.
    let overCap = false;
    let hitBytes = false;
    let linesTruncated = false;
    let candidates = 0;
    let searched = 0;
    let skippedBinary = 0;
    let skippedOversized = 0;
    let resultBytes = 0;
    // Clip the TEXT, never the match — the line number stays exact and
    // `linesTruncated` says the text is partial.
    const clip = (text: string): string => {
      if (text.length <= GREP_MAX_LINE_LENGTH) return text;
      linesTruncated = true;
      return text.slice(0, GREP_MAX_LINE_LENGTH);
    };
    const end = await searchTree('grep', root, ctx, (entry) => {
      // An entry that is not a regular file (a FIFO, socket or device — the
      // walk lists them) is skipped: reading a FIFO could block the whole
      // run, and it is not a text-search candidate.
      if (!entry.isFile) return true;
      if (wanted !== undefined && !wanted(entry.path)) return true;
      candidates += 1;
      // Size first: an oversized file is never opened, so grep's memory is
      // bounded by the text bound, not by the largest file in the tree.
      if (entry.size > GREP_MAX_FILE_BYTES) {
        skippedOversized += 1;
        return true;
      }
      let text: string;
      try {
        text = ctx.env.fs.readFile(entry.path);
      } catch {
        // Vanished since the walk met it, or unreadable.
        return true;
      }
      // A NUL byte anywhere in the decoded content means binary (the rule).
      // read's sniff is deliberately BROADER — it also refuses a first chunk
      // that is not valid UTF-8 — and grep does not pay a second read for that:
      // a NUL-free invalid-UTF-8 file is still searched, which the tools page
      // states. The tool's contract is that binaries are never matched —
      // documented, and counted in the result — so this alone does not call the
      // search truncated.
      if (text.includes(NUL)) {
        skippedBinary += 1;
        return true;
      }
      searched += 1;
      for (const found of linesOf(text)) {
        if (matches.length >= max) {
          overCap = true;
          return false;
        }
        const match: GrepMatch = {
          path: entry.path,
          line: found.line,
          text: clip(found.text),
          ...(found.before === undefined
            ? {}
            : { before: found.before.map(clip) }),
          ...(found.after === undefined
            ? {}
            : { after: found.after.map(clip) }),
        };
        const bytes = Buffer.byteLength(grepMatchText(match, matches.at(-1)));
        if (resultBytes + bytes > GREP_RESULT_MAX_BYTES) {
          hitBytes = true;
          return false;
        }
        resultBytes += bytes;
        matches.push(match);
      }
      return true;
    });
    // An oversized file is a text candidate that was NOT searched, so the
    // result is partial and says so. A binary skip is the documented
    // contract instead — counted, not "truncated".
    const cut = overCap
      ? `result cap ${max} reached (maxMatches); results may be incomplete`
      : hitBytes
        ? `output cap ${GREP_RESULT_MAX_BYTES}B reached; results may be incomplete`
        : (walkNotice(end) ??
          (skippedOversized > 0
            ? `skipped ${skippedOversized} file(s) over the ${GREP_MAX_FILE_BYTES}B grep bound; results may be incomplete`
            : undefined));
    const notice =
      cut ??
      (candidates === 0 && wanted !== undefined
        ? `no file matches include "${args.include}"`
        : undefined);
    return {
      pattern: args.pattern,
      ...(args.ignoreCase === true ? { ignoreCase: true } : {}),
      matches,
      truncated: cut !== undefined,
      linesTruncated,
      searched,
      skippedBinary,
      skippedOversized,
      notice,
    };
  },
};
