// The inputs of `kubic tui`: the parsed command options, the parity flags
// every boot gets, the boot options the config load projects, and the
// command's deps.

import type { ModelSelection } from '@kubic/agent/model-select';
import type { ApprovalRequest, ApprovalVerdict } from '@kubic/host/approvals';
import type { SpendCaps } from '@kubic/host/config';
import type { ColorLevel } from '@kubic/tui/theme';
import type { TuiWorkspace } from '@kubic/tui/tui-app';
import type { Terminal } from '@kubic/tui/tui-boundary';
import type { LiveSessionOptions } from '../session/live-options.js';
import type { LiveSession } from '../session/live-types.js';

export interface TuiRunDeps {
  out: (line: string) => void;
  // stderr: the `error: …` lines of a refused id or a failed lane boot.
  // Absent means stdout (library callers with one channel).
  err?: (line: string) => void;
  createTerminal: () => Terminal;
  // `answer` is the seat the boot's installed policy must consult. It is an
  // ARGUMENT rather than a deps field because the seat and the rendered surface
  // are one object created by runTuiCommand: a boot that closed over the deps
  // would never see it, which is exactly the bug the end-to-end test caught
  // (the overlay never appeared, the call was refused with
  // `noAnswerReason`). The prod boot forwards it to installPolicy;
  // a boot may ignore it (the viewer shell does).
  bootLane: (
    sessionId?: string,
    answer?: (
      request: ApprovalRequest,
      // The installed service's bound reaches the seat as an
      // AbortSignal, so the seat can withdraw the ask it is showing.
      signal?: AbortSignal,
    ) => Promise<ApprovalVerdict | undefined>,
    // The parsed parity flags travel with the boot call —
    // the command shell owns parsing, the boot owner owns the defaults.
    options?: TuiBootFlags,
  ) => Promise<LiveSession>;
  // Observes a failed journal-panel read or apply (tests; the
  // loop itself swallows it — the journal is observed, never a gate).
  journalFeedError?: (error: unknown) => void;
  // The `[policy]` spend caps the process is held to, and the sessions root
  // the day's spend is read from. Absent: no caps.
  spend?: { caps: SpendCaps; sessionsRoot?: string };
  // The bound on the quit-time drain (a turn still running when
  // the operator quits is aborted, its kills run, and the loop waits at most
  // this long for it to settle before the sweep and session close). Absent
  // means TUI_DRAIN_TIMEOUT_MS; the timer is injectable so tests are
  // deterministic. It returns a canceller.
  drainTimeoutMs?: number;
  setDrainTimer?: (ms: number, fire: () => void) => () => void;
  // The process-level event source — SIGINT/SIGTERM/SIGHUP and
  // uncaughtException/unhandledRejection. Absent means the real process;
  // tests inject an emitter so the runner itself is never signalled.
  signals?: TuiProcessEvents;
  // How a fatal error (an exception in input or render, an
  // unhandled rejection) ends the process once the terminal is restored.
  // Absent means process.exit; tests inject a recorder.
  exit?: (code: number) => void;
  // The approval overlay's arming delay and the clock it runs
  // on. Absent means APPROVAL_ARMING_MS on the real clock; tests inject 0
  // (or a manual clock) instead of sleeping.
  approvalArmingMs?: number;
  approvalClock?: () => number;
  // The colour depth. Absent means detectColorLevel over
  // process.env and stdout's TTY flag (the shipped behaviour); tests pass
  // 'none' so the shell's NO_COLOR / FORCE_COLOR never reach them.
  colorLevel?: ColorLevel;
  // The config `[ui] theme` reference — a built-in name
  // (`default`, `dark`, `light`, `terminal`) or a path to a JSON theme file, resolved
  // and validated before the alt-screen opens.
  theme?: string;
  // The config `[ui] foldTurns`: false keeps finished turns open.
  foldTurns?: boolean;
  // The config `[ui] rail`: false hides the column a wide terminal gets.
  rail?: boolean;
  // The keybindings file; default
  // `~/.kubic/keybindings.json`. Absent means the shipped bindings.
  keybindingsFile?: string;
  // The header's project / branch / dirty count, read after the
  // screen opens and again after every settled turn. Absent leaves the
  // header without them (injected fakes).
  readWorkspace?: () => Promise<TuiWorkspace>;
  // The header clock's time source; absent hides the clock.
  clock?: () => Date;
  // The version the first screen names, and the project
  // layer's trust state (absent: the project has no layer).
  version?: string;
  projectTrust?: 'loaded' | 'untrusted';
}

export type TuiSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
type TuiProcessEvent = TuiSignal | 'uncaughtException' | 'unhandledRejection';

export interface TuiProcessEvents {
  on(event: TuiProcessEvent, listener: (value: unknown) => void): unknown;
  off(event: TuiProcessEvent, listener: (value: unknown) => void): unknown;
}

// The `kubic tui` parity flags: same names and semantics as
// the `kubic run` counterparts.
export interface TuiBootFlags {
  role?: string;
  noSkills?: boolean;
  skillsList?: string[];
  // `--dangerously-skip-approvals` for the booted session.
  dangerouslySkipApprovals?: boolean;
  // `--tools <a,b>` / `--no-tools`.
  tools?: string[];
  noTools?: boolean;
  // Where a slow first walk of the workspace is reported: the main screen, so
  // only the boot before the TUI's own screen opens has it.
  onSlowStart?: (line: string) => void;
  // `--model` is deliberately NOT a boot flag: dispatch
  // pre-scans it from the raw argv into the ONE config load as the `cli`
  // layer, so `TuiConfigProjection.model` already carries cli > env > file
  // precedence and the enterprise freeze. A flag patched over that
  // projection afterwards would bypass the freeze `kubic run` honours.
}

// The boot options plus what the screen reads of `[ui]`. They travel on the boot
// options object because that is the one projection `tuiBootOptions` builds, and
// `runTuiCommand` reads them from the deps before the alt-screen opens.
export interface TuiRunOptions extends LiveSessionOptions {
  theme?: string;
  // `[ui] foldTurns` and `rail`, on the same way as the theme.
  foldTurns?: boolean;
  rail?: boolean;
}

// The parsed `kubic tui` invocation (commander owns the argv:
// ./commands/session.ts). The parity flags carry the same names
// and value rules as their `kubic run` counterparts.
export interface TuiCommandOptions {
  readonly session?: string;
  readonly role?: string;
  readonly skills?: readonly string[];
  readonly noSkills?: boolean;
  // Session-scoped full access (bare `kubic` and `tui`).
  readonly dangerouslySkipApprovals?: boolean;
  // `--model <provider/id>`, parsed by the registrar for help and
  // validation only — dispatch already fed it to the config load as the `cli`
  // layer, so the boot reads it from the projected pin, never from here.
  readonly model?: ModelSelection;
  // `--tools <a,b>` narrows the booted
  // lane's tool set; `--no-tools` is the empty set. Mutually exclusive.
  readonly tools?: readonly string[];
  readonly noTools?: boolean;
}
