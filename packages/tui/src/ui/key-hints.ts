// The key-hint row: ` ⏎ send   ⇧⏎
// newline   / commands …        ^C ^C quit`. Keys in fg1, labels in fg2.
// When the row is too narrow, hints are dropped from the end (never split);
// the right-aligned hint is kept as long as it fits at all.

import type { UiTheme } from '@kubic/core/ui/style';
import { visibleWidth } from '../tui-boundary.js';
import { fitLine } from './line.js';

export type KeyHint = readonly [key: string, label: string];

/** The cells between two hints. */
export const KEY_HINT_GAP = '   ';

/** One hint: the key, then what it does. */
export function keyHintText(ui: UiTheme, [key, label]: KeyHint): string {
  return label === ''
    ? ui.fg('fg1')(key)
    : `${ui.fg('fg1')(key)} ${ui.fg('fg2')(label)}`;
}

export function renderKeyHintRow(
  ui: UiTheme,
  hints: readonly KeyHint[],
  width: number,
  right?: KeyHint,
): string {
  if (width <= 0) return '';
  const rightText = right === undefined ? '' : keyHintText(ui, right);
  const rightWidth = visibleWidth(rightText);
  const room = rightText === '' ? width - 1 : width - 1 - rightWidth - 2;
  const parts: string[] = [];
  let used = 0;
  for (const hint of hints) {
    const text = keyHintText(ui, hint);
    const cost =
      (parts.length === 0 ? 0 : KEY_HINT_GAP.length) + visibleWidth(text);
    if (used + cost > room) break;
    parts.push(text);
    used += cost;
  }
  const left = ` ${parts.join(KEY_HINT_GAP)}`;
  if (rightText === '' || room < 0) return fitLine(left, width);
  const spaces = width - visibleWidth(left) - rightWidth - 1;
  return `${left}${' '.repeat(Math.max(1, spaces))}${rightText} `;
}
