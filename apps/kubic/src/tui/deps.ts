// The command deps and boot options of `kubic tui`, from the config projections.
import { NodeExecutionEnv } from '@kubic/exec/env';
import type { SpendCaps } from '@kubic/host/config';
import { ProcessTerminal } from '@kubic/tui/tui-boundary';
import type { LiveConfigOptions } from '../config/live-config.js';
import { bootLiveSession } from '../session/live.js';
import type { ApprovalSeat } from '../session/live-types.js';
import { readTuiWorkspace } from '../tui-workspace.js';
import type { TuiBootFlags, TuiRunDeps, TuiRunOptions } from './options.js';

// The channels `tuiDepsWithDefaults` adds to, plus every config projection;
// `tuiBootOptions` projects the pair into the boot options.
export type TuiDepsInput = {
  out: (line: string) => void;
  err?: (line: string) => void;
  // The first screen's version and the project layer's trust
  // state — invocation facts, forwarded by name below.
  version?: string;
  projectTrust?: 'loaded' | 'untrusted';
  // The `[policy]` spend caps, as `kubic run` is held to them.
  spend?: SpendCaps;
} & LiveConfigOptions &
  Pick<TuiRunOptions, 'theme' | 'foldTurns' | 'rail'>;

function definedOnly<T extends object>(
  table: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const out: { [K in keyof T]?: Exclude<T[K], undefined> } = {};
  for (const key of Object.keys(table) as Array<keyof T>) {
    const value = table[key];
    if (value !== undefined) out[key] = value as Exclude<T[keyof T], undefined>;
  }
  return out;
}

// The boot options `tuiDepsWithDefaults` hands `bootLiveSession`: the config
// deps whole, so a projection can never be dropped on the way, plus the parsed
// parity flags. Pure and exported so the prod wiring — including the model pin
// — is testable without opening a terminal.
/** @internal */
export function tuiBootOptions(
  provided: TuiDepsInput,
  flags: TuiBootFlags | undefined,
  answer: ApprovalSeat | undefined,
): TuiRunOptions {
  const { out, err, version, projectTrust, spend, ...config } = provided;
  return {
    ...definedOnly(config),
    ...(answer === undefined ? {} : { answer }),
    ...(flags?.role === undefined ? {} : { role: flags.role }),
    ...(flags?.noSkills === undefined ? {} : { noSkills: flags.noSkills }),
    ...(flags?.skillsList === undefined || flags.skillsList.length === 0
      ? {}
      : { skillsList: flags.skillsList }),
    ...(flags?.dangerouslySkipApprovals === true
      ? { dangerouslySkipApprovals: true }
      : {}),
    ...(flags?.tools === undefined || flags.tools.length === 0
      ? {}
      : { toolSelection: flags.tools }),
    ...(flags?.noTools === true ? { noTools: true } : {}),
    ...(flags?.onSlowStart === undefined
      ? {}
      : { onSlowStart: flags.onSlowStart }),
  };
}

export function tuiDepsWithDefaults(
  provided: TuiDepsInput,
  // The boot the deps drive. Absent means the prod bootLiveSession; tests pass a
  // wrapper to observe (or re-root) exactly what the projection forwards.
  boot: typeof bootLiveSession = bootLiveSession,
): TuiRunDeps {
  return {
    out: provided.out,
    ...(provided.err === undefined ? {} : { err: provided.err }),
    createTerminal: () => new ProcessTerminal(),
    // The `[ui] theme` reference, resolved by
    // runTuiCommand before the alt-screen opens (a named error and exit 2
    // when the file is missing or invalid).
    ...(provided.theme === undefined ? {} : { theme: provided.theme }),
    // The first screen's version and trust row.
    ...(provided.version === undefined ? {} : { version: provided.version }),
    ...(provided.projectTrust === undefined
      ? {}
      : { projectTrust: provided.projectTrust }),
    ...(provided.spend === undefined
      ? {}
      : { spend: { caps: provided.spend } }),
    // The header's workspace facts and clock.
    readWorkspace: () =>
      readTuiWorkspace(
        new NodeExecutionEnv(process.cwd()).shell,
        process.cwd(),
      ),
    clock: () => new Date(),
    // The seat arrives as an argument from runTuiCommand — see TuiRunDeps.
    bootLane: (
      sessionId?: string,
      answer?: ApprovalSeat,
      flags?: TuiBootFlags,
    ) => boot(sessionId, tuiBootOptions(provided, flags, answer)),
  };
}
