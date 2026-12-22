// `[verify] repair`: when the model says it is done, the gates run, and a
// failed one goes back to it with its output, at most so many times. The
// rounds are turns of the run like any other: its time, turn and spend limits
// end them.
import { randomUUID } from 'node:crypto';
import type { Lane } from '@kubic/agent/lane/boot';
import { runTurn, type TurnOutcome } from '@kubic/agent/lane/turn';
import {
  type FailedGate,
  hasVerifyCommands,
  repairPrompt,
} from '@kubic/host/run';
import { redactSecretValues } from '@kubic/host/secret-refs';
import { runGates } from './gates.js';
import type { RunGuard } from './guard.js';
import type { RunState } from './state.js';

export async function repairFailedGates(
  state: RunState,
  lane: Lane,
  guard: RunGuard,
  outcome: TurnOutcome,
): Promise<TurnOutcome> {
  const { capture } = state;
  const rounds = state.deps.verify?.repair ?? 0;
  const cwd = capture.cwd ?? state.deps.env?.cwd;
  if (rounds === 0 || cwd === undefined) return outcome;
  let current = outcome;
  while (current.kind === 'completed') {
    const failed = await failedGates(state, guard, cwd);
    if (guard.stop !== undefined) {
      // A limit that ends a repair ends the run; before the first one, the
      // work was done within the limits.
      return capture.repairs === 0
        ? current
        : { kind: 'aborted', reason: 'guard' };
    }
    if (failed.length === 0 || capture.repairs === rounds) break;
    capture.repairs += 1;
    // What the gates said stops being true once the model works again.
    capture.gates = undefined;
    state.sinks.notice(
      `verify: ${failed.map(({ gate }) => gate).join(', ')} failed; giving it back to the model (${capture.repairs} of ${rounds})`,
    );
    current = await runTurn(
      lane,
      redactSecretValues(repairPrompt(failed), capture.liveSecrets()) as string,
      {
        requestId: `kubic-repair:${randomUUID()}`,
        context: guard.context,
        whenBusy: 'reject',
      },
    );
  }
  return current;
}

// The gates that fail on the work as it is, their verdicts kept for the
// trajectory. Gates that cannot run at all are left to the closing check,
// which says so: they never change the run.
async function failedGates(
  state: RunState,
  guard: RunGuard,
  cwd: string,
): Promise<FailedGate[]> {
  const failed: FailedGate[] = [];
  try {
    if (!hasVerifyCommands(state.deps.verify?.commands)) return [];
    const results = await runGates(state, cwd, {
      stopped: () => guard.stop !== undefined,
      failed: (gate) => failed.push(gate),
    });
    if (guard.stop === undefined) state.capture.gates = results;
    return failed;
  } catch {
    return [];
  }
}
