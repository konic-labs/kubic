// What a settled turn's receipt says about its work: each file with the lines
// this turn added and removed, and the checks it ran with their results.

import { checkIn } from '../check-command.js';
import { sanitizeLaneText } from '../lane-text.js';
import { failureWord, testSummaryOf } from '../tool-card.js';
import type {
  ReceiptCheck,
  ReceiptFile,
  TranscriptEntry,
} from '../transcript-entry.js';
import type { JournalChangeLike } from '../view-panel.js';

type Rows = ReadonlyArray<JournalChangeLike>;

/**
 * The files changed since `since`. The journal keeps one row per file for the
 * whole session, so `earlier` (the rows when the turn began) says what a file
 * held then.
 */
export function turnFiles(
  rows: Rows,
  earlier: Rows,
  since: number,
): { readonly files: ReceiptFile[]; readonly unrestorable: string[] } {
  const known = new Map(earlier.map((row) => [row.path, row]));
  const changed = rows
    .filter((row) => row.timestamp >= since)
    .map((row) => ({ row, first: known.get(row.path) }))
    .filter(
      ({ row, first }) =>
        first === undefined ||
        first.after === null ||
        first.after !== row.after,
    );
  // What the tools wrote comes before what a command left behind.
  const ordered = [
    ...changed.filter(({ row }) => !row.unattributed),
    ...changed.filter(({ row }) => row.unattributed),
  ];
  return {
    files: ordered.map(({ row, first }) => {
      const gone = first?.op === 'delete';
      const before = first === undefined ? row.before : first.after;
      const created =
        gone ||
        (first === undefined &&
          row.before === null &&
          (row.op === 'create' || row.reversible));
      const state =
        row.op === 'delete' ? 'deleted' : created ? 'new' : undefined;
      return {
        path: sanitizeLaneText(row.path),
        ...lineCounts(
          before,
          row.after,
          created || before !== null,
          row.op === 'delete' || row.after !== null,
        ),
        ...(state === undefined ? {} : { state }),
      };
    }),
    unrestorable: ordered
      .filter(({ row }) => !row.reversible)
      .map(({ row }) => sanitizeLaneText(row.path)),
  };
}

// Lines added and removed — a multiset count (exact for the usual in-place
// edit); nothing when the journal does not have one of the two contents.
function lineCounts(
  before: string | null,
  after: string | null,
  beforeKnown: boolean,
  afterKnown: boolean,
): { readonly added?: number; readonly removed?: number } {
  if (!beforeKnown || !afterKnown) return {};
  // A final newline ends the last line; it is not an empty line.
  const lines = (text: string | null): string[] =>
    text === null || text === ''
      ? []
      : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  const pool = new Map<string, number>();
  for (const line of lines(before)) pool.set(line, (pool.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of lines(after)) {
    const left = pool.get(line) ?? 0;
    if (left > 0) pool.set(line, left - 1);
    else added += 1;
  }
  let removed = 0;
  for (const left of pool.values()) removed += left;
  return { added, removed };
}

/**
 * The checks among a turn's calls, each command once with its latest result.
 * One that ran before the turn's last file change is stale.
 */
export function turnChecks(
  cells: readonly TranscriptEntry[],
  ranInTurn: (toolCallId: string) => { durationMs?: number } | undefined,
): ReceiptCheck[] {
  const results = new Map(
    cells.flatMap((cell) =>
      cell.kind === 'output' && cell.toolCallId !== undefined
        ? [[cell.toolCallId, cell] as const]
        : [],
    ),
  );
  const checks = new Map<string, ReceiptCheck>();
  for (const cell of cells) {
    if (cell.kind !== 'tool' || cell.toolCallId === undefined) continue;
    const time = ranInTurn(cell.toolCallId);
    const result = results.get(cell.toolCallId);
    if (time === undefined || result === undefined) continue;
    if (result.display !== undefined && result.isError !== true) {
      for (const [label, check] of checks) {
        checks.set(label, { ...check, stale: true });
      }
      continue;
    }
    if (cell.markdown !== 'tool bash') continue;
    const check = checkIn(cell.detail ?? '');
    if (check === undefined) continue;
    checks.delete(check.label);
    checks.set(check.label, {
      command: check.label,
      result: check.decides
        ? failureWord(result.markdown, result.isError === true) === undefined
          ? 'passed'
          : 'failed'
        : resultFromOutput(result.markdown),
      ...(time.durationMs === undefined ? {} : { durationMs: time.durationMs }),
    });
  }
  return [...checks.values()];
}

// A check whose exit code was lost (`npm test | tail`) is judged by the
// summary its own output ends with.
function resultFromOutput(output: string): ReceiptCheck['result'] {
  const summary = testSummaryOf(output);
  if (summary === undefined) return 'unknown';
  return /\b(?:fail [1-9]|[1-9]\d* failed)/u.test(summary)
    ? 'failed'
    : 'passed';
}
