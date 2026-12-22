// The rail beside the transcript on a wide terminal (rail.ts draws it): when it
// shows, and the live facts it reads per frame.

import { keyCap } from '../chrome.js';
import type { Viewport } from '../layout.js';
import { RAIL_COLUMNS, type RailInfo, renderRail } from '../rail.js';
import { tuiTheme } from '../theme.js';
import { ScrollView } from '../tui-boundary.js';
import type { AppCore } from './core.js';

// Below this many rows the transcript needs them all.
const RAIL_MIN_ROWS = 24;
// What the context, the cost and two caps take: a tall card can leave less.
const SPOKEN_ROWS = 7;

export class RailController {
  private readonly core: AppCore;
  // A scroll view, so that the layout draws it after the transcript beside it,
  // when their height is known. A wheel over it moves the transcript.
  readonly component: ScrollView;
  // Whether the frame being drawn has it.
  private shown = false;

  constructor(core: AppCore) {
    this.core = core;
    this.component = new ScrollView(
      {
        render: (): string[] =>
          renderRail(
            tuiTheme().ui,
            this.info(),
            core.transcript.scroll.viewportHeight || undefined,
          ),
        invalidate: (): void => {},
      },
      { follow: 'none', scrollbar: 'hidden' },
    );
  }

  // The layout asks this before it draws a frame. Never on the first screen,
  // where there is nothing to say yet, nor in the document printed on quit,
  // which has no end to its height.
  visible(viewport: Viewport): boolean {
    const { core } = this;
    this.shown =
      viewport.width >= RAIL_COLUMNS &&
      viewport.height >= RAIL_MIN_ROWS &&
      viewport.height < Number.MAX_SAFE_INTEGER &&
      core.seed.rail !== false &&
      !core.session.onFirstScreen;
    return this.shown;
  }

  // Whether it says what the status line can then leave out.
  get speaks(): boolean {
    const height = this.core.transcript.scroll.viewportHeight;
    return this.shown && (height === 0 || height >= SPOKEN_ROWS);
  }

  private info(): RailInfo {
    const { core } = this;
    const bar = core.status.getState();
    const { contextTokens, contextWindow, compactionThreshold } = bar;
    return {
      turn: core.turn.turnState(),
      running: core.turn.runningCalls(),
      queued: core.turn.queued,
      ...(core.panel.isOpen() ? {} : { files: core.turn.sessionFiles() }),
      reviewKey: keyCap(core.keys.label('panel.diff')),
      ...(contextTokens === undefined ||
      contextWindow === undefined ||
      contextWindow <= 0
        ? {}
        : {
            context: {
              used: contextTokens,
              window: contextWindow,
              ...(compactionThreshold === undefined
                ? {}
                : { compactsAt: compactionThreshold }),
            },
          }),
      costUsd: bar.rows.reduce((sum, row) => sum + row.usage.cost.total, 0),
      limits: core.seed.spendLimits?.() ?? [],
    };
  }
}
