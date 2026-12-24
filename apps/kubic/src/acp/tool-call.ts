// How one of Kubic's tool calls looks in an editor: its title, its kind, the
// files it touches, and what it shows before and after it ran.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type {
  ToolCallContent,
  ToolCallLocation,
  ToolKind,
} from '@agentclientprotocol/sdk';
import type { FileJournalStore, JournalEntry } from '@kubic/exec/journal';

export type CallArgs = Readonly<Record<string, unknown>>;

/** The journal reads a finished edit is shown from. */
export type JournalReads = Pick<
  FileJournalStore,
  'entries' | 'readBefore' | 'readAfter'
>;

export interface CallFace {
  readonly title: string;
  readonly kind: ToolKind;
  readonly locations?: ToolCallLocation[];
}

// The longest result text and the longest diff (both sides together) a card
// carries. The whole of either stays in the session and the journal.
const RESULT_MAX_CHARS = 20_000;
const DIFF_MAX_CHARS = 400_000;

const KINDS: Readonly<Record<string, ToolKind>> = {
  read: 'read',
  ls: 'read',
  find: 'search',
  grep: 'search',
  write: 'edit',
  edit: 'edit',
  bash: 'execute',
  git_status: 'read',
  git_diff: 'read',
  git_log: 'read',
  git_show: 'read',
  git_conflict_status: 'read',
  git_worktree_list: 'read',
  git_stage: 'execute',
  git_commit: 'execute',
  git_branch: 'execute',
  git_checkpoint: 'execute',
  git_merge: 'execute',
};

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The title, kind and files of a call, from its arguments alone. */
export function callFace(name: string, args: CallArgs, cwd: string): CallFace {
  const path = text(args.path) ?? text(args.root);
  const line = typeof args.offset === 'number' ? args.offset : undefined;
  return {
    title: titleOf(name, args),
    kind: KINDS[name] ?? 'other',
    ...(path === undefined
      ? {}
      : {
          locations: [
            {
              path: resolve(cwd, path),
              ...(line === undefined ? {} : { line }),
            },
          ],
        }),
  };
}

function titleOf(name: string, args: CallArgs): string {
  const path = text(args.path);
  const root = text(args.root);
  const under = root === undefined || root === '.' ? '' : ` in ${root}`;
  switch (name) {
    case 'read':
      return `Read ${path ?? 'a file'}${lineRange(args)}`;
    case 'ls':
      return `List ${path ?? '.'}`;
    case 'find':
      return `Find ${text(args.nameContains) ?? 'files'}${under}`;
    case 'grep':
      return `Search ${text(args.pattern) ?? 'files'}${under}`;
    case 'write':
      return `Write ${path ?? 'a file'}`;
    case 'edit':
      return `Edit ${path ?? 'a file'}`;
    case 'bash':
      return text(args.command) ?? 'bash';
    default:
      return name.startsWith('git_')
        ? `git ${name.slice('git_'.length).replaceAll('_', ' ')}`
        : name;
  }
}

function lineRange(args: CallArgs): string {
  const { offset, limit } = args;
  if (typeof offset !== 'number' && typeof limit !== 'number') return '';
  const first = typeof offset === 'number' ? offset : 1;
  return typeof limit === 'number'
    ? ` (lines ${first}-${first + limit - 1})`
    : ` (from line ${first})`;
}

/** A file's text, null where there is no file, undefined when not shown. */
export type ReadFile = (path: string) => string | null | undefined;

/**
 * What a call is about to change, before it ran: the replaced fragment of an
 * edit, the new text of a write next to what the file holds now.
 */
export function plannedChange(
  name: string,
  args: CallArgs,
  cwd: string,
  readFile: ReadFile,
): ToolCallContent[] {
  const named = text(args.path);
  if (named === undefined) return [];
  const path = resolve(cwd, named);
  if (
    name === 'edit' &&
    typeof args.oldText === 'string' &&
    typeof args.newText === 'string'
  ) {
    return diffOf(path, args.oldText, args.newText);
  }
  if (name === 'write' && typeof args.content === 'string') {
    // A write outside the workspace is refused: nothing out there is read to
    // show it.
    const old = isInside(cwd, path) ? readFile(path) : undefined;
    // Without the old text a diff would call the file new.
    return old === undefined
      ? [textContent(fenced(bounded(args.content)))]
      : diffOf(path, old, args.content);
  }
  return [];
}

function isInside(cwd: string, path: string): boolean {
  const inside = relative(cwd, path);
  return (
    inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
  );
}

function diffOf(
  path: string,
  oldText: string | null,
  newText: string,
): ToolCallContent[] {
  if ((oldText?.length ?? 0) + newText.length > DIFF_MAX_CHARS) return [];
  return [{ type: 'diff', path, oldText, newText }];
}

/**
 * The change the journal recorded for a call: the whole file before and after,
 * so the editor can place it. Empty when the journal holds no text for it.
 */
export function recordedChange(
  journal: JournalReads | undefined,
  toolCallId: string,
  cwd: string,
): ToolCallContent[] {
  if (journal === undefined) return [];
  try {
    return journal
      .entries()
      .filter((entry) => entry.toolCallId === toolCallId)
      .flatMap((entry) => entryDiff(journal, entry, cwd));
  } catch {
    // The card keeps the planned change; the journal never stops a turn.
    return [];
  }
}

function entryDiff(
  journal: JournalReads,
  entry: JournalEntry,
  cwd: string,
): ToolCallContent[] {
  const after = journal.readAfter(entry);
  const before = journal.readBefore(entry);
  // A side the journal kept only the hash of (binary, or damaged).
  if (after === null || (before === null && entry.beforeHash !== null)) {
    return [];
  }
  return diffOf(resolve(cwd, entry.path), before, after);
}

/** A tool's own text as a card shows it: no escapes, bounded, fenced. */
export function outputContent(output: string): ToolCallContent[] {
  const shown = boundedOutput(output);
  return shown === '' ? [] : [textContent(fenced(shown))];
}

/** A tool's own text without escapes, cut to what a card carries. */
export function boundedOutput(output: string): string {
  const clean = stripVTControlCharacters(output).trimEnd();
  return clean.trim() === '' ? '' : bounded(clean);
}

export function textContent(body: string): ToolCallContent {
  return { type: 'content', content: { type: 'text', text: body } };
}

/** `body` as a Markdown code block that no run of backticks in it can end. */
export function fenced(body: string, language = ''): string {
  const longest = Math.max(
    0,
    ...[...body.matchAll(/`+/gu)].map((run) => run[0].length),
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${body}\n${fence}`;
}

// The end of a long output says how it went, so both ends stay.
function bounded(body: string): string {
  if (body.length <= RESULT_MAX_CHARS) return body;
  const half = RESULT_MAX_CHARS / 2;
  const left = body.length - RESULT_MAX_CHARS;
  return `${body.slice(0, half)}\n… ${left} characters left out …\n${body.slice(-half)}`;
}
