// The `[verify]` gates of a run: each command runs in the run's worktree, is
// announced on stderr when it starts and lands a `verify:<gate>` row in the
// workspace's audit ledger (it is shell from the config, run outside the
// approval interceptors).
import { NodeExecutionEnv } from '@kubic/exec/env';
import { withDetachedCheckout } from '@kubic/exec/git-clean';
import {
  appendToLedger,
  auditLedgerDirFor,
  verifyCommandAudit,
} from '@kubic/host/audit';
import {
  type FailedGate,
  type GateObserver,
  hasVerifyCommands,
  runVerifier,
  type VerifyResults,
  verifierLabels,
} from '@kubic/host/run';
import type { RunState } from './state.js';

/** Runs the gates on the run's worktree as it is now. */
export function runGates(
  state: RunState,
  cwd: string,
  options: {
    /** Asked while a gate runs: true ends it. */
    readonly stopped?: () => boolean;
    readonly failed?: (gate: FailedGate) => void;
  } = {},
): Promise<VerifyResults> {
  return runVerifier(
    state.deps.env ?? new NodeExecutionEnv(cwd),
    state.deps.verify?.commands ?? {},
    {
      ...gateOptions(state, cwd, false, options.failed),
      ...(options.stopped === undefined ? {} : { stopped: options.stopped }),
    },
  );
}

/**
 * The verdicts as trajectory labels. When the run started from a git
 * revision, the gates also run in a throwaway detached checkout of it, so one
 * that passed before the run and fails after it is recorded as a regression;
 * outside git no regression is claimed. A gate that cannot be recorded is a
 * warning, never a change to the result.
 */
export async function gateLabels(
  state: RunState,
  cwd: string | undefined,
): Promise<Record<string, string>> {
  const { deps, base, capture } = state;
  if (cwd === undefined) return {};
  try {
    if (!hasVerifyCommands(deps.verify?.commands)) return {};
    // The last repair round already ran them on the finished work.
    const current = capture.gates ?? (await runGates(state, cwd));
    const baseline =
      base === null
        ? undefined
        : await withDetachedCheckout(cwd, base.revision, (checkout) =>
            runVerifier(
              new NodeExecutionEnv(checkout),
              deps.verify?.commands ?? {},
              gateOptions(state, cwd, true),
            ),
          );
    return {
      ...verifierLabels(current, baseline ?? undefined),
      ...(capture.repairs === 0
        ? {}
        : { 'verify:repairs': String(capture.repairs) }),
    };
  } catch (error) {
    state.sinks.warn(
      `verify: gates not recorded for session ${capture.sessionId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {};
  }
}

function gateOptions(
  state: RunState,
  cwd: string,
  baseline: boolean,
  failed?: (gate: FailedGate) => void,
): { timeoutMs?: number; observer: GateObserver } {
  const { deps, base, capture } = state;
  return {
    ...(deps.verify?.timeoutMs === undefined
      ? {}
      : { timeoutMs: deps.verify.timeoutMs }),
    observer: {
      started: (gate, command) =>
        state.sinks.notice(
          `verify: running the ${gate} gate${baseline ? ' at the base revision' : ''}: ${command}`,
        ),
      settled: (gate, command, verdict, { end, output }) => {
        if (verdict === 'fail') failed?.({ gate, command, end, output });
        appendToLedger(
          auditLedgerDirFor(cwd),
          verifyCommandAudit({
            sessionId: capture.sessionId ?? '',
            workspace: cwd,
            base: base?.revision ?? 'none',
            gate,
            command,
            verdict,
            baseline,
          }),
          (message) =>
            state.sinks.warn(`audit: verify:${gate} not recorded: ${message}`),
        );
      },
    },
  };
}
