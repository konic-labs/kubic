// A settled turn's receipt. A turn that changed no file ends with one line; a
// turn that did names each file with the size of its change, the checks that
// ran after the last change, and what `/undo` cannot restore.

import { formatCost } from '@kubic/core/cli/kit';
import { COLLAPSED, FAIL, OK, WARN } from '@kubic/core/ui/glyphs';
import type { UiTheme } from '@kubic/core/ui/style';
import { formatToolDuration } from './tool-card.js';
import type {
  ReceiptCheck,
  ReceiptFile,
  TurnReceipt,
} from './transcript-entry.js';
import { visibleWidth } from './tui-boundary.js';
import { exactWidth, fitLine, leftRight } from './ui/line.js';

/** The files a receipt lists by name. */
const FILE_ROWS = 6;
const CHECKS = 3;
const BAR = '█';
const BAR_CELLS = 24;

/** `4.1s`, `1:05`. */
export function formatThinkingTime(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`;
  return formatToolDuration(value);
}

/** `+5 −12`, the zero side left out. */
export function lineCounts(ui: UiTheme, file: ReceiptFile): string {
  const parts: string[] = [];
  if ((file.added ?? 0) > 0) parts.push(ui.fg('add')(`+${file.added}`));
  if ((file.removed ?? 0) > 0) parts.push(ui.fg('del')(`−${file.removed}`));
  return parts.join(' ');
}

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

export function renderReceipt(
  ui: UiTheme,
  receipt: TurnReceipt,
  width: number,
): string[] {
  const time = formatThinkingTime(receipt.elapsedMs);
  if (receipt.outcome !== 'completed') {
    const failed = receipt.outcome === 'failed';
    const head = failed
      ? `${ui.fg('err')(FAIL)} ${ui.fg('fg1')(`turn failed · ${time}`)}`
      : `${ui.fg('fg2')(COLLAPSED)} ${ui.fg('fg1')(`turn cancelled · ${time}`)}`;
    const detail =
      receipt.detail === undefined || receipt.detail === ''
        ? ''
        : ui.fg('fg2')(` · ${receipt.detail}`);
    return [
      fitLine(`  ${head}${detail}`, width),
      ...(receipt.files === 0 ? [] : changeRows(ui, receipt, width)),
    ];
  }
  const facts = [
    ...(receipt.tools > 0 ? [plural(receipt.tools, 'tool')] : []),
    formatCost(receipt.costUsd),
  ];
  if (receipt.files === 0) {
    const text = [`turn ${time}`, ...facts].join(' · ');
    return [fitLine(`  ${ui.fg('ok')(OK)} ${ui.fg('fg1')(text)}`, width)];
  }
  const left = `  ${ui.fg('ok')(OK)} ${ui.style({ fg: 'fg0', bold: true })(`${plural(receipt.files, 'file')} changed`)}${ui.fg('fg1')(`  in ${[time, ...facts].join(' · ')}`)}`;
  const diffKey = receipt.diffKey ?? '';
  const right = `${diffKey === '' ? '' : `${ui.fg('fg1')(diffKey)}${ui.fg('fg2')(' review diff')}   `}${ui.fg('fg1')('/undo')}${ui.fg('fg2')(' revert')} `;
  return [
    visibleWidth(left) + 2 + visibleWidth(right) <= width
      ? leftRight(left, right, width)
      : fitLine(left, width),
    ...changeRows(ui, receipt, width),
  ];
}

// The rows under the first line, behind a gutter whose last row closes it.
function changeRows(
  ui: UiTheme,
  receipt: TurnReceipt,
  width: number,
): string[] {
  const files = receipt.changes ?? [];
  const rows = fileRows(ui, files, width - 4);
  const hidden = files.length - Math.min(files.length, FILE_ROWS);
  if (hidden > 0) rows.push(ui.fg('fg2')(`+${plural(hidden, 'more file')}`));
  const checks = checkRow(ui, receipt);
  if (checks !== '') rows.push(checks);
  return rows.map((row, at) =>
    fitLine(
      `  ${ui.fg('fg3')(at === rows.length - 1 ? '└' : '│')} ${row}`,
      width,
    ),
  );
}

// `src/tags.js   +5 −12   █████████████████`: the bars share one scale, one
// cell per line while the largest change fits.
function fileRows(
  ui: UiTheme,
  files: readonly ReceiptFile[],
  width: number,
): string[] {
  const shown = files.slice(0, FILE_ROWS);
  const names = Math.min(
    Math.max(0, ...shown.map((file) => visibleWidth(file.path))),
    Math.max(12, Math.floor(width * 0.45)),
  );
  const counts = shown.map((file) => lineCounts(ui, file));
  const countWidth = Math.max(0, ...counts.map((text) => visibleWidth(text)));
  const cells = Math.min(BAR_CELLS, width - names - countWidth - 14);
  const largest = Math.max(
    1,
    ...shown.map((file) => (file.added ?? 0) + (file.removed ?? 0)),
  );
  const scale = Math.min(1, cells / largest);
  const bar = (lines: number): string =>
    lines <= 0 || cells < 4
      ? ''
      : BAR.repeat(Math.max(1, Math.floor(lines * scale)));
  return shown.map((file, at) => {
    const drawn = `${ui.fg('add')(bar(file.added ?? 0))}${ui.fg('del')(bar(file.removed ?? 0))}`;
    const state =
      file.state === undefined ? '' : `   ${ui.fg('fg1')(file.state)}`;
    return `${ui.fg('fg0')(exactWidth(tailOf(file.path, names), names))}   ${exactWidth(counts[at] ?? '', countWidth)}   ${drawn}${state}`.trimEnd();
  });
}

// A path too long for its column keeps its end, where the name is.
function tailOf(path: string, width: number): string {
  if (visibleWidth(path) <= width) return path;
  const chars = [...path];
  while (chars.length > 0 && visibleWidth(chars.join('')) > width - 1) {
    chars.shift();
  }
  return `…${chars.join('')}`;
}

function checkRow(ui: UiTheme, receipt: TurnReceipt): string {
  const checks = receipt.checks ?? [];
  const parts = checks.slice(-CHECKS).map((check) => checkText(ui, check));
  const kept = receipt.unrestorable ?? [];
  if (kept.length > 0) {
    const folder = commonFolder(kept);
    parts.push(
      `${ui.fg('warn')(WARN)} ${ui.fg('fg1')(`/undo cannot restore ${plural(kept.length, 'file')}${folder === '' ? '' : ': '}`)}${ui.fg('fg0')(folder)}`,
    );
  }
  return parts.join('     ');
}

function checkText(ui: UiTheme, check: ReceiptCheck): string {
  const time =
    check.durationMs === undefined
      ? ''
      : ` ${check.durationMs < 1000 ? formatToolDuration(check.durationMs) : formatThinkingTime(check.durationMs)}`;
  if (check.stale === true) {
    return `${ui.fg('fg2')(COLLAPSED)} ${ui.fg('fg1')(check.command)}${ui.fg('fg2')(' ran before the last change')}`;
  }
  if (check.result === 'unknown') {
    return `${ui.fg('fg2')(COLLAPSED)} ${ui.fg('fg1')(check.command)}${ui.fg('fg2')(' ran, result unknown')}`;
  }
  const mark = check.result === 'passed' ? ui.fg('ok')(OK) : ui.fg('err')(FAIL);
  return `${mark} ${ui.fg('fg0')(check.command)}${ui.fg('fg1')(time)}`;
}

// `dist/` for files that share it, a lone file's own path, else nothing.
function commonFolder(paths: readonly string[]): string {
  if (paths.length === 1) return paths[0] ?? '';
  const parts = paths.map((path) => path.split('/').slice(0, -1));
  const shared: string[] = [];
  for (const [at, part] of (parts[0] ?? []).entries()) {
    if (parts.some((other) => other[at] !== part)) break;
    shared.push(part);
  }
  return shared.length === 0 ? '' : `${shared.join('/')}/`;
}
