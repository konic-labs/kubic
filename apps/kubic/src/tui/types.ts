// The turn driver shape of `kubic tui`.
import type { SettledTurn, TurnOptions } from '../session/live-types.js';

// One turn's driver (a prompt turn or a compaction): the input loop's busy
// latch, Ctrl-C handling and quit drain stay one contract.
export interface TuiTurnDriver {
  isRunning(): boolean;
  isCancelling(): boolean;
  // False means Ctrl-C cannot cancel this turn: the runner quits instead of
  // showing a "cancelling…" that the lane cannot honour.
  canCancel(): boolean;
  run(prompt: string, options?: TurnOptions): Promise<SettledTurn>;
  // Resolves with the submission ids of the queued prompts the abort withdrew,
  // or undefined when nothing was running.
  cancel(): Promise<readonly string[] | undefined>;
  drainForQuit(bound: Promise<void>): Promise<void>;
  /**
   * The settlement line this driver reports INSTEAD of the generic turn
   * outcome — a compaction is not a turn (`compacted: …`), and its failure
   * text is the harness' own. Absent means the loop's `outcomeLine`.
   */
  settlementFooter?(): string | undefined;
}
