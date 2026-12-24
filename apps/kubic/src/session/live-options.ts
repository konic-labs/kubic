// What a live session boots with: the config projections, the parsed flags and
// the approval seat of the front end that opens it.
import type { LaneCompactionOptions } from '@kubic/agent/lane/boot';
import type { ModelSelection } from '@kubic/agent/model-select';
import type { PermissionClasses } from '@kubic/agent/permissions';
import type { MutableModels } from '@kubic/agent/pi-boundary';
import type { StreamTuningTables } from '@kubic/agent/stream-options';
import type { NodeExecutionEnv } from '@kubic/exec/env';
import type { JournalRetention } from '@kubic/exec/journal';
import type {
  ApprovalConfig,
  ApprovalRequest,
  ApprovalVerdict,
  InstalledPolicy,
} from '@kubic/host/approvals';
import type {
  AdminHook,
  RuntimeEscalation,
  RuntimeSandbox,
  RuntimeThinking,
} from '@kubic/host/config';
import type { RuntimeOidc } from '@kubic/host/credentials';
import type { McpServerSpec } from '@kubic/host/mcp';
import type { EffectivePolicy } from '@kubic/host/policy';
import type { RoleLayerInput } from '@kubic/host/roles';
import type { DebugSink } from '@kubic/host/run';
import type { TelemetryTarget } from '@kubic/host/telemetry';

export interface LiveSessionOptions {
  // The front end, as the session's audit rows name it. Absent means `tui`.
  command?: 'tui' | 'acp';
  sessionsRoot?: string;
  env?: NodeExecutionEnv;
  // Where the project's models.json is looked for. Absent means the process's
  // own folder.
  modelsCwd?: string;
  // Config-sourced permission classes: the TUI is a
  // config-consuming command, so it takes the same projection `kubic run`
  // does. Absent means the documented DEFAULT_PERMISSIONS.
  classes?: PermissionClasses;
  // `--tools <a,b>` / `--no-tools` —
  // intersected with the classes/role/enterprise sets, never widening.
  toolSelection?: string[];
  noTools?: boolean;
  // Where a slow first walk of the workspace is reported (LiveBootFlags).
  onSlowStart?: (line: string) => void;
  // The config layer's own record of where the classes came from
  // ('default' when nothing configured them). Absent means 'default'.
  policySource?: 'config' | 'default';
  // The debug sink for the boot's session/role lines
  // (threaded to the runner for its fault and token lines). A test seam:
  // prod `kubic tui` passes none (`tui` has no --debug flag yet), so the
  // lines are dropped there — the fault notice still renders (it does not
  // need the sink).
  debug?: DebugSink;
  // The config `[approvals]` policy — the same projection
  // `kubic run` installs. Absent means the documented defaults.
  approvals?: ApprovalConfig;
  // The installed-policy seat: the same derivation the headless
  // runner installs. Absent means the shipped default (classes above +
  // destructive/network/confine guards + the approval ask); tests inject a
  // variant. `kubic tui` drives the same lane, so it takes the same policy.
  policy?: InstalledPolicy;
  // A reopened session goes on with its own model, whatever `model` names.
  keepsModel?: boolean;
  // Model registry injection: the same seam `runHeadlessPrompt`
  // takes as `models`, so the reconciliation tests can boot the REAL path
  // hermetically with faux models. Absent means the assembled prod catalog.
  models?: MutableModels;
  // The answer seat: the interactive path's approval surface.
  // Attached by runTuiCommand; absent means the no-surface refusal.
  answer?: (
    request: ApprovalRequest,
    signal?: AbortSignal,
  ) => Promise<ApprovalVerdict | undefined>;
  // Skills discovery, `--role`
  // documents, and journal retention reach the interactive lane exactly
  // as they reach the headless one — same options, same semantics.
  skills?: {
    homeDir?: string;
    cwd?: string;
    trusted?: boolean;
    trustProject?: (dir: string) => boolean;
    // The config `skills` projection — resolved at
    // load, loaded with source 'settings'. Absent means none configured.
    settingsSkills?: string[];
  };
  noSkills?: boolean;
  skillsList?: string[];
  role?: string;
  roles?: {
    cwd?: string;
    layers?: RoleLayerInput[];
    // Project trust for the repo documents —
    // same projection as `kubic run`. Absent both means untrusted.
    trusted?: boolean;
    trustProject?: (dir: string) => boolean;
    // The home directory whose `.kubic/roles` layer
    // under the project documents — same projection as `kubic run`.
    // Absent means no global source.
    homeDir?: string;
  };
  journalRetention?: JournalRetention;
  // [agent] systemPromptFile contents: the same projection
  // `kubic run` threads, so the interactive lane assembles the same
  // prompt. Absent means the lane assembles its prompt unchanged.
  systemPromptSection?: string;
  // `[agent] projectInstructions = false`, as `kubic run` reads it.
  projectInstructions?: boolean;
  // The project models.json refusal, as `kubic run` reads it.
  projectProvidersRefusal?: string;
  // `[cost] team`, as `kubic run` records it.
  sessionTeam?: string;
  // The `[[hooks]]`, as `kubic run` runs them; a settled turn is a run end.
  hooks?: readonly AdminHook[];
  // `[providers.<id>] region` and `[model] fallback`, as `kubic run` reads
  // them (the fallback applies when the boot's model is unavailable).
  providerRegions?: Readonly<Record<string, string>>;
  modelFallback?: readonly string[];
  // `[oidc]`, as `kubic run` reads it.
  oidc?: RuntimeOidc;
  // `[mcp.<name>]`, as `kubic run` reads it.
  mcp?: readonly McpServerSpec[];
  // `[sandbox]`, as `kubic run` reads it.
  sandbox?: RuntimeSandbox;
  // `[telemetry]`: where each settled turn's spans and metrics go.
  telemetry?: TelemetryTarget;
  // The `[session]` compaction policy — the same
  // projection `kubic run` threads, so the interactive lane compacts under
  // config, not the lane defaults. Absent means the own defaults.
  compaction?: LaneCompactionOptions;
  // Out-of-scope paths: the same projection `kubic run`
  // threads, so a declared directory is excluded from this lane's
  // baseline and sweep too. Absent means the mechanism's own skips only.
  reconcileOutOfScope?: string[];
  // The per-path trust check (the store's
  // resolved-root decision plus the env opt-in), from the composition
  // root's config load — gates the project models.json and the ancestor
  // project skills on the interactive lane exactly as `kubic run` gates
  // them. Absent falls back to the env.
  trustProject?: (path: string) => boolean;
  // The lane's agent id: the configured `[agent].name`, from
  // the SAME runtimeLaneDeps projection `kubic run` consumes. Absent means
  // 'root' — the shipped attribution, unchanged.
  agentId?: string;
  // Enable full access for the booted session through
  // the one host enable path before the policy is installed.
  dangerouslySkipApprovals?: boolean;
  // With: the runtime pin the config load projected
  // (cli `--model` > `KUBIC_MODEL` > `[model]`), from the SAME runtimeModelPin
  // seam `kubic run` consumes. It beats the role layer's model, which beats
  // first-available; an explicit pin selects the model and makes a resumed
  // session switch, absent means the default pick.
  model?: ModelSelection;
  // Request options: the merged `[model]` tuning plus
  // every `[roles.<name>]` table that sets a key (runtimeStreamTuning) —
  // the same projection `kubic run` consumes. The boot resolves them
  // against `--role` into `settings.stream`. Absent means untuned.
  streamTuning?: StreamTuningTables;
  // Enterprise policy: the same EffectivePolicy the
  // headless runner gates with — the interactive lane is not the
  // unprotected one.
  modelPolicy?: EffectivePolicy;
  // The runtime pin above is a frozen enterprise `[model]`
  // — the session override (`/model`, the same level as `--model`)
  // cannot leave it, exactly as the flag cannot.
  modelPinFrozen?: boolean;
  // Thinking level: the effective level with its source
  // (`--thinking` > `KUBIC_MODEL_THINKING` > file layers), from the SAME
  // `RuntimeThinking` projection `kubic run` consumes. The boot resolves it
  // against the session's stored level and the role default and clamps it
  // to the effective model — a clamp is never silent.
  thinking?: RuntimeThinking;
  // The merged `[model]` ladder, from the same
  // projection. The boot climbs the role's own rungs first
  // (`resolveLaneLadder`); absent means escalation is unconfigured.
  escalate?: RuntimeEscalation;
}

// The flags `kubic tui` and `kubic acp` boot a session with: same names and
// semantics as the `kubic run` counterparts.
export interface LiveBootFlags {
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
  // layer, so the projected `model` already carries cli > env > file
  // precedence and the enterprise freeze. A flag patched over that
  // projection afterwards would bypass the freeze `kubic run` honours.
}

// The parsed argv behind those flags.
export interface LiveCommandOptions {
  readonly role?: string;
  readonly skills?: readonly string[];
  readonly noSkills?: boolean;
  // Session-scoped full access.
  readonly dangerouslySkipApprovals?: boolean;
  // `--model <provider/id>`, parsed by the registrar. It reaches a session
  // through the config load as the `cli` layer, never as a boot flag.
  readonly model?: ModelSelection;
  // `--tools <a,b>` narrows the booted lane's tool set; `--no-tools` is the
  // empty set. Mutually exclusive.
  readonly tools?: readonly string[];
  readonly noTools?: boolean;
}

export function liveBootFlags(options: LiveCommandOptions): LiveBootFlags {
  const flags: LiveBootFlags = {};
  if (options.role !== undefined) flags.role = options.role;
  if (options.noSkills === true) flags.noSkills = true;
  const skillsList = options.skills ?? [];
  if (skillsList.length > 0) flags.skillsList = [...skillsList];
  if (options.dangerouslySkipApprovals === true) {
    flags.dangerouslySkipApprovals = true;
  }
  if (options.tools !== undefined && options.tools.length > 0) {
    flags.tools = [...options.tools];
  }
  if (options.noTools === true) flags.noTools = true;
  return flags;
}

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

/**
 * The boot options of one session: the front end's options whole, so a config
 * projection can never be dropped on the way, plus the parsed flags and the
 * approval seat.
 */
export function liveBootOptions<T extends LiveSessionOptions>(
  options: { [K in keyof T]?: T[K] | undefined },
  flags: LiveBootFlags | undefined,
  answer: LiveSessionOptions['answer'],
): { [K in keyof T]?: Exclude<T[K], undefined> } & LiveSessionOptions {
  return {
    ...definedOnly(options),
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
  } as { [K in keyof T]?: Exclude<T[K], undefined> } & LiveSessionOptions;
}
