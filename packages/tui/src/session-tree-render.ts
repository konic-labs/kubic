// The session tree drawn the way pi draws its tree: a header (the title, the
// keys, the search), then one row per entry: the cursor's gutter, the tree's
// indentation with its connectors and fold marks, a bullet on the path to the
// current entry, the entry's label and the entry itself, then the position.
// A deep selection pans the rows sideways so its text stays in view, while
// the cursor's gutter never moves.
import type { UiTheme } from '@kubic/core/ui/style';
import type {
  SessionTreeState,
  TreeEntryLike,
  TreeFilter,
} from './session-tree.js';
import type { TreeRow } from './session-tree-layout.js';
import {
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from './tui-boundary.js';
import { frameInnerWidth, frameLines } from './ui/frame.js';
import { KEY_HINT_GAP, type KeyHint, keyHintText } from './ui/key-hints.js';
import { fitLine, leftRight } from './ui/line.js';
import { fillLine } from './ui/surface.js';

const TITLE = 'Session tree';
// The cursor's gutter: `› ` on the selected row, kept while the rows pan.
const GUTTER = 2;
// Panning keeps at least this much of the selected entry's text in view,
// with a little of the tree before it.
const MIN_TEXT = 4;
const MAX_TEXT = 20;
const MIN_CONTEXT = 2;
const MAX_CONTEXT = 12;
// An entry's text is cut here before it is drawn; a row never shows more.
const MAX_TEXT_CHARS = 200;

// The filter in force, as the title names it.
const FILTER_NAME: Record<TreeFilter, string> = {
  default: '',
  'no-tools': 'no tool results',
  'user-only': 'prompts only',
  'labeled-only': 'labelled only',
  all: 'everything',
};

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return [...flat].slice(0, MAX_TEXT_CHARS).join('');
}

/** `14:05` today, `3/7 14:05` this year, `24/3/7 14:05` before. */
/** @internal */
export function formatLabelTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const two = (value: number): string => String(value).padStart(2, '0');
  const time = `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return time;
  const day = `${date.getMonth() + 1}/${date.getDate()}`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${time}`;
  return `${String(date.getFullYear()).slice(-2)}/${day} ${time}`;
}

// The entry itself: its role in its colour, then its text.
function entryText(ui: UiTheme, entry: TreeEntryLike): string {
  const text = oneLine(entry.text);
  switch (entry.kind) {
    case 'user':
      return `${ui.fg('accent')('user: ')}${text}`;
    case 'assistant': {
      const role = ui.fg('fg2')('assistant: ');
      if (entry.state === 'aborted')
        return `${role}${ui.fg('fg2')('(aborted)')}`;
      if (entry.state === 'error') return `${role}${ui.fg('err')(text)}`;
      if (entry.state === 'empty')
        return `${role}${ui.fg('fg2')('(no content)')}`;
      return `${role}${text}`;
    }
    case 'tool':
      return ui.fg('fg2')(`[${text}]`);
    case 'compaction':
      return ui.fg('info')(
        text === '' ? '[compaction]' : `[compaction: ${text}]`,
      );
    case 'reset':
      return `${ui.fg('warn')('[reset]: ')}${text}`;
    case 'system':
      return ui.fg('fg3')('[system]');
    default:
      return ui.fg('fg3')(`[${text}]`);
  }
}

// The tree's indentation for a row: three cells per level, with a gutter
// (│) where an open branch passes and the connector (├─ └─) where the row
// joins its branch point; the connector's second cell is the fold mark.
function indentation(
  state: SessionTreeState,
  row: TreeRow,
  displayIndent: number,
): string {
  const connector = row.showConnector && !row.virtualRootChild;
  const connectorAt = connector ? displayIndent - 1 : -1;
  const chars: string[] = [];
  for (let cell = 0; cell < displayIndent * 3; cell += 1) {
    const level = Math.floor(cell / 3);
    const column = cell % 3;
    const gutter = row.gutters.find((g) => g.position === level);
    if (gutter !== undefined) {
      chars.push(column === 0 && gutter.show ? '│' : ' ');
    } else if (level === connectorAt) {
      if (column === 0) chars.push(row.isLast ? '└' : '├');
      else if (column === 1) {
        chars.push(
          state.isFolded(row.id) ? '⊞' : state.isFoldable(row.id) ? '⊟' : '─',
        );
      } else chars.push(' ');
    } else chars.push(' ');
  }
  return chars.join('');
}

interface DrawnRow {
  readonly gutter: string;
  readonly body: string;
  // Where the entry's own text starts in the body (after the tree).
  readonly anchor: number;
  readonly selected: boolean;
}

function drawRow(
  ui: UiTheme,
  state: SessionTreeState,
  row: TreeRow,
  selected: boolean,
): DrawnRow {
  const entry = state.entry(row.id) as TreeEntryLike;
  const displayIndent = state.multipleRoots
    ? Math.max(0, row.indent - 1)
    : row.indent;
  const tree = ui.fg('fg3')(indentation(state, row, displayIndent));
  const foldInConnector = row.showConnector && !row.virtualRootChild;
  const fold =
    state.isFolded(row.id) && !foldInConnector ? ui.fg('accent')('⊞ ') : '';
  const path = state.isOnPath(row.id) ? ui.fg('accent')('• ') : '';
  const label =
    entry.label === undefined ? '' : ui.fg('warn')(`[${entry.label}] `);
  const time =
    state.labelTimes && entry.label !== undefined && entry.labelAt !== undefined
      ? ui.fg('fg2')(`${formatLabelTime(entry.labelAt)} `)
      : '';
  const text = entryText(ui, entry);
  const lead = `${tree}${fold}${path}`;
  return {
    gutter: selected ? ui.fg('accent')('▌ ') : '  ',
    body: `${lead}${label}${time}${selected ? ui.style({ bold: true })(text) : text}`,
    anchor: visibleWidth(lead),
    selected,
  };
}

// Pan the bodies left when the selected row's text starts too far right to
// read; the gutter stays.
function pan(ui: UiTheme, rows: readonly DrawnRow[], width: number): string[] {
  const viewport = Math.max(0, width - GUTTER);
  const widest = rows.reduce(
    (max, row) => Math.max(max, visibleWidth(row.body)),
    0,
  );
  const most = Math.max(0, widest - viewport);
  const selected = rows.find((row) => row.selected);
  let shift = 0;
  if (selected !== undefined && most > 0) {
    const keep = Math.min(
      MAX_TEXT,
      Math.max(MIN_TEXT, Math.floor(viewport / 3)),
    );
    if (selected.anchor > viewport - keep) {
      const context = Math.min(
        MAX_CONTEXT,
        Math.max(MIN_CONTEXT, Math.floor(viewport / 4)),
      );
      shift = Math.min(most, selected.anchor - context);
    }
  }
  return rows.map((row) => {
    const body =
      shift > 0 ? sliceByColumn(row.body, shift, viewport, true) : row.body;
    const line = truncateToWidth(`${row.gutter}${body}`, width, '');
    return row.selected ? fillLine(ui, line, width, 'bg3') : line;
  });
}

/**
 * The rows in view, or why there are none.
 * @internal
 */
export function renderTreeRows(
  ui: UiTheme,
  state: SessionTreeState,
  width: number,
): string[] {
  const rows = state.rows;
  if (rows.length === 0) {
    const why =
      state.search === ''
        ? 'no entries here'
        : 'no entry matches — esc clears the search';
    return [fitLine(ui.fg('fg2')(`  ${why}`), width)];
  }
  const index = state.selectedIndex;
  const start = Math.max(
    0,
    Math.min(
      index - Math.floor(state.maxVisible / 2),
      rows.length - state.maxVisible,
    ),
  );
  const drawn = rows
    .slice(start, start + state.maxVisible)
    .map((row, offset) => drawRow(ui, state, row, start + offset === index));
  return pan(ui, drawn, width);
}

// The key hints, wrapped whole at the width.
function keyLines(
  ui: UiTheme,
  hints: readonly KeyHint[],
  width: number,
): string[] {
  const lines: string[] = [];
  for (const hint of hints) {
    const text = keyHintText(ui, hint);
    const last = lines.at(-1);
    const joined = `${last}${KEY_HINT_GAP}${text}`;
    if (last !== undefined && visibleWidth(joined) <= width) {
      lines[lines.length - 1] = joined;
    } else lines.push(text);
  }
  return lines;
}

/** The mark before the search and the label field. */
export const TREE_FIELD_MARK = '› ';

export interface TreeFrameParts {
  /** The search or label field as Pi's Input draws it, with its cursor. */
  readonly field: string;
  /** What the field is for, on its right. */
  readonly hint: string;
  /** The field takes a label for the selected entry. */
  readonly labelling: boolean;
  readonly keys: readonly KeyHint[];
}

/**
 * The tree in its frame: the title with the filter in force and the position
 * on the top rule, then the field, the rows and the keys.
 */
export function renderTreeFrame(
  ui: UiTheme,
  state: SessionTreeState,
  width: number,
  parts: TreeFrameParts,
): string[] {
  const inner = frameInnerWidth(width);
  const about = [
    FILTER_NAME[state.filter],
    state.labelTimes ? 'label times' : '',
    parts.labelling ? 'label this entry' : '',
  ]
    .filter((text) => text !== '')
    .map((text) => ` · ${text}`)
    .join('');
  const count = state.rows.length;
  const position = `${count === 0 ? 0 : state.selectedIndex + 1} of ${count}`;
  const field = leftRight(
    `${ui.style({ fg: 'accent', bold: true })(TREE_FIELD_MARK)}${parts.field}`,
    ui.fg('fg2')(parts.hint),
    inner,
  );
  const keys = keyLines(ui, parts.keys, inner);
  const foot = keys.length === 0 ? [] : ['', ...keys];
  return frameLines(
    ui,
    [field, '', ...renderTreeRows(ui, state, inner), ...foot],
    width,
    {
      title: `${ui.style({ fg: 'accent', bold: true })(TITLE)}${ui.fg('fg2')(about)}`,
      rightLabel: ui.fg('fg2')(position),
    },
  );
}
