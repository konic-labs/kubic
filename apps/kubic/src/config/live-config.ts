// What the config gives a live session (`kubic tui`, an editor over ACP).
import type { LiveSessionOptions } from '../session/live-options.js';
import { type CliConfigResult, projectTrustFor } from './load.js';
import {
  runtimeModelFrozen,
  runtimeModelPin,
  runtimePolicy,
} from './model-selection.js';
import {
  installedPolicyClasses,
  installedPolicyDeps,
  runtimeApprovalDeps,
  runtimeCompactionDeps,
  runtimeLaneDeps,
  runtimeRunDeps,
  runtimeSkillsDeps,
  runtimeStreamTuning,
  runtimeSystemPromptSection,
} from './projections.js';

// The options the config decides; the rest are the front end's own: where the
// session runs, the parsed flags, the approval seat and the test seams.
export type LiveConfigOptions = Omit<
  LiveSessionOptions,
  | 'command'
  | 'sessionsRoot'
  | 'env'
  | 'modelsCwd'
  | 'models'
  | 'debug'
  | 'answer'
  | 'onSlowStart'
  | 'role'
  | 'skillsList'
  | 'noSkills'
  | 'toolSelection'
  | 'noTools'
  | 'dangerouslySkipApprovals'
>;

/**
 * The SAME projections `prodRunDeps` gives `kubic run`, from the same config
 * load, plus the frozen model pin that also binds `/model`.
 */
export function liveConfigOptions(
  cliConfig: CliConfigResult,
): LiveConfigOptions {
  const run = runtimeRunDeps(cliConfig);
  const options: LiveConfigOptions = {
    ...installedPolicyClasses(cliConfig),
    policySource: installedPolicyDeps(cliConfig).source,
    approvals: runtimeApprovalDeps(cliConfig),
    journalRetention: run.journalRetention,
    reconcileOutOfScope: run.reconcileOutOfScope,
    compaction: runtimeCompactionDeps(cliConfig),
    systemPromptSection: runtimeSystemPromptSection(cliConfig),
    // The cli `--model` (above `KUBIC_MODEL`/`[model]`) included.
    model: runtimeModelPin(cliConfig),
    // The `[model]` / `[roles.<name>]` request settings, resolved against the
    // session's role at boot.
    streamTuning: runtimeStreamTuning(cliConfig),
    // Role grants, model selection and the tool set are gated by this one
    // resolved object.
    modelPolicy: runtimePolicy(cliConfig),
    ...(runtimeModelFrozen(cliConfig) ? { modelPinFrozen: true } : {}),
    // One per-path check gates the project models.json and each ancestor
    // skill root.
    trustProject: projectTrustFor(cliConfig),
    ...runtimeLaneDeps(cliConfig),
    skills: { ...runtimeSkillsDeps(cliConfig) },
  };
  return options;
}
