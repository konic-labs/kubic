// `[ui] theme` unset or `auto`: the palette that suits the background of the
// terminal. The first frame never waits for the answer: it is drawn dark, and
// drawn again when the terminal reports a light background, however late. A
// theme picked in the meantime stays.
import { setTuiTheme } from '@kubic/tui/theme';
import { isAutoTheme, resolveTuiTheme } from './commands/appearance.js';
import type { TuiContext } from './context.js';

// How long Pi waits before it calls the query answered with what it has; a
// later reply still arrives through `onLateReply`.
const REPLY_MS = 1_000;

export function matchTerminalBackground(ctx: TuiContext): void {
  const screen = ctx.screen;
  if (
    screen === undefined ||
    !isAutoTheme(ctx.deps.theme) ||
    ctx.theme.level === 'none' ||
    // The Linux console prints a colour query as text.
    process.env.TERM === 'linux'
  ) {
    return;
  }
  const settle = (colors: { background?: Rgb }): void => {
    if (ctx.stopped || ctx.themePicked) return;
    if (colors.background === undefined || !isLight(colors.background)) return;
    ctx.activeTheme = 'light';
    setTuiTheme(resolveTuiTheme('light', ctx.theme.level, ctx.files));
    ctx.render();
  };
  void screen.tui
    .queryTerminalColors({ timeoutMs: REPLY_MS, onLateReply: settle })
    .then(settle);
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

// The perceived brightness of a colour, past the middle.
function isLight({ r, g, b }: Rgb): boolean {
  return (299 * r + 587 * g + 114 * b) / 1000 > 127;
}
