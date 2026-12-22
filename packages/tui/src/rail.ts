// The rail: what a wide terminal shows beside the transcript. What runs and
// what is queued, the files this session changed, how full the context is, and
// what it cost. A short rail gives up rows in that order of worth: first the
// file names, then the blank rows, then the files, then what runs.

import { formatCost, formatTokens } from '@kubic/core/cli/kit';
import { PROSE } from '@kubic/core/ui/glyphs';
import type { UiTheme } from '@kubic/core/ui/style';
import { formatTurnClock } from './editor-frame.js';
import { compactCount, type StatusTurnState } from './status-bar.js';
import type { ReceiptFile } from './transcript-entry.js';
import { visibleWidth } from './tui-boundary.js';
import { lineCounts } from './turn-receipt.js';
import { exactWidth, fitLine, leftRight } from './ui/line.js';
import { gauge, sectionLabel } from './ui/marks.js';

/** From this many columns on, the transcript has room for a rail beside it. */
export const RAIL_COLUMNS = 150;
/** Its whole width: the edge, two cells of room, the text, one cell. */
export const RAIL_CELLS = 44;
const EDGE_CELLS = 3;
const TEXT_CELLS = RAIL_CELLS - EDGE_CELLS - 1;

/** The calls it names when several run at once. */
const RUNNING_ROWS = 3;
// A cap this close is worth a colour.
const NEAR_CAP = 0.8;

export interface RailSpendLimit {
  readonly spentUsd: number;
  readonly capUsd: number;
  readonly per: 'run' | 'day';
}

export interface RailInfo {
  readonly turn: StatusTurnState;
  readonly running: ReadonlyArray<{
    readonly text: string;
    readonly ms: number;
  }>;
  readonly queued: readonly string[];
  /** Absent while a panel shows them. */
  readonly files?: readonly ReceiptFile[];
  readonly reviewKey: string;
  readonly context?: {
    readonly used: number;
    readonly window: number;
    readonly compactsAt?: number;
  };
  readonly costUsd: number;
  readonly limits: readonly RailSpendLimit[];
}

/**
 * The rail's rows, each `RAIL_CELLS` wide. With a `height` there are at least
 * that many, and no more as long as its smallest form fits.
 */
export function renderRail(
  ui: UiTheme,
  info: RailInfo,
  height?: number,
): string[] {
  const edge = `${ui.fg('fg3')('│')}  `;
  const text = fitted(ui, info, height ?? Number.POSITIVE_INFINITY);
  const missing = Math.max(0, (height ?? 0) - text.length);
  return [...text, ...Array.from({ length: missing }, () => '')].map(
    (row) => `${edge}${exactWidth(row, TEXT_CELLS)} `,
  );
}

function fitted(ui: UiTheme, info: RailInfo, height: number): string[] {
  const now = nowRows(ui, info);
  const rest = [contextRows(ui, info), spendRows(ui, info)];
  const files = info.files ?? [];
  const stack = (sections: string[][], gap: string[]): string[] =>
    sections
      .filter((rows) => rows.length > 0)
      .flatMap((rows) => [...gap, ...rows]);
  const fixed = stack([now, ...rest], ['']).length;
  const forms = [
    // The files take the rows the other sections leave.
    () =>
      stack(
        [now, fileRows(ui, info, files, height - fixed - 1), ...rest],
        [''],
      ),
    () => stack([now, fileRows(ui, info, files, 0), ...rest], []),
    () => stack([now, ...rest], []),
  ];
  for (const form of forms) {
    const rows = form();
    if (rows.length <= height) return rows;
  }
  return stack(rest, []);
}

function nowRows(ui: UiTheme, info: RailInfo): string[] {
  const rows = [sectionLabel(ui, 'now')];
  const mark = (role: 'accent' | 'warn'): string => `${ui.fg(role)(PROSE)} `;
  if (info.turn === 'approval') {
    rows.push(`${mark('warn')}${ui.fg('warn')('waiting for you')}`);
  } else if (info.turn === 'cancelling') {
    rows.push(ui.fg('fg2')('cancelling…'));
  } else if (info.turn === 'working') {
    for (const call of info.running.slice(0, RUNNING_ROWS)) {
      const time = ui.fg('fg1')(` · ${runningTime(call.ms)}`);
      const room = TEXT_CELLS - 2 - visibleWidth(time);
      rows.push(
        `${mark('accent')}${ui.fg('fg0')(fitLine(call.text, room))}${time}`,
      );
    }
    if (info.running.length === 0) {
      rows.push(`${mark('accent')}${ui.fg('fg1')('the model is working')}`);
    }
  } else {
    rows.push(
      info.turn === 'error'
        ? ui.fg('err')('the last turn failed')
        : ui.fg('fg2')('nothing running'),
    );
  }
  const [next, ...more] = info.queued;
  if (next !== undefined) {
    const count = more.length === 0 ? '' : ui.fg('fg2')(` +${more.length}`);
    const line = next.replace(/\s+/gu, ' ').trim();
    rows.push(
      `${fitLine(`${ui.fg('fg2')('then: ')}${ui.fg('fg1')(line)}`, TEXT_CELLS - visibleWidth(count))}${count}`,
    );
  } else if (info.turn === 'working') {
    rows.push(ui.fg('fg2')('then: nothing queued'));
  }
  return rows;
}

// `3s`, then `1:05`: the rail counts, the call's card measures.
function runningTime(ms: number): string {
  return ms < 60_000 ? `${Math.floor(ms / 1000)}s` : formatTurnClock(ms);
}

// The newest files that fit in `room` rows, in the order they were first
// changed; just their number when not even one fits.
function fileRows(
  ui: UiTheme,
  info: RailInfo,
  files: readonly ReceiptFile[],
  room: number,
): string[] {
  if (info.files === undefined) return [];
  const title = `${sectionLabel(ui, 'files')}  ${ui.fg('fg1')('this session')}`;
  if (files.length === 0) return [title, ui.fg('fg2')('none changed yet')];
  // The title and the keys.
  const space = room - 2;
  if (space < 2 && files.length > space) {
    const word = files.length === 1 ? 'file' : 'files';
    return [title, ui.fg('fg1')(`${files.length} ${word} changed`)];
  }
  const shown = files.length <= space ? files : files.slice(1 - space);
  const hidden = files.length - shown.length;
  return [
    title,
    ...(hidden === 0 ? [] : [ui.fg('fg2')(`… ${hidden} earlier`)]),
    ...shown.map((file) => fileRow(ui, file)),
    `${ui.fg('fg1')(info.reviewKey)}${ui.fg('fg2')(' review   ')}${ui.fg('fg1')('/undo')}${ui.fg('fg2')(' last turn')}`,
  ];
}

function fileRow(ui: UiTheme, file: ReceiptFile): string {
  const counts = lineCounts(ui, file);
  const state = file.state === undefined ? '' : ui.fg('fg2')(file.state);
  const right = [state, counts].filter((part) => part !== '').join(' ');
  const room = TEXT_CELLS - (right === '' ? 0 : visibleWidth(right) + 1);
  return leftRight(ui.fg('fg0')(cutPath(file.path, room)), right, TEXT_CELLS);
}

// A path loses its start: the file name says the most.
function cutPath(path: string, room: number): string {
  if (visibleWidth(path) <= room) return path;
  let cut = path;
  while (cut !== '' && visibleWidth(cut) > room - 1) cut = cut.slice(1);
  return `…${cut}`;
}

function contextRows(ui: UiTheme, info: RailInfo): string[] {
  const context = info.context;
  if (context === undefined) return [];
  const fraction = context.used / context.window;
  const percent = `${Math.min(100, Math.max(0, Math.round(fraction * 100)))}%`;
  const warnAt = (context.compactsAt ?? context.window * 0.8) / context.window;
  const near = fraction >= warnAt;
  const bar = gauge(ui, fraction, TEXT_CELLS - 5, { warnAt, failAt: 1 });
  return [
    sectionLabel(ui, 'context'),
    `${bar} ${ui.fg(near ? 'warn' : 'fg0')(percent.padStart(4))}`,
    `${ui.fg('fg1')(`${formatTokens(context.used)} of ${compactCount(context.window)} tokens`)}${near ? ui.fg('warn')(' · compacts next') : ''}`,
  ];
}

function spendRows(ui: UiTheme, info: RailInfo): string[] {
  return [
    sectionLabel(ui, 'spend'),
    `${ui.fg('fg0')(formatCost(info.costUsd))}${ui.fg('fg1')(' this session')}`,
    ...info.limits.map((limit) => {
      const near = limit.spentUsd >= limit.capUsd * NEAR_CAP;
      return `${ui.fg(near ? 'warn' : 'fg0')(formatCost(limit.spentUsd))}${ui.fg('fg1')(` of ${formatCost(limit.capUsd)} ${limit.per === 'day' ? 'today' : 'since the start'}`)}`;
    }),
  ];
}
