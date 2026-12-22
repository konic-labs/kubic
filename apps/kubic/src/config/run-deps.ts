// What the config gives a headless run.
import type { HeadlessRunDeps } from '../run/options.js';
import { type CliConfigResult, projectTrustFor } from './load.js';
import { runtimeModelPin, runtimePolicy } from './model-selection.js';
import {
  runtimeCompactionDeps,
  runtimeLaneDeps,
  runtimeRunDeps,
  runtimeSkillsDeps,
  runtimeSpendDeps,
  runtimeStreamTuning,
  runtimeSystemPromptSection,
} from './projections.js';

// The lane deps every headless run boots with, `kubic run`'s and a
// benchmark's: each config projection the lane consumes, from the ONE config
// load. A caller that hand-spreads these keys misses the next one added.
export function prodRunDeps(cliConfig: CliConfigResult): HeadlessRunDeps {
  const enterprisePolicy = runtimePolicy(cliConfig);
  // The session compaction keys, threaded to the lane boot
  // below.
  const compaction = runtimeCompactionDeps(cliConfig);
  // The system prompt file section, read at load.
  const systemPromptSection = runtimeSystemPromptSection(cliConfig);
  // The `[model]` / `[roles.<name>]` request tuning
  // the headless boot resolves against the run's role. Undefined when
  // nothing is tuned — the lane then omits `settings.stream`.
  const streamTuning = runtimeStreamTuning(cliConfig);
  return {
    model: runtimeModelPin(cliConfig),
    ...(compaction === undefined ? {} : { compaction }),
    ...(systemPromptSection === undefined ? {} : { systemPromptSection }),
    ...(streamTuning === undefined ? {} : { streamTuning }),
    // Enterprise policy: the model gate, the role grant
    // check and the lane tool intersection all read this one resolved
    // object.
    ...(enterprisePolicy === undefined
      ? {}
      : { modelPolicy: enterprisePolicy }),
    ...runtimeRunDeps(cliConfig),
    // One per-path check gates the project models.json
    // and each ancestor skill root on the tree the files live in — never a
    // cwd boolean applied to ancestors.
    trustProject: projectTrustFor(cliConfig),
    // The shared lane projections — the configured agent id
    // (journal attribution) and the config-sourced role layers `--role`
    // merges under the document.
    ...runtimeLaneDeps(cliConfig),
    // The config `skills` projection — resolved at
    // load, loaded with source 'settings'. The lane falls back to the
    // prod home/cwd/trust around it (only this key is set).
    skills: { ...runtimeSkillsDeps(cliConfig) },
    // The `[policy]` spend caps the run is held to.
    ...runtimeSpendDeps(cliConfig),
  };
}
