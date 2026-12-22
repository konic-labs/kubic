// The command on an approval card. When the host says where in it the ask comes
// from, each chained part gets a line of its own, the words that ask are
// marked, and the reason stands right under them.

import type { UiTheme } from '@kubic/core/ui/style';
import type { ApprovalViewRequest } from './approval-view.js';
import { visibleWidth } from './tui-boundary.js';
import { wrapStyled } from './ui/line.js';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// One command line as rows of at most `room` terminal COLUMNS,
// cut exactly where the room ends — never at a space, so a row break never
// hides one (`rm -rf /` + `tmp` reads the same as `rm -rf /tmp` under word
// wrap). The unit is the grapheme cluster (a combining or emoji ZWJ sequence
// is one unit) measured with pi-tui's own width; a unit wider than the room
// still gets a row of its own — nothing is skipped.
/** @internal */
export function wrapByColumns(line: string, room: number): string[] {
  const rows: string[] = [];
  let row = '';
  let used = 0;
  for (const { segment } of graphemes.segment(line)) {
    const cells = visibleWidth(segment);
    if (used > 0 && used + cells > room) {
      rows.push(row);
      row = '';
      used = 0;
    }
    row += segment;
    used += cells;
  }
  rows.push(row);
  return rows;
}

// Words that make a shell command destructive, shown bold in the card.
const DESTRUCTIVE =
  /(\brm\b(?:\s+-[A-Za-z]+)*|\bsudo\b|\bdd\b|\bmkfs\S*|\bchmod\s+-R\b|\bchown\s+-R\b|--force\b|\s-f\b|\bgit\s+push\b|\bgit\s+reset\s+--hard\b|\bdrop\b|\btruncate\b|>\s*\/dev\/\S+)/giu;

function emphasize(ui: UiTheme, text: string): string {
  let out = '';
  let last = 0;
  for (const hit of text.matchAll(DESTRUCTIVE)) {
    const at = hit.index ?? 0;
    out += ui.fg('fg0')(text.slice(last, at));
    out += ui.style({ fg: 'warn', bold: true })(hit[0]);
    last = at + hit[0].length;
  }
  return out + ui.fg('fg0')(text.slice(last));
}

type Cause = NonNullable<ApprovalViewRequest['cause']>;

interface CommandRow {
  readonly text: string;
  /** Whether the reason stands under this row. */
  readonly reason?: true;
}

/** The command's rows, styled, behind a `$`; each at most `room` columns. */
export function commandRows(
  ui: UiTheme,
  command: string,
  cause: Cause | undefined,
  reason: string,
  room: number,
): { readonly text: string; readonly reason: boolean }[] {
  const inner = Math.max(1, room - 2);
  const rows =
    cause === undefined
      ? command
          .split('\n')
          .flatMap((line) => wrapByColumns(line, inner))
          .map((row) => ({ text: emphasize(ui, row) }))
      : markedRows(ui, command, cause, reason, inner);
  return rows.map((row: CommandRow, at) => ({
    text: `${at === 0 ? ui.fg('fg2')('$ ') : '  '}${row.text}`,
    reason: row.reason === true,
  }));
}

function markedRows(
  ui: UiTheme,
  command: string,
  cause: Cause,
  reason: string,
  room: number,
): CommandRow[] {
  const rows: CommandRow[] = [];
  // A line of the command, or a part of one that starts at a break.
  const starts = new Set([0, ...cause.breaks]);
  for (const end of command.matchAll(/\n/gu)) starts.add(end.index + 1);
  const ordered = [...starts].sort((one, two) => one - two);
  let explained = false;
  for (const [index, start] of ordered.entries()) {
    const line = command
      .slice(start, ordered[index + 1] ?? command.length)
      .trimEnd();
    let at = start;
    for (const [part, row] of wrapWithin(line, room).entries()) {
      const indent = part === 0 ? '' : '  ';
      rows.push({ text: `${indent}${marked(ui, row, at, cause)}` });
      const hit = cause.hits.find(
        ([from, to]) => to > at && to <= at + row.length && from < to,
      );
      if (hit !== undefined && !explained) {
        explained = true;
        const column =
          indent.length + visibleWidth(row.slice(0, Math.max(0, hit[0] - at)));
        rows.push(...reasonRows(ui, reason, column, room));
      }
      at += row.length;
    }
  }
  return rows;
}

// The first row takes the whole room, the ones it goes on in stand two columns
// further in, so that they do not read as parts of their own.
function wrapWithin(line: string, room: number): string[] {
  const [first = '', ...rest] = wrapByColumns(line, room);
  return rest.length === 0
    ? [first]
    : [
        first,
        ...wrapByColumns(line.slice(first.length), Math.max(1, room - 2)),
      ];
}

function marked(ui: UiTheme, row: string, at: number, cause: Cause): string {
  const plain = ui.fg('fg1');
  let out = '';
  let last = 0;
  for (const [from, to] of cause.hits) {
    const start = Math.max(last, from - at);
    const end = Math.min(row.length, to - at);
    if (end <= start) continue;
    out += plain(row.slice(last, start));
    out += ui.style({ fg: 'warn', bold: true })(row.slice(start, end));
    last = end;
  }
  return out + plain(row.slice(last));
}

// `└ writes outside ~/proj` under the marked words, further left when it would
// not fit there.
function reasonRows(
  ui: UiTheme,
  reason: string,
  column: number,
  room: number,
): CommandRow[] {
  const width = visibleWidth(reason) + 2;
  const from = ' '.repeat(Math.max(0, Math.min(column, room - width)));
  return wrapStyled(reason, Math.max(1, room - 2)).map((row, at) => ({
    text: `${from}${ui.fg('warn')(at === 0 ? `└ ${row}` : `  ${row}`)}`,
    reason: true as const,
  }));
}
