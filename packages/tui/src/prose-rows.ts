// How an answer is drawn, finished or still streaming.

import { PROSE } from '@kubic/core/ui/glyphs';
import type { TuiTheme } from './theme.js';
import { fit } from './transcript-text.js';
import type { Markdown } from './tui-boundary.js';
import { closeOpenStyles } from './ui/line.js';

// A last line that is only a mark. It can still become anything: `Things:`
// with a lone `-` below it reads as a heading.
export const LONE_MARK = /(?:^|\n)[ \t]*(?:[-=*_#>`~|+]+|\d+[.)])[ \t]*$/;

// An answer's rows: the mark, the indent and the width clamp.
export function proseRows(
  md: Markdown,
  width: number,
  theme: TuiTheme,
): string[] {
  const rows: string[] = [];
  let first = true;
  for (const raw of md.render(Math.max(1, width - 4))) {
    // Markdown pads rows to the width; the padding is dropped so a
    // row's length is its text (the alt-screen clears the rest).
    const line = raw.replace(/ +$/, '');
    const mark = first && line.trim() !== '';
    if (mark) first = false;
    const lead = mark ? `  ${theme.ui.fg('fg1')(PROSE)} ` : '    ';
    rows.push(closeOpenStyles(fit(line === '' ? '' : `${lead}${line}`, width)));
  }
  return rows;
}
