// The turns of the interactive loop: the prompt turn driver over the current
// boot, the busy latch, and one accepted prompt run to its settlement.
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import type { TuiContext, WaitingDraft } from './context.js';
import { footerForOutcome } from './outcome.js';
import { TuiTurnRunner } from './turn-runner.js';
import type { TuiTurnDriver, TuiTurnOptions } from './types.js';

// The one builtin whose writes bypass the journal's own recording: a turn that
// ran it needs the reconcile sweep at settlement.
const SHELL_TOOL_NAME = 'bash';

// The lane events that commit something the next request carries (a
// response, a tool result, a prompt, a compaction summary), so the context
// gauge measures again.
const COMMITS: ReadonlySet<KubicLaneEvent['type']> = new Set([
  'usage',
  'tool-end',
  'entry',
  'snapshot',
  'compaction',
]);

// The prompt turn driver over the current boot's lane (none without one).
// `/new` and `/resume` replace the lane, so the drivers are rebuilt: a
// fresh runner starts with an empty feed and no subscription.
export function buildTurn(ctx: TuiContext): TuiTurnRunner | undefined {
  const { boot } = ctx;
  if (boot.loop === undefined) return undefined;
  const next = new TuiTurnRunner(
    ctx.app,
    boot.loop,
    boot.model,
    () => {
      ctx.syncPosture();
      if (!ctx.stopped) ctx.screen?.update();
    },
    (event) => {
      if (event.type === 'tool-end') {
        if (event.toolName === SHELL_TOOL_NAME) ctx.shellRanThisTurn = true;
        ctx.journalFeed?.request();
      }
      if (COMMITS.has(event.type)) void ctx.contextMeter?.request();
      if (event.type === 'usage') spendOn(ctx, event.row.usage.cost?.total);
      // A fresh inbox list replaces the queued rows (it is
      // a snapshot); a `run-start` names the submission the harness
      // just PLACED, so its row becomes the pending echo instead.
      // The rows are painted by the runner AFTER it writes the state
      // (the sink's own repaint): this fan-out runs first because it
      // owns the map the state resolves against, so a paint here would
      // be the frame BEFORE the write.
      if (event.type === 'inbox') {
        ctx.queuedInbox = event.items;
      }
      if (event.type === 'run-start') {
        ctx.sweepPendingShell();
        ctx.reconcileTurn += 1;
        ctx.reconcileTurnOpen = true;
        ctx.rebaseline();
        const [lead] = event.inputs;
        if (lead !== undefined) ctx.runLeads.add(String(lead));
        for (const input of event.inputs) {
          const id = String(input);
          const text = ctx.queuedText.get(id);
          const images = ctx.waitingDrafts.get(id)?.images ?? [];
          ctx.waitingDrafts.delete(id);
          if (text === undefined) continue;
          ctx.queuedText.delete(id);
          // The queued draft's attachments ride with its echo
          // (`setPendingImages` before `setPendingEcho`, the order the
          // echo's render reads them in).
          ctx.app.setPendingImages(images);
          // Nothing is armed any more: the composer is empty and the echo
          // carries the images, so a blank Enter here is a no-op.
          ctx.app.setPendingAttachments(0);
          ctx.app.setPendingEcho(text);
        }
        // The placed submission is work in flight now: a queued
        // follow-up that waited behind a failed run starts the spinner
        // again.
        if (ctx.wired) syncBusy(ctx);
      }
    },
    boot.usageRows,
    boot.turnSpans,
    boot.debug,
  );
  // EVERY runner gets the loop's in-place queue
  // map, not just the initial one — `/new` and `/resume` rebuild the runner
  // (`rebindSession`), and a rebuilt runner with its own empty map resolves
  // every inbox id to nothing, so the `queued:` row never renders.
  next.setQueuedText(ctx.queuedText);
  return next;
}

// The busy latch follows PLACED work, not
// submitted promises. A follow-up waiting in the inbox — admitted while
// a turn ran, or left behind by a failed run (pi-durable keeps queued
// inputs after a fault) — is not a run: the spinner stops and the
// queued row is what the operator sees. `activeTurn` outlives it, so a
// later submit places the queue and the same driver runs again.
function syncBusy(ctx: TuiContext): void {
  if (ctx.stopped) return;
  const running = ctx.activeTurn?.isRunning() === true;
  if (running && !ctx.app.isBusy()) {
    ctx.app.setBusy(true);
    ctx.chrome.startSpinner();
  } else if (!running && ctx.app.isBusy()) {
    ctx.app.setBusy(false);
    ctx.chrome.stopSpinner();
  }
  ctx.render();
}

export function startTurn(
  ctx: TuiContext,
  driver: TuiTurnDriver,
  prompt: string,
  options?: TuiTurnOptions,
): void {
  if (ctx.inFlightTurns === 0) forgetPlaced(ctx);
  ctx.activeTurn = driver;
  ctx.inFlightTurns += 1;
  // The receipt counts this turn from its submission.
  const startedAt = Date.now();
  ctx.app.setBusy(true);
  ctx.chrome.startSpinner();
  ctx.screen?.render();
  // The settlement footer is applied in `finally`, AFTER the busy
  // reset: `setBusy(false)` clears the footer row, so a footer set in
  // `then` would be wiped when the last turn of the busy period ends.
  let footer: string | undefined;
  let queuedAs: string | undefined;
  void driver
    .run(prompt, {
      ...(options ?? {}),
      // The admission answer decides the latch: placed work keeps the
      // spinner, a queued item releases it.
      onSubmitted: (submissionId, admitted) => {
        options?.onSubmitted?.(submissionId, admitted);
        if (admitted === 'queued') queuedAs = submissionId;
        syncBusy(ctx);
      },
    })
    .then((outcome) => {
      ctx.syncPosture();
      // A bash-made change is journaled only by the sweep;
      // run it BEFORE the panel read so this turn's shell effects are
      // on screen at settlement, not just at quit. A quit in progress
      // owns its own final sweep (close), and a failed sweep leaves
      // the panels on the rows they have.
      if (!ctx.stopped) {
        ctx.sweepPendingShell();
        // Between turns the workspace is the operator's —
        // unless a queued follow-up is already running, whose changes
        // the next sweep still owes.
        if (ctx.turn?.isRunning() !== true) {
          ctx.reconcileTurnOpen = false;
          ctx.rebaseline();
        }
      }
      ctx.journalFeed?.now();
      // The state word follows the outcome; a completed
      // turn clears the notice row (the trust statement lives in the
      // welcome block and behind `/safety`), a cancelled or failed one
      // keeps its own report there. One receipt per run: a steer joined the
      // run of another prompt, and a withdrawn follow-up never had one.
      const ran =
        queuedAs === undefined ||
        ctx.runLeads.has(queuedAs) ||
        (options?.whenBusy !== 'steer' && outcome.status !== 'cancelled');
      if (ran) {
        ctx.app.setTurnOutcome(outcome.status, {
          startedAt,
          ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
        });
      }
      // A driver with its own settlement line (the compaction's
      // `compacted: …`) reports it instead of a turn outcome.
      footer = driver.settlementFooter?.() ?? footerForOutcome(outcome);
      if (outcome.status === 'cancelled') footer += returnedNote(ctx);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      ctx.app.setTurnOutcome('failed', { startedAt, detail: message });
      footer = `error: ${message}`;
    })
    .finally(() => {
      ctx.inFlightTurns -= 1;
      if (ctx.inFlightTurns === 0) {
        if (ctx.activeTurn === driver) ctx.activeTurn = undefined;
        // The turn is over — so is its edit batch.
        ctx.boot.endApprovalTurn?.();
      }
      // Sync BEFORE the footer: `setBusy(false)` clears the footer row.
      syncBusy(ctx);
      if (footer !== undefined && !ctx.stopped) ctx.app.setEditorFooter(footer);
      // The turn may have changed files or the branch.
      if (ctx.inFlightTurns === 0) ctx.chrome.refreshWorkspace();
      ctx.render();
    });
}

// One response's cost against the `[policy]` caps: the first cap it reaches
// cancels the turn in flight and refuses every later prompt.
function spendOn(ctx: TuiContext, costUsd: number | undefined): void {
  const stop = ctx.spend?.add(costUsd ?? 0);
  if (stop === undefined || ctx.spendStop !== undefined) return;
  ctx.spendStop = stop;
  ctx.say(`error: ${stop}`);
  // A refused abort leaves the turn running; the stop above is on the footer.
  if (ctx.activeTurn !== undefined)
    void cancelTurn(ctx, ctx.activeTurn).catch(() => undefined);
}

// A new busy period: the last cancel's count is over, and so is every waiting
// draft the harness no longer holds (a steer joins the running work without a
// run of its own).
function forgetPlaced(ctx: TuiContext): void {
  ctx.returnedOnCancel = 0;
  ctx.runLeads.clear();
  const held = new Set(ctx.queuedInbox.map((item) => item.id));
  for (const id of ctx.waitingDrafts.keys())
    if (!held.has(id)) ctx.waitingDrafts.delete(id);
}

function returnedNote(ctx: TuiContext): string {
  const count = ctx.returnedOnCancel;
  if (count === 0) return '';
  return count === 1
    ? ' · the queued prompt is back in the editor'
    : ` · ${count} queued prompts are back in the editor`;
}

// The one stop of a running turn. The abort withdraws every prompt that was
// still waiting; none of them reached the model, so their text and images go
// back to the editor, in the order they were sent and before the draft that
// is there now. False when nothing was running.
export async function cancelTurn(
  ctx: TuiContext,
  running: TuiTurnDriver,
): Promise<boolean> {
  const withdrawn = await running.cancel();
  if (withdrawn === undefined) return false;
  const back: WaitingDraft[] = [];
  for (const id of withdrawn) {
    const waiting = ctx.waitingDrafts.get(id);
    if (waiting !== undefined) back.push(waiting);
    ctx.waitingDrafts.delete(id);
    ctx.queuedText.delete(id);
  }
  if (ctx.stopped || back.length === 0) return true;
  const typed = ctx.app.editor.getExpandedText();
  ctx.app.restoreDraft(
    [...back.map(({ draft }) => draft), typed]
      .filter((text) => text.trim() !== '')
      .join('\n\n'),
  );
  ctx.pendingImages = [
    ...back.flatMap(({ images }) => images),
    ...ctx.pendingImages,
  ];
  ctx.app.setPendingAttachments(ctx.pendingImages.length);
  ctx.returnedOnCancel = back.length;
  // The turns may have settled before the abort resolved: name the count now.
  if (ctx.inFlightTurns === 0)
    ctx.say(
      `${running.settlementFooter?.() ?? 'cancelled'}${returnedNote(ctx)}`,
    );
  return true;
}
