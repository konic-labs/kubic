// Eval signals.
// Pure derivation of the signal set from a parsed trajectory export
// (read via parseTrajectoryExport — this package never redefines the
// trajectory shape). Counts (tokens/cost/latency/tools/escalations) come
// straight from the trajectory; gate signals (tests/build/lint/typecheck)
// are `unknown` unless the trajectory eval labels carry an explicit
// `signal:<name>` = pass|fail — never guessed. The shipped producer is the
// run verifier: the configured `[verify]` commands run in the
// worktree after settlement and write these labels, plus
// `signal:regression` from a baseline run at the base revision.
import type { TrajectoryExport } from '@kubic/trajectory/schema';

export type GateSignal = 'pass' | 'fail' | 'unknown';

export interface EvalSignals {
  tests: GateSignal;
  build: GateSignal;
  lint: GateSignal;
  typecheck: GateSignal;
  completion: boolean;
  quality: number;
  regressionFree: boolean;
  tokens: number;
  costUsd: number;
  latencyMs: number;
  toolCalls: number;
  toolCounts: Record<string, number>;
  escalations: number;
}

function gateSignal(labels: Record<string, string>, name: string): GateSignal {
  const value = labels[`signal:${name}`];
  if (value === 'pass' || value === 'fail') return value;
  return 'unknown';
}

// Fail-closed gate: any red tests/build/lint/typecheck signal vetoes
// success, even when the run completed. Unknown signals abstain.
export function gatesPass(
  signals: Pick<EvalSignals, 'tests' | 'build' | 'lint' | 'typecheck'>,
): boolean {
  return (
    signals.tests !== 'fail' &&
    signals.build !== 'fail' &&
    signals.lint !== 'fail' &&
    signals.typecheck !== 'fail'
  );
}

// Graded patch quality, in [0, 1]:
//   - 0 when the run did not complete;
//   - otherwise the fraction of KNOWN gates that pass (1 when no gate is
//     known — unknown gates abstain, they neither earn nor cost);
//   - halved when the verifier detected a regression (`signal:regression`
//     = fail: a gate that passed at the base revision fails after the run).
/** @internal */
export function patchQuality(
  completion: boolean,
  gates: readonly GateSignal[],
  regression: GateSignal,
): number {
  if (!completion) return 0;
  const known = gates.filter((gate) => gate !== 'unknown');
  const passed = known.filter((gate) => gate === 'pass').length;
  const graded = known.length === 0 ? 1 : passed / known.length;
  return regression === 'fail' ? graded / 2 : graded;
}

export function computeSignals(exported: TrajectoryExport): EvalSignals {
  const completion = exported.result.status === 'completed';
  const tests = gateSignal(exported.eval.labels, 'tests');
  const build = gateSignal(exported.eval.labels, 'build');
  const lint = gateSignal(exported.eval.labels, 'lint');
  const typecheck = gateSignal(exported.eval.labels, 'typecheck');
  // The verifier's baseline comparison: `pass` means no gate
  // that passed at the base revision fails after the run, `fail` names a
  // regression. Absent (no baseline was run) falls back to the green rule.
  const regression = gateSignal(exported.eval.labels, 'regression');
  // A completed run with a red gate is not a success: quality and
  // regression-freedom are gated on every known signal, not on
  // completion alone.
  const red =
    tests === 'fail' ||
    build === 'fail' ||
    lint === 'fail' ||
    typecheck === 'fail';
  const green = completion && !red;
  const regressionFree =
    regression === 'unknown' ? green : completion && regression === 'pass';
  const toolCounts: Record<string, number> = {};
  for (const action of exported.actions) {
    toolCounts[action.tool] = (toolCounts[action.tool] ?? 0) + 1;
  }
  return {
    tests,
    build,
    lint,
    typecheck,
    completion,
    quality: patchQuality(
      completion,
      [tests, build, lint, typecheck],
      regression,
    ),
    regressionFree,
    tokens: exported.usage.inputTokens + exported.usage.outputTokens,
    costUsd: exported.usage.costUsd,
    latencyMs: exported.timestamps.durationMs,
    toolCalls: exported.actions.length,
    toolCounts,
    escalations: exported.model.escalations.length,
  };
}

const GATES = ['tests', 'build', 'lint', 'typecheck'] as const;
const TRIGGER = 'trigger:';

// How a run ended, when it did not complete.
function ending({ result, approvals }: TrajectoryExport): string | undefined {
  if (result.status === 'completed') return undefined;
  if (result.status === 'timeout') return 'out of time';
  if (result.status === 'turn_limit') return 'out of turns';
  if (result.failureCategory !== 'approval_denied') {
    return result.failureCategory ?? result.status;
  }
  const refused = approvals
    .filter((approval) => approval.verdict !== 'approved')
    .filter((approval) => approval.capability.startsWith(TRIGGER))
    .map((approval) => approval.capability.slice(TRIGGER.length));
  const names = [...new Set(refused)].sort();
  return names.length === 0 ? 'refused' : `refused: ${names.join(', ')}`;
}

/**
 * Why a run did not pass, in a few words; undefined when it did. The gates
 * run after every ending, so a run that was refused a command can still have
 * done the work.
 */
export function whyNotPassed(exported: TrajectoryExport): string | undefined {
  const { labels } = exported.eval;
  const known = GATES.filter((gate) => gateSignal(labels, gate) !== 'unknown');
  const red = known.filter((gate) => gateSignal(labels, gate) === 'fail');
  const failed = red.length === 0 ? undefined : `${red.join(', ')} failed`;
  const ended = ending(exported);
  if (ended === undefined || known.length === 0) return ended ?? failed;
  return `${ended} (${failed ?? 'gates pass'})`;
}
