// Coarse lane-entry cells for the transcript.
// Replicated lane snapshots: the TUI renders committed entries as
// coarse cells — no token deltas (Pi keeps those; routes no message
// events, so the transcript is built from the lane's own entries). Pure:
// entries in, cells out, no I/O.
//
// The lane hands entries back newest-first (Pi scans the branch from the
// tip), so cells are ordered by `seq` ascending — the transcript reads
// top-to-bottom as the session happened. Every cell id is derived from the
// entry id plus the part index, so a re-render replaces cells instead of
// duplicating them.

import type { LaneImagePart } from '@kubic/core/presentation';
import { imagePartOf } from './attachments.js';
import { sanitizeLaneText } from './lane-text.js';
import type {
  CellDisplay,
  TranscriptEntry,
  TranscriptEntryKind,
} from './transcript-entry.js';

// Entry shapes are structural on purpose: the tui package must never import
// agent/host implementation (dep-lint), so only the fields read here are
// typed.
export interface LaneEntryLike {
  readonly id?: unknown;
  readonly seq?: unknown;
  readonly type?: unknown;
  readonly message?: unknown;
  // A `compaction` cell carries why it happened (auto / manual /
  // overflow), rendered beside the marker.
  readonly reason?: unknown;
}

// Upper bound on the output a cell carries (the view collapses it further
// to TOOL_OUTPUT_PREVIEW_LINES unless the operator expands it with Ctrl-X).
/** @internal */
export const TOOL_RESULT_MAX_CHARS = 20_000;
const TOOL_RESULT_MAX_LINES = 400;
/** @internal */
export const TOOL_DETAIL_MAX_CHARS = 120;

const ROLE_USER = 'user';
const ROLE_ASSISTANT = 'assistant';
const ROLE_TOOL_RESULT = 'toolResult';

export const PROMPT_PREFIX = '› ';
const TOOL_CALL_PREFIX = 'tool ';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textOf(part: unknown): string | undefined {
  if (!isRecord(part)) return undefined;
  if (part.type !== 'text') return undefined;
  return typeof part.text === 'string' ? part.text : undefined;
}

// A reasoning part (Pi ThinkingContent). A redacted one carries
// only an opaque signature, so it has nothing to show.
function thinkingOf(part: unknown): string | undefined {
  if (!isRecord(part) || part.type !== 'thinking') return undefined;
  if (part.redacted === true) return undefined;
  return typeof part.thinking === 'string' ? part.thinking : undefined;
}

function nameOf(part: unknown): string | undefined {
  if (!isRecord(part)) return undefined;
  if (part.type !== 'toolCall') return undefined;
  return typeof part.name === 'string' ? part.name : undefined;
}

function toolCallIdOf(part: unknown, index: number): string {
  if (!isRecord(part)) return String(index);
  return typeof part.id === 'string' && part.id !== ''
    ? part.id
    : String(index);
}

function argumentsOf(part: unknown): unknown {
  return isRecord(part) ? part.arguments : undefined;
}

// A one-line summary of a tool call's arguments: the argument an operator
// recognises first (path, command, pattern, …), what a `find` looks for and
// where, else every argument by name. Untrusted (model-authored), so sanitized
// and newline-collapsed.
const PRIMARY_ARGUMENT_KEYS = [
  'command',
  'path',
  'file_path',
  'pattern',
  'query',
  'url',
] as const;

// `find` names its folder `root` and what it looks for `nameContains`.
function findSummary(args: Record<string, unknown>): string | undefined {
  const name = typeof args.nameContains === 'string' ? args.nameContains : '';
  const root = typeof args.root === 'string' ? args.root : '';
  if (name === '') return root === '' ? undefined : root;
  return root === '' || root === '.' ? name : `${name} in ${root}`;
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(argumentText).join(' ');
  return JSON.stringify(value) ?? '';
}

export function summarizeToolArguments(args: unknown): string {
  let summary = '';
  if (isRecord(args)) {
    const key = PRIMARY_ARGUMENT_KEYS.find(
      (candidate) => typeof args[candidate] === 'string',
    );
    if (key !== undefined) {
      summary = args[key] as string;
    } else {
      summary =
        findSummary(args) ??
        Object.entries(args)
          .map(([name, value]) => `${name} ${argumentText(value)}`)
          .join(', ');
    }
  } else if (typeof args === 'string') {
    summary = args;
  }
  const oneLine = sanitizeLaneText(summary).replace(/\s+/g, ' ').trim();
  if (oneLine.length <= TOOL_DETAIL_MAX_CHARS) return oneLine;
  return `${oneLine.slice(0, TOOL_DETAIL_MAX_CHARS - 1)}…`;
}

// The one-line OUTCOME of a finished tool call: the test summary the operator
// reads first (`17 passed`), else a non-zero shell exit code. Only the shell
// tool has either — a `read` of a file whose text happens to contain `17
// passed` must not turn into a test report — so the caller names the tool and
// anything else yields no outcome. Both fields come from untrusted tool output,
// so the returned text is sanitized and newline-collapsed before it reaches the
// tree.
/** @internal */
export const TOOL_OUTCOME_MAX_CHARS = 60;

// The one shell tool Kubic registers (`packages/agent/src/ops/bash.ts`);
// exit codes and test summaries are its results' vocabulary.
const SHELL_TOOL_NAME = 'bash';

// A tool-result entry carries its message as the first model message
// (pi-durable's EntryRecord) or as a plain `message` (the coarse lane cell
// shape); accept both so one helper serves the tree and the transcript.
function toolResultMessage(
  entry: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(entry)) return undefined;
  const model = entry.model;
  if (Array.isArray(model) && isRecord(model[0])) return model[0];
  return isRecord(entry.message) ? entry.message : undefined;
}

function toolResultText(entry: unknown): string | undefined {
  const message = toolResultMessage(entry);
  if (message === undefined || message.role !== ROLE_TOOL_RESULT) {
    return undefined;
  }
  if (!Array.isArray(message.content)) return undefined;
  const parts = (message.content as unknown[])
    .map(textOf)
    .filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join('\n');
}

// `Tests  17 passed (17)`, `Tests: 3 passed, 1 failed`, `ok 12 passed` — the
// first line carrying a count is the summary the operator wants.
function testSummaryOf(text: string): string | undefined {
  for (const line of text.split('\n')) {
    const passed = /\b(\d+)\s+passed\b/iu.exec(line)?.[1];
    const failed = /\b(\d+)\s+failed\b/iu.exec(line)?.[1];
    if (passed === undefined && failed === undefined) continue;
    const parts: string[] = [];
    if (passed !== undefined) parts.push(`${passed} passed`);
    if (failed !== undefined) parts.push(`${failed} failed`);
    return parts.join(', ');
  }
  return undefined;
}

// The pi-durable bash text opens with `[bash exit N (shell)]`; the older
// JSON shell record is unpacked to a trailing `exit N` line.
const BASH_EXIT_HEAD = /\[bash exit (\d+)\b/u;
const JSON_EXIT_LINE = /^exit (\d+)$/mu;

export function summarizeToolOutcome(
  entry: unknown,
  toolName?: string,
): string | undefined {
  if (toolName !== SHELL_TOOL_NAME) return undefined;
  const text = toolResultText(entry);
  if (text === undefined) return undefined;
  const body = unpackShellRecord(text);
  const summary = testSummaryOf(body);
  if (summary !== undefined) return boundOutcome(summary);
  const exit = BASH_EXIT_HEAD.exec(text)?.[1] ?? JSON_EXIT_LINE.exec(body)?.[1];
  // Exit 0 is the unremarkable case: the row stays short, only a failure
  // (or a test summary) earns an outcome.
  if (exit === undefined || exit === '0') return undefined;
  return `exit ${exit}`;
}

function boundOutcome(text: string): string {
  const oneLine = sanitizeLaneText(text).replace(/\s+/g, ' ').trim();
  if (oneLine.length <= TOOL_OUTCOME_MAX_CHARS) return oneLine;
  return `${oneLine.slice(0, TOOL_OUTCOME_MAX_CHARS - 1)}…`;
}

// Shell tools return a JSON record ({stdout, stderr, exitCode, …}); showing
// the raw JSON buries the output in escapes. The record is unpacked into
// what a terminal would have shown, plus a non-zero exit code.
function unpackShellRecord(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return text;
  }
  if (!isRecord(parsed)) return text;
  const stdout = parsed.stdout;
  const stderr = parsed.stderr;
  if (typeof stdout !== 'string' && typeof stderr !== 'string') return text;
  const lines: string[] = [];
  if (typeof stdout === 'string' && stdout.trim() !== '') {
    lines.push(stdout.replace(/\n+$/, ''));
  }
  if (typeof stderr === 'string' && stderr.trim() !== '') {
    lines.push(stderr.replace(/\n+$/, ''));
  }
  const code = parsed.exitCode;
  if (typeof code === 'number' && code !== 0) lines.push(`exit ${code}`);
  if (parsed.timedOut === true) lines.push('timed out');
  if (lines.length === 0) return '(no output)';
  return lines.join('\n');
}

function truncate(text: string): string {
  const clean = sanitizeLaneText(unpackShellRecord(text))
    .replace(/[ \t]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
  let bounded = clean;
  const lines = bounded.split('\n');
  if (lines.length > TOOL_RESULT_MAX_LINES) {
    bounded = `${lines.slice(0, TOOL_RESULT_MAX_LINES).join('\n')}\n…`;
  }
  if (bounded.length <= TOOL_RESULT_MAX_CHARS) return bounded;
  return `${bounded.slice(0, TOOL_RESULT_MAX_CHARS - 1)}…`;
}

// pi-durable wraps a compaction summary in a fixed preamble and <summary>
// tags (`harness/compaction.js`'s SUMMARY_PREFIX/SUFFIX). The operator wants
// the summary itself, so the wrapper is dropped when it is present.
function compactionSummaryOf(text: string): string {
  return text
    .replace(
      /^The conversation history before this point was compacted into the following summary:\s*\n*/u,
      '',
    )
    .replace(/^<summary>\s*\n?/u, '')
    .replace(/\n?<\/summary>\s*$/u, '')
    .trim();
}

// pi-durable closes a result that carries diagnostics (a refusal, a fault, a
// cut output) with one more text part, its lines inside <harness> tags
// (`harness/tool.js`'s renderDiagnostics). The tags are for the model.
function unwrapNotes(text: string): string {
  return /^<harness>\n([\s\S]*)\n<\/harness>$/u.exec(text)?.[1] ?? text;
}

// The display record a file change put in the result's details.
// Its text is file content — untrusted like every other lane string — so
// each row is sanitized after its `+12 ` / `-12 ` / ` 12 ` prefix (tabs then
// expand from the content's own first column).
const DIFF_ROW = /^([-+ ] *\d+ )(.*)$/u;

function displayOf(details: unknown): CellDisplay | undefined {
  if (!isRecord(details) || !isRecord(details.display)) return undefined;
  const display = details.display;
  if (
    display.kind === 'diff' &&
    typeof display.text === 'string' &&
    typeof display.added === 'number' &&
    typeof display.removed === 'number'
  ) {
    const text = display.text
      .split('\n')
      .map((row) => {
        const hit = DIFF_ROW.exec(row);
        return hit === null
          ? sanitizeLaneText(row)
          : `${hit[1]}${sanitizeLaneText(hit[2] ?? '')}`;
      })
      .join('\n');
    return {
      kind: 'diff',
      text,
      firstChangedLine:
        typeof display.firstChangedLine === 'number'
          ? display.firstChangedLine
          : 1,
      added: display.added,
      removed: display.removed,
      truncated: display.truncated === true,
    };
  }
  if (
    display.kind === 'write' &&
    typeof display.lines === 'number' &&
    typeof display.preview === 'string'
  ) {
    return {
      kind: 'write',
      newFile: display.newFile === true,
      lines: display.lines,
      preview: sanitizeLaneText(display.preview),
    };
  }
  return undefined;
}

// The cells of a committed entry, built once: an entry never changes, and
// the transcript asks for every entry's cells again on each lane event.
const entryCells = new WeakMap<LaneEntryLike, readonly TranscriptEntry[]>();

function cellsForEntry(entry: LaneEntryLike): readonly TranscriptEntry[] {
  let cells = entryCells.get(entry);
  if (cells === undefined) {
    cells = buildCells(entry);
    entryCells.set(entry, cells);
  }
  return cells;
}

function buildCells(entry: LaneEntryLike): TranscriptEntry[] {
  const id = typeof entry.id === 'string' ? entry.id : '';
  if (id === '') return [];
  if (entry.type === 'compaction' || entry.type === 'reset') {
    // A compaction summary (and a reset handoff) is part of the
    // session's story — the transcript shows it instead of dropping it. The
    // text is untrusted like any other lane text, so it is sanitized here.
    if (!isRecord(entry.message)) return [];
    if (!Array.isArray(entry.message.content)) return [];
    const text = (entry.message.content as unknown[])
      .map(textOf)
      .filter((part): part is string => part !== undefined)
      .map(sanitizeLaneText)
      .join('\n')
      .trim();
    if (text === '') return [];
    const summary =
      entry.type === 'compaction' ? compactionSummaryOf(text) : text;
    const reason =
      typeof entry.reason === 'string' && entry.reason !== ''
        ? sanitizeLaneText(entry.reason)
        : undefined;
    return [
      {
        id: `${id}:${entry.type}`,
        kind: entry.type === 'compaction' ? 'compaction' : 'text',
        markdown: summary === '' ? text : summary,
        ...(reason === undefined ? {} : { detail: reason }),
      },
    ];
  }
  if (entry.type !== 'message') return [];
  if (!isRecord(entry.message)) return [];
  const role = entry.message.role;
  if (!Array.isArray(entry.message.content)) return [];
  const parts = entry.message.content as unknown[];
  const cells: TranscriptEntry[] = [];
  const push = (
    key: string,
    kind: TranscriptEntryKind,
    markdown: string,
    extra: Partial<
      Pick<
        TranscriptEntry,
        'detail' | 'isError' | 'toolCallId' | 'images' | 'timestamp'
      >
    > = {},
  ): void => {
    if (markdown === '') return;
    cells.push({ id: `${id}:${key}`, kind, markdown, ...extra });
  };
  // Pi stamps every message; the prompt block shows the time.
  const stamp =
    typeof entry.message.timestamp === 'number' &&
    Number.isFinite(entry.message.timestamp)
      ? { timestamp: entry.message.timestamp }
      : {};
  if (role === ROLE_USER) {
    // An attached image is part of the prompt, not text. A
    // prompt cell with images and no text (an image-only submit) still
    // renders, so the attachment is never invisible.
    const images = parts
      .map(imagePartOf)
      .filter((part): part is LaneImagePart => part !== undefined);
    const text = parts
      .map(textOf)
      .filter((t) => t !== undefined)
      .map((t) => sanitizeLaneText(t))
      .join('\n');
    const hasImages = images.length > 0;
    push(
      'user',
      'prompt',
      text === ''
        ? hasImages
          ? PROMPT_PREFIX
          : ''
        : `${PROMPT_PREFIX}${text}`,
      { ...(hasImages ? { images } : {}), ...stamp },
    );
    return cells;
  }
  if (role === ROLE_TOOL_RESULT) {
    const text = parts
      .map(textOf)
      .filter((t) => t !== undefined)
      .map((t, index, all) => (index === all.length - 1 ? unwrapNotes(t) : t))
      .map(truncate)
      .filter((t) => t !== '')
      .join('\n');
    const message = entry.message;
    const extra: {
      isError?: boolean;
      toolCallId?: string;
      display?: CellDisplay;
    } = {};
    if (message.isError === true) extra.isError = true;
    if (typeof message.toolCallId === 'string' && message.toolCallId !== '') {
      extra.toolCallId = message.toolCallId;
    }
    const display = displayOf(message.details);
    if (display !== undefined) extra.display = display;
    push(
      'result',
      'output',
      text === '' && extra.toolCallId !== undefined ? '(no output)' : text,
      extra,
    );
    return cells;
  }
  if (role === ROLE_ASSISTANT) {
    parts.forEach((part, index) => {
      const thinking = thinkingOf(part);
      if (thinking !== undefined) {
        push(
          `thinking:${index}`,
          'thinking',
          sanitizeLaneText(thinking).trim(),
          stamp,
        );
        return;
      }
      const text = textOf(part);
      if (text !== undefined) {
        push(
          `text${index === 0 ? '' : `:${index}`}`,
          'text',
          sanitizeLaneText(text).trim(),
        );
        return;
      }
      const name = nameOf(part);
      if (name !== undefined) {
        // The tool NAME is untrusted too: it comes from the model's tool
        // call, so it can carry the same control sequences as the text
        // (a name of `evil\x1b[2Jname`
        // rendered the clear-screen sequence into the frame).
        const callId = toolCallIdOf(part, index);
        const detail = summarizeToolArguments(argumentsOf(part));
        push(callId, 'tool', `${TOOL_CALL_PREFIX}${sanitizeLaneText(name)}`, {
          ...(detail === '' ? {} : { detail }),
          ...(isRecord(part) && typeof part.id === 'string' && part.id !== ''
            ? { toolCallId: part.id }
            : {}),
        });
      }
    });
    return cells;
  }
  return cells;
}

// The committed user prompts of a lane's entries, newest last —
// the text a resumed session's editor history is seeded with. A compaction
// summary (role user inside a `compaction` entry) and an image-only prompt
// are not prompts to recall.
export function userPromptsOf(entries: ReadonlyArray<LaneEntryLike>): string[] {
  const prompts: string[] = [];
  for (const entry of entries) {
    if (entry.type !== 'message' || !isRecord(entry.message)) continue;
    if (entry.message.role !== ROLE_USER) continue;
    if (!Array.isArray(entry.message.content)) continue;
    const text = (entry.message.content as unknown[])
      .map(textOf)
      .filter((t) => t !== undefined)
      .join('\n')
      .trim();
    if (text !== '') prompts.push(text);
  }
  return prompts;
}

export function entriesToCells(
  entries: ReadonlyArray<LaneEntryLike>,
): TranscriptEntry[] {
  const ordered = [...entries].sort((left, right) => {
    const a = typeof left.seq === 'number' ? left.seq : 0;
    const b = typeof right.seq === 'number' ? right.seq : 0;
    return a - b;
  });
  const cells: TranscriptEntry[] = [];
  for (const entry of ordered) {
    for (const cell of cellsForEntry(entry)) cells.push(cell);
  }
  return cells;
}
