// The reconciliation turns of a live session. The sweep journals what changed
// while a turn was running and nothing else: between turns the workspace is the
// operator's, so their own edits are never recorded as Kubic's (and `kubic undo`
// never reverts them).
import type { LiveSession } from './live-types.js';

// The one builtin whose writes bypass the journal's own recording: a turn that
// ran it needs the reconcile sweep at settlement. The sweep walks and hashes the
// whole workspace, so file-tool and read-only turns skip it.
const SHELL_TOOL_NAME = 'bash';

export class TurnJournal {
  private readonly boot: Pick<
    LiveSession,
    'reconcile' | 'rebaseline' | 'setCurrentTurnSupplier'
  >;
  // One per placed run of this boot; tool-journaled entries share the number.
  private turn = 0;
  // Open from a run start until that turn's settlement re-baselines: a quit
  // while a turn is open (even one already drained) leaves the baseline
  // alone so the close's sweep journals that turn's late writes.
  private open = false;
  private shellRan = false;

  constructor(boot: TurnJournal['boot']) {
    this.boot = boot;
    boot.setCurrentTurnSupplier?.(() => this.turn);
  }

  /** A tool call ended. */
  toolEnded(toolName: string): void {
    if (toolName === SHELL_TOOL_NAME) this.shellRan = true;
  }

  /** A run was placed: sweep a shell turn that has not settled, then start. */
  started(): void {
    this.sweep();
    this.turn += 1;
    this.open = true;
    this.rebaseline();
  }

  /**
   * A turn settled. With another run already in flight the turn stays open:
   * the next sweep still owes that run's changes.
   */
  settled(running: boolean): void {
    this.sweep();
    if (running) return;
    this.open = false;
    this.rebaseline();
  }

  /**
   * Before the close, whose own sweep still catches a turn the quit
   * interrupted: an idle quit re-baselines first, so an edit the operator made
   * after the last turn settled is not journaled.
   */
  closing(): void {
    if (!this.open) this.rebaseline();
  }

  private sweep(): void {
    if (!this.shellRan) return;
    this.shellRan = false;
    try {
      this.boot.reconcile?.();
    } catch {
      // Reconciliation observes, it never gates the loop.
    }
  }

  private rebaseline(): void {
    try {
      this.boot.rebaseline?.(this.turn);
    } catch {
      // A failed capture leaves the previous baseline; the loop stands.
    }
  }
}
