// The TUI's side of the prompt turns: the conversation's committed events
// folded into the views as they arrive, and the live model and thinking level
// the status bar and the headers name. The turns themselves (submit, wait,
// cancel, quit drain) are the shared driver in ../session/turns.ts.
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import type { ModelSelection } from '@kubic/agent/model-select';
import type { ModelThinkingLevel } from '@kubic/agent/pi-boundary';
import type { DebugSink, TurnSpansSink } from '@kubic/host/run';
import type { StatusUsageRow } from '@kubic/tui/status-bar';
import type { TuiApp } from '@kubic/tui/tui-app';
import type {
  LiveLane,
  ModelChoice,
  ProviderChoice,
  SettledTurn,
  TurnOptions,
} from '../session/live-types.js';
import { SessionTurns } from '../session/turns.js';
import { TuiTranscriptFeed } from './transcript-feed.js';

export class TuiTurnRunner {
  private readonly app: TuiApp;
  private readonly loop: LiveLane;
  private model: string;
  // The views the lane events feed.
  private readonly feed: TuiTranscriptFeed;
  private readonly turns: SessionTurns;
  // The live thinking level (the `pi.agent` document). Read once
  // from the lane, then kept by every switch — the status bar and the
  // `/thinking` report read the same value.
  private thinking: ModelThinkingLevel | undefined;

  constructor(
    app: TuiApp,
    loop: LiveLane,
    model: string,
    // Called after a mid-turn transcript apply lands (the root repaints).
    onUpdate?: () => void,
    // Every lane event, before the views fold it in (the root
    // requests a journal read on tool-end and owns the queue map).
    onLaneEvent?: (event: KubicLaneEvent) => void,
    // The session's committed spend, so the first live usage
    // event APPENDS to it instead of replacing the bar with the new row
    // alone (a resumed session's earlier turns are not re-emitted).
    usageRows: ReadonlyArray<StatusUsageRow> = [],
    // Per-turn spans; absent means the turn records none.
    spans?: TurnSpansSink,
    // The debug sink; absent drops the lines (the fault
    // notice still renders — it does not need the sink).
    debug?: DebugSink,
  ) {
    this.app = app;
    this.loop = loop;
    this.model = model;
    this.feed = new TuiTranscriptFeed(app, usageRows, onUpdate, debug);
    this.turns = new SessionTurns(
      loop,
      {
        event: (event) => {
          // The loop's own bookkeeping runs FIRST: it owns the queue map the
          // state resolves `lane.queued` from (a `run-start` drops the id the
          // harness just placed), so folding before it would hand the app a row
          // the placement already consumed — and then no further event would
          // clear it.
          onLaneEvent?.(event);
          this.feed.apply(event);
        },
        // One settling read completes the feed (the user entry the submit
        // committed is not carried by any mapped event): events drive the live
        // transcript, this single read is the turn's full one.
        // A turn that ends without a committed assistant entry
        // (an abort mid-stream) leaves no draft behind.
        settled: () => {
          this.feed.clearStream();
          return this.refreshTranscript();
        },
        notice: (line) => this.app.appendNotice([line]),
      },
      spans,
    );
  }

  setQueuedText(text: ReadonlyMap<string, string>): void {
    this.feed.setQueuedText(text);
  }

  refreshPresentation(): void {
    this.feed.refreshPresentation();
  }

  async refreshTranscript(): Promise<void> {
    await this.feed.refresh(() => this.loop.entries(this.loop.context));
  }

  // The live model label (updated by a `/model` switch), so the
  // `/model` report and the headers never read a stale boot snapshot.
  get modelRef(): string {
    return this.model;
  }

  get thinkingRef(): ModelThinkingLevel | undefined {
    return this.thinking;
  }

  // `/model provider/id`. The loop owns the lane-side switch
  // (catalog resolution, conversation.configure, read-back); this runner
  // keeps the model the app's status bar and every later header names.
  // The reason rides to the loop for the escalation event —
  // `/model` passes none, `/escalate` the operator's words.
  async switchModel(
    selection: ModelSelection,
    reason?: string,
  ): Promise<string> {
    const switchModel = this.loop.switchModel;
    if (switchModel === undefined) {
      throw new Error('this session has no live lane to switch');
    }
    const label = await switchModel(
      { provider: selection.provider, modelId: selection.id },
      this.loop.context,
      reason,
    );
    this.model = label;
    // The switch re-clamped the level in the lane, so the
    // cache is dropped and re-read — the status bar and `/thinking` report
    // the effective level, not the one the previous model carried.
    this.thinking = undefined;
    const thinking = await this.liveThinking().catch(() => undefined);
    this.app.setModel(label, thinking);
    // The gauge follows the model. A loop without the lookup
    // (injected viewer shells) leaves the seeded limits alone.
    const limits = this.loop.contextLimits?.(selection.provider, selection.id);
    if (limits !== undefined) this.app.setContextLimits(limits);
    return label;
  }

  /** The live level, read from the lane on first use. */
  async liveThinking(): Promise<ModelThinkingLevel> {
    if (this.thinking !== undefined) return this.thinking;
    const read = this.loop.thinking;
    if (read === undefined) {
      throw new Error('this session has no live lane to switch');
    }
    this.thinking = await read(this.loop.context);
    return this.thinking;
  }

  // `/thinking <level>` and the cycle key. The lane clamps to
  // what the live model supports and returns the EFFECTIVE level; the app's
  // status bar moves to it (the header keeps the model).
  async switchThinking(level: ModelThinkingLevel): Promise<ModelThinkingLevel> {
    const switchThinking = this.loop.switchThinking;
    if (switchThinking === undefined) {
      throw new Error('this session has no live lane to switch');
    }
    const effective = await switchThinking(level, this.loop.context);
    this.thinking = effective;
    this.app.setModel(this.model, effective);
    return effective;
  }

  /** The levels the live model supports, in ladder order. */
  async supportedThinking(): Promise<readonly ModelThinkingLevel[]> {
    const supported = this.loop.supportedThinking;
    if (supported === undefined) {
      throw new Error('this session has no live lane to switch');
    }
    return supported(this.loop.context);
  }

  /** The catalog rows the picker offers, the live model marked. */
  async listModels(): Promise<readonly ModelChoice[]> {
    const list = this.loop.listModels;
    if (list === undefined) {
      throw new Error('this session has no live lane to switch');
    }
    return list(this.loop.context);
  }

  /** Every provider, keyless ones included (none: an empty list). */
  async listProviders(): Promise<readonly ProviderChoice[]> {
    return (await this.loop.listProviders?.(this.loop.context)) ?? [];
  }

  isRunning(): boolean {
    return this.turns.isRunning();
  }

  run(prompt: string, options: TurnOptions = {}): Promise<SettledTurn> {
    return this.turns.run(prompt, options);
  }

  drainForQuit(bound: Promise<void>): Promise<void> {
    return this.turns.drainForQuit(bound);
  }

  // Ctrl-C: the lane can always be cancelled. Part of TuiTurnDriver.
  canCancel(): boolean {
    return true;
  }

  isCancelling(): boolean {
    return this.turns.isCancelling();
  }

  cancel(): Promise<readonly string[] | undefined> {
    return this.turns.cancel();
  }
}
