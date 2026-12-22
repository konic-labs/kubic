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
import type { CliConfigResult } from '../config/load.js';
import { projectTrustFor } from '../config/load.js';
import {
  runtimeModelFrozen,
  runtimeModelPin,
  runtimePolicy,
} from '../config/model-selection.js';
import {
  installedPolicyClasses,
  installedPolicyDeps,
  runtimeApprovalDeps,
  runtimeCompactionDeps,
  runtimeLaneDeps,
  runtimeRunDeps,
  runtimeSkillsDeps,
  runtimeSpendDeps,
  runtimeStreamTuning,
  runtimeSystemPromptSection,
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
// `tuiDepsWithDefaults`: the SAME projections `prodRunDeps` threads, from the
// same config load, plus the interactive-only ones. Exported for the same
// reason as `prodRunDeps`.
/** @internal */
export function prodTuiDeps(
  io: ProdRunnerIo,
  cliConfig: CliConfigResult,
): TuiDepsInput {
  const enterprisePolicy = runtimePolicy(cliConfig);
  // The session compaction projection, like `kubic run`.
  const compaction = runtimeCompactionDeps(cliConfig);
  // The system prompt file section, like `kubic run`.
  const systemPromptSection = runtimeSystemPromptSection(cliConfig);
  // The same request tuning `kubic run` threads — the
  // interactive boot resolves it against `--role` identically.
  const streamTuning = runtimeStreamTuning(cliConfig);
  return {
    out: io.out,
    // `error:` lines (unknown session, no models) are diagnostics.
    err: io.debug,
    // Same policy install as `kubic run`: the TUI
    // drives the same lane, so a config that names classes must reach
    // it here too.
    ...installedPolicyClasses(cliConfig),
    policySource: installedPolicyDeps(cliConfig).source,
    // The config `[approvals]` policy, same as `kubic run`.
    approvals: runtimeApprovalDeps(cliConfig),
    // The same journal retention projection `kubic run`
    // threads — a TUI session's journal age-prunes under config.
    journalRetention: runtimeRunDeps(cliConfig).journalRetention,
    // The same out-of-scope projection — the
    // interactive lane's baseline and sweep exclude what `kubic run`
    // excludes.
    reconcileOutOfScope: runtimeRunDeps(cliConfig).reconcileOutOfScope,
    // The same session compaction projection `kubic run`
    // threads — the interactive lane compacts under the configured
    // policy, not the lane defaults.
    ...(compaction === undefined ? {} : { compaction }),
    // The same system prompt file section — the interactive
    // lane assembles the same prompt.
    ...(systemPromptSection === undefined ? {} : { systemPromptSection }),
    // With: the SAME model projection `kubic run`
    // consumes — the cli `--model` (above `KUBIC_MODEL`/`[model]`) included.
    // Without it the TUI ignored those pins and ran the first registered
    // provider.
    model: runtimeModelPin(cliConfig),
    // Spread beside the model pin so the tuning can
    // never drift from the projection `kubic run` boots with.
    ...(streamTuning === undefined ? {} : { streamTuning }),
    // Enterprise policy: the interactive lane gates role
    // grants, model selection and its tool set identically.
    ...(enterprisePolicy === undefined
      ? {}
      : { modelPolicy: enterprisePolicy }),
    // A frozen enterprise `[model]` also binds `/model`.
    ...(runtimeModelFrozen(cliConfig) ? { modelPinFrozen: true } : {}),
    // The `[ui] theme` reference — a built-in name or a
    // JSON theme path, resolved and validated before the alt-screen opens.
    ...(cliConfig.runtime?.config.ui?.theme === undefined
      ? {}
      : { theme: cliConfig.runtime.config.ui.theme }),
    ...(cliConfig.runtime?.config.ui?.foldTurns === undefined
      ? {}
      : { foldTurns: cliConfig.runtime.config.ui.foldTurns }),
    ...(cliConfig.runtime?.config.ui?.rail === undefined
      ? {}
      : { rail: cliConfig.runtime.config.ui.rail }),
    // The same per-path check gates the project models.json
    // and each ancestor skill root on the interactive lane.
    trustProject: projectTrustFor(cliConfig),
    // The first screen's version and trust row (the trust row
    // is omitted when the project has no layer).
    ...(io.version === undefined ? {} : { version: io.version() }),
    ...(cliConfig.trust?.present === true
      ? { projectTrust: cliConfig.trust.trusted ? 'loaded' : 'untrusted' }
      : {}),
    // The SAME lane projections `kubic run` consumes — the
    // interactive lane names itself and layers `--role` identically.
    ...runtimeLaneDeps(cliConfig),
    // The same settings-skills projection `kubic run`
    // threads — the interactive lane loads the config skills too.
    skills: { ...runtimeSkillsDeps(cliConfig) },
    // The same `[policy]` spend caps.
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
