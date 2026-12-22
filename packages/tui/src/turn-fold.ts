// Finished turns fold to one line: once a turn is over, its calls matter less
// than its answer. The line says which tools ran, what failed and which files
// changed; the answer, the prompt and a compaction stay as they are. Older
// turns say their time and cost on that line too, in place of their receipt.

import { formatCost } from '@kubic/core/cli/kit';
import { FAIL } from '@kubic/core/ui/glyphs';
import type { UiTheme } from '@kubic/core/ui/style';
import { failureWord } from './tool-card.js';
import type {
  ReceiptFile,
  TranscriptBlock,
  TranscriptEntry,
  TurnReceipt,
} from './transcript-entry.js';
import { plainText } from './transcript-text.js';
import { visibleWidth } from './tui-boundary.js';
import { formatThinkingTime, lineCounts } from './turn-receipt.js';
import { closeOpenStyles, fitLine, leftRight } from './ui/line.js';

const CLOSED = '▸';
const OPEN = '▾';
// Narrower than this the line keeps its room for the tools.
const HINT_WIDTH = 80;

interface ToolTally {
  readonly name: string;
  count: number;
  readonly failures: string[];
}

export interface TurnFold {
  readonly id: string;
  /** The cells the line stands for, in order. */
  readonly cells: readonly TranscriptEntry[];
  readonly tools: readonly ToolTally[];
  readonly files: readonly ReceiptFile[];
  /** The receipt this line replaces. */
  readonly receipt?: TurnReceipt;
  /** The newest folded turn: its line names the key that opens it. */
  readonly newest: boolean;
}

interface FoldPlan {
  /** Each folded cell's turn. */
  readonly byCell: ReadonlyMap<string, TurnFold>;
  /** Receipts whose turn's line already says it all. */
  readonly spent: ReadonlySet<string>;
}

const NO_FOLDS: FoldPlan = { byCell: new Map(), spent: new Set() };

/**
 * Which turns are folded now. A turn folds only while the view follows the
 * end: rows above a reader never move away.
 */
export class TurnFolds {
  /** How many turns are over. */
  settled = 0;
  following: () => boolean = () => true;
  private folded = 0;
  private plan: FoldPlan | undefined;

  /** The cells changed, so the plan is made again. */
  reset(): void {
    this.plan = undefined;
  }

  of(cells: readonly TranscriptEntry[]): FoldPlan {
    if (
      this.folded !== this.settled &&
      (this.settled < this.folded || this.following())
    ) {
      this.folded = this.settled;
      this.plan = undefined;
    }
    this.plan ??= planFolds(cells, this.folded);
    return this.plan;
  }

  /** The turn whose line has this id. */
  byId(cells: readonly TranscriptEntry[], id: string): TurnFold | undefined {
    for (const fold of this.of(cells).byCell.values()) {
      if (fold.id === id) return fold;
    }
    return undefined;
  }
}

// A result's failure never changes, and a snapshot keeps the object of an
// unchanged cell, so each result is read once.
const failures = new WeakMap<TranscriptEntry, string>();

function failureOf(result: TranscriptEntry | undefined): string {
  if (result === undefined) return '';
  let word = failures.get(result);
  if (word === undefined) {
    word = failureWord(result.markdown, result.isError === true) ?? '';
    failures.set(result, word);
  }
  return word;
}

/** The folds of the first `settled` turns; a turn starts at its prompt. */
function planFolds(
  cells: readonly TranscriptEntry[],
  settled: number,
): FoldPlan {
  if (settled <= 0) return NO_FOLDS;
  const starts = cells.flatMap((cell, at) =>
    cell.kind === 'prompt' ? [at] : [],
  );
  const byCell = new Map<string, TurnFold>();
  const spent = new Set<string>();
  starts.slice(0, settled).forEach((start, turn) => {
    const end = starts[turn + 1] ?? cells.length;
    const prompt = cells[start] as TranscriptEntry;
    const work = cells.slice(start + 1, end);
    const hidden = foldedCells(work);
    if (hidden.length === 0) return;
    const receipt = work.filter((cell) => cell.kind === 'receipt').at(-1);
    const merged =
      end < cells.length && receipt?.receipt?.outcome === 'completed';
    if (merged) spent.add(receipt.id);
    const fold: TurnFold = {
      id: `fold:${prompt.id}`,
      newest: turn === settled - 1,
      cells: hidden,
      tools: tallyOf(hidden),
      // The last turn's receipt names the files itself.
      files:
        receipt === undefined || merged
          ? (receipt?.receipt?.changes ?? changedFiles(hidden))
          : [],
      ...(merged ? { receipt: receipt.receipt } : {}),
    };
    for (const cell of hidden) byCell.set(cell.id, fold);
  });
  return { byCell, spent };
}

// What a turn's line stands for: the calls, the reasoning, and what the model
// said between calls. The text after the last call is the answer; a turn that
// ended on a call keeps its last text instead.
function foldedCells(work: readonly TranscriptEntry[]): TranscriptEntry[] {
  const isCall = (cell: TranscriptEntry): boolean =>
    cell.kind === 'tool' || cell.kind === 'output';
  const positions = (matches: (cell: TranscriptEntry) => boolean): number[] =>
    work.flatMap((cell, at) => (matches(cell) ? [at] : []));
  const lastCall = positions(isCall).at(-1);
  if (lastCall === undefined) return [];
  const lastText = positions((cell) => cell.kind === 'text').at(-1);
  return work.filter(
    (cell, at) =>
      isCall(cell) ||
      cell.kind === 'thinking' ||
      (cell.kind === 'text' && at < lastCall && at !== lastText),
  );
}

function resultsOf(
  cells: readonly TranscriptEntry[],
): ReadonlyMap<string, TranscriptEntry> {
  return new Map(
    cells.flatMap((cell) =>
      cell.kind === 'output' && cell.toolCallId !== undefined
        ? [[cell.toolCallId, cell] as const]
        : [],
    ),
  );
}

function tallyOf(cells: readonly TranscriptEntry[]): ToolTally[] {
  const results = resultsOf(cells);
  const tally = new Map<string, ToolTally>();
  for (const cell of cells) {
    if (cell.kind !== 'tool') continue;
    const name = cell.markdown.replace(/^tool /u, '');
    const row = tally.get(name) ?? { name, count: 0, failures: [] };
    row.count += 1;
    const failure = failureOf(results.get(cell.toolCallId ?? ''));
    if (failure !== '') row.failures.push(failure);
    tally.set(name, row);
  }
  return [...tally.values()];
}

// The files a turn's own edits changed, for a turn without a receipt (one of
// an earlier process): each path once, its counts added up.
function changedFiles(cells: readonly TranscriptEntry[]): ReceiptFile[] {
  const results = resultsOf(cells);
  const files = new Map<string, ReceiptFile>();
  for (const cell of cells) {
    const display = results.get(cell.toolCallId ?? '')?.display;
    if (cell.kind !== 'tool' || display === undefined) continue;
    const path = cell.detail ?? '';
    const known = files.get(path);
    const added = display.kind === 'diff' ? display.added : display.lines;
    const removed = display.kind === 'diff' ? display.removed : 0;
    files.set(path, {
      path,
      added: (known?.added ?? 0) + added,
      removed: (known?.removed ?? 0) + removed,
    });
  }
  return [...files.values()];
}

/**
 * `▸ 5 tools: read 2, grep, bash ✕ exit 1   src/slug.js +2` with the turn's
 * time and cost on the right.
 */
function renderFoldLine(
  ui: UiTheme,
  fold: TurnFold,
  open: boolean,
  width: number,
  expandKey: string,
): string {
  const { receipt } = fold;
  const hint =
    fold.newest && !open && width >= HINT_WIDTH
      ? `${ui.fg('fg1')(expandKey)}${ui.fg('fg2')(' expand')} `
      : '';
  const right =
    receipt === undefined
      ? hint
      : `${ui.fg('fg1')(`${formatThinkingTime(receipt.elapsedMs)} · ${formatCost(receipt.costUsd)}`)} `;
  const total = fold.tools.reduce((sum, tool) => sum + tool.count, 0);
  const names = fold.tools.map((tool) => {
    const label = `${tool.name}${tool.count === 1 ? '' : ` ${tool.count}`}`;
    if (tool.failures.length === 0) return ui.fg('fg1')(label);
    const word =
      tool.failures.length === 1
        ? tool.failures[0]
        : `${tool.failures.length} failed`;
    return `${ui.fg('fg1')(label)} ${ui.fg('err')(`${FAIL} ${word}`)}`;
  });
  let left = `  ${ui.fg('fg1')(`${open ? OPEN : CLOSED} ${total} tool${total === 1 ? '' : 's'}: `)}${names.join(ui.fg('fg1')(', '))}`;
  const room = width - visibleWidth(right) - 1;
  // The files that fit, then how many more there are.
  for (const [at, file] of fold.files.entries()) {
    const counts = lineCounts(ui, file);
    const next = `${left}   ${ui.fg('fg0')(file.path)}${counts === '' ? '' : ` ${counts}`}`;
    const rest = fold.files.length - at - 1;
    const more = (count: number): string =>
      count === 0
        ? ''
        : `   ${ui.fg('fg1')(`+${count} file${count === 1 ? '' : 's'}`)}`;
    if (visibleWidth(`${next}${more(rest)}`) > room) {
      left += more(rest + 1);
      break;
    }
    left = next;
  }
  return right === '' ? fitLine(left, width) : leftRight(left, right, width);
}

/** Adds a finished turn's line to `out`: the block it is there. */
export function foldBlock(
  out: string[],
  ui: UiTheme,
  fold: TurnFold,
  open: boolean,
  width: number,
  expandKey: string,
): TranscriptBlock {
  out.push(closeOpenStyles(renderFoldLine(ui, fold, open, width, expandKey)));
  const text = plainText(renderFoldLine(ui, fold, true, width, ''))
    .trim()
    .slice(2);
  return {
    id: fold.id,
    kind: 'fold',
    firstRow: out.length - 1,
    rowCount: 1,
    copyText: text,
    metaText: text,
  };
}
