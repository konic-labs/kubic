// The production runners of the session commands (run, tui, sessions), and
// the lane deps `kubic run` and `kubic tui` boot with. Both builders are the
// real wiring tests go through, so a dropped projection fails a test.

import { homedir } from 'node:os';
import { EXIT_USAGE } from '@kubic/core/cli/exit-codes';
import { isFancy } from '@kubic/core/cli/kit';
import { promptConfirm } from '@kubic/core/cli/prompt';
import { themeFor } from '@kubic/core/cli/theme';
import { dataProtectionOf } from '@kubic/host/policy';
import { runRunCommand } from '@kubic/host/run';
import { runSessionsCommand } from '@kubic/host/sessions';
import type { TelemetryTarget } from '@kubic/host/telemetry';
import { liveConfigOptions } from '../config/live-config.js';
import type { CliConfigResult } from '../config/load.js';
import { runtimePolicy } from '../config/model-selection.js';
import {
  runtimeSpendDeps,
  runtimeTelemetryDeps,
  sessionRetentionDays,
  withRunBounds,
} from '../config/projections.js';
import { prodRunDeps } from '../config/run-deps.js';
import { runHeadlessPrompt } from '../run/command.js';
import { headlessApprovalDeps } from '../run/headless-approvals.js';
import { createRunProgress } from '../run/progress.js';
import type { TuiDepsInput } from '../tui/deps.js';
import { tuiDepsWithDefaults } from '../tui/deps.js';
import { runTuiCommand } from '../tui/run.js';
import type { ProdRunnerIo, ProdRunners } from './shared.js';
import { noteOverriddenModelPins, presentation } from './shared.js';

// The deps `kubic tui` (and the bare interactive `kubic`) hands
// `tuiDepsWithDefaults`: what the config gives any live session, plus the
// screen's own keys. Exported for the same reason as `prodRunDeps`.
/** @internal */
export function prodTuiDeps(
  io: ProdRunnerIo,
  cliConfig: CliConfigResult,
): TuiDepsInput {
  const ui = cliConfig.runtime?.config.ui;
  return {
    out: io.out,
    // `error:` lines (unknown session, no models) are diagnostics.
    err: io.debug,
    ...liveConfigOptions(cliConfig),
    // The `[ui] theme` reference — a built-in name or a
    // JSON theme path, resolved and validated before the alt-screen opens.
    theme: ui?.theme,
    foldTurns: ui?.foldTurns,
    rail: ui?.rail,
    // The first screen's version and trust row (the trust row
    // is omitted when the project has no layer).
    ...(io.version === undefined ? {} : { version: io.version() }),
    ...(cliConfig.trust?.present === true
      ? { projectTrust: cliConfig.trust.trusted ? 'loaded' : 'untrusted' }
      : {}),
    ...runtimeSpendDeps(cliConfig),
  };
}

export function sessionsRunner(io: ProdRunnerIo): ProdRunners['sessions'] {
  const { out, debug } = io;
  return (invocation, cliConfig) => {
    // `sessions prune`'s default keep-window comes from config
    // when it sets one; with none, prune demands an explicit --keep-days
    // rather than inventing a window.
    const retentionDays = sessionRetentionDays(cliConfig);
    const view = presentation(
      out,
      debug,
      invocation.command === 'list' && invocation.json === true,
    );
    return runSessionsCommand(invocation, {
      ...view,
      ...(retentionDays === undefined ? {} : { retentionDays }),
      // `data_policy` redaction reaches the raw transcript attach prints.
      ...(dataProtectionOf(runtimePolicy(cliConfig)) === undefined
        ? {}
        : { scanTranscript: true }),
      // A prune with neither --yes nor --dry-run asks on a TTY; off a
      // TTY it stays the documented dry run.
      ...(view.interactive
        ? {
            confirm: (message: string) =>
              promptConfirm({
                message,
                interactive: true,
                nonInteractive: false,
              }),
          }
        : {}),
    });
  };
}

export function runRunner(io: ProdRunnerIo): ProdRunners['run'] {
  const { out, debug } = io;
  return (options, cliConfig) => {
    noteOverriddenModelPins(io, cliConfig);
    const telemetry = telemetryFor(io, cliConfig);
    const view = presentation(
      out,
      debug,
      options.json === true || options.stream === true,
    );
    // A pre-approval file that does not verify refuses the run before a
    // session exists.
    const approvals = headlessApprovalDeps(
      options.preApprovals,
      cliConfig,
      process.env,
      process.cwd(),
    );
    if ('refused' in approvals) {
      view.logger.error(approvals.refused);
      return Promise.resolve({ exitCode: EXIT_USAGE });
    }
    return runRunCommand(withRunBounds(options, cliConfig), {
      ...view,
      run: (prompt, options) =>
        runHeadlessPrompt(prompt, options, {
          ...prodRunDeps(cliConfig),
          ...telemetry,
          ...approvals,
        }),
      // Live progress only when the whole run is on an
      // interactive colour terminal (stdout AND stderr) and not --json;
      // a redirected stdout keeps the plain lines scripts read.
      ...(options.json !== true &&
      options.stream !== true &&
      isFancy(process.stdout) &&
      isFancy(process.stderr)
        ? {
            progress: () =>
              createRunProgress(process.stderr, themeFor(process.stderr), {
                cwd: process.cwd(),
                home: homedir(),
              }),
          }
        : {}),
    });
  };
}

export function tuiRunner(io: ProdRunnerIo): ProdRunners['tui'] {
  return async (options, cliConfig) => {
    noteOverriddenModelPins(io, cliConfig);
    return runTuiCommand(
      options,
      tuiDepsWithDefaults({
        ...prodTuiDeps(io, cliConfig),
        ...telemetryFor(io, cliConfig),
      }),
    );
  };
}

// The OpenTelemetry target a run or a tui session exports to; a target that
// cannot be used is named once on stderr and the command runs without it.
function telemetryFor(
  io: ProdRunnerIo,
  cliConfig: CliConfigResult,
): { telemetry?: TelemetryTarget } {
  const resolved = runtimeTelemetryDeps(cliConfig, process.env, io.version?.());
  if (resolved.problem !== undefined) {
    io.debug(`warning: telemetry is off: ${resolved.problem}`);
  }
  return resolved.telemetry === undefined
    ? {}
    : { telemetry: resolved.telemetry };
}
