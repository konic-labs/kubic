// The palette that suits the background of the terminal. Nothing waits for the
// answer: the caller draws first, and draws again when it comes, however late.
import type { TuiContext } from './context.js';

// How long Pi waits before it calls the query answered with what it has; a
// later reply still arrives through `onLateReply`.
const REPLY_MS = 1_000;

/** Asks the terminal, once. A terminal that does not say never calls back. */
export function askTerminalBackground(
  ctx: TuiContext,
  onAnswer: (theme: 'dark' | 'light') => void,
): void {
  const screen = ctx.screen;
  if (
    screen === undefined ||
    ctx.theme.level === 'none' ||
    // The Linux console prints a colour query as text.
    process.env.TERM === 'linux'
  ) {
    return;
  }
  const settle = (colors: { background?: Rgb }): void => {
    if (colors.background === undefined) return;
    onAnswer(isLight(colors.background) ? 'light' : 'dark');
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
