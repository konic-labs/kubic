import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  blankEscapes,
  blankText,
  carriedText,
  confinePath,
  defaultIsDestructive,
  isInsideRoot,
  isNetworkCommand,
  withKnownPaths,
} from '@kubic/agent/lane/interceptors';
import type {
  CredentialLevel,
  PermissionClasses,
} from '@kubic/agent/permissions';
import {
  effectiveCredentialLevel,
  effectiveNetworkLevel,
} from '@kubic/agent/permissions';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import type { ControlPlaneRoots } from './control-plane.js';
import { controlPlaneClass, writeTargets } from './control-plane.js';
import {
  credentialAccessInCommand,
  credentialAccessInNameFilter,
  credentialAccessInPath,
} from './credentials.js';
import { isGitDirTarget } from './git-dir-target.js';
import type { Capability } from './policy.js';
import { KUBIC_STATE_WRITE } from './policy.js';
import { cdEvents, cwdAt, settledCd } from './shell/cd.js';
import { gitConfigMutation, gitPushOrRemoteMutation } from './shell/git.js';
import { expandBraces } from './shell/glob.js';
import {
  COPY_TARGET,
  FD_DUPLICATION,
  indirectCues,
  nestedCommands,
  REDIRECT,
  substitutionSpans,
  TEE_TARGET,
  targetToken,
  unwrapIndirection,
} from './shell/lexer.js';
import { onOneLine } from './shell/one-line.js';
import { shellWrites } from './shell/write-commands.js';

// Trigger detection. Predicates are injected so this module stays
// free of shell parsing: the agent owns the classifiers and
// the host owns the decision. The bash detectors are a literal-pattern
// heuristic, not a sandbox: redirect outside-writes and those of the shell
// writer table, `sudo` privilege escalation, and destructive/network
// verbs behind command indirection. Indirection coverage, exactly:
// `$(…)` spans (a literal `$(…)`/`)` pairing scan — a bare `(` is ordinary
// text, so closers of other constructs can shift the pairing; the
// scan tracks at most MAX_UNWRAP_DEPTH real openers and its unmatched
// markers still consume closers, so the effective nesting threshold is
// 2x the cap — 31 levels raise, 32 do not), backtick spans, and `eval` segments are unwrapped to
// a fixpoint, so `eval $(rm -rf /)` and `echo $(echo $(rm -rf /))` raise
// too, not only the single-level `$(rm -rf /)`. What still bypasses them —
// stated, not silent: interpreter-based verbs handed over as data
// (`python3 -c`, `node -e`; the text after `bash -c` is judged as a command
// of its own), substitutions nested past
// ~2x MAX_UNWRAP_DEPTH, network use through an interpreter or an unlisted
// tool under network:none, quoted or backslash-obfuscated verbs the literal
// patterns cannot see (the rm command word excepted: it is read as the shell
// reads it), whitespace tricks around redirection targets, and write paths
// that come from input (xargs, a file list, a variable). Detector ownership
// for the rest:
//   credentials overreach — the credential-path detector
//   (approvals-credentials.ts): well-known home credential locations in a
//     bash command, and the read-family tool paths onto in-workspace
//     credential files (.env*, *.pem, *.key, id_rsa*/id_ed25519*). Gated on
//     the effective `credentials` class, which enforces as `none`
//     (`allowlist` carries no list), so a credential path asks.
//   network under full — fires nothing by design (no network tool exists to
//   remove). A domain-less `allowlist` is enforced as
//     `none`: it fires like `none`, never silently
//     unrestricted.
//   sensitive reads — the filesystem read class governs reads inside the
//     workspace; credential-shaped reads are the one carve-out, raised as
//     the `credentials` capability above, not as a filesystem
//     event.
function networkGated(level: TriggerContext['network']): boolean {
  return effectiveNetworkLevel(level) === 'none';
}

// The credentials class gates its detector exactly like network: enforces
// `allowlist` as `none`, and a hand-built context that names no level reads as
// the safe default. Both keep the detector on — a credential path asks, never a
// silent grant.
function credentialGated(level: TriggerContext['credentials']): boolean {
  return effectiveCredentialLevel(level ?? 'none') === 'none';
}

export interface TriggerContext {
  workspace: string;
  network: 'none' | 'allowlist' | 'full';
  // The installed credentials class. Absent reads as `none`,
  // the safe default, so a hand-built context still challenges credential
  // paths instead of silently allowing them.
  credentials?: CredentialLevel;
  isDestructive: (
    command: string,
    workspace: string,
    scratch?: string,
  ) => boolean;
  isNetworkCommand: (command: string) => boolean;
  isOutsideWorkspace: (path: string) => boolean;
  // The user's home directory: any write target under `<home>/.kubic`
  // (session state, posture.json, approvals.json) is outside-write
  // whatever the workspace is — even a workspace AT home.
  home?: string;
  requires?: string[];
  /** Kubic state roots beyond the workspace; see ControlPlaneRoots. */
  controlPlane?: ControlPlaneRoots;
  /** The session's folder for temporary files, `$TMPDIR` of its commands. */
  scratch?: string;
}

// Package installs and fetch-and-run launchers: every one can
// run arbitrary lifecycle or downloaded code. npm/pnpm/yarn/bun installs,
// npm ci/exec/x, npx/bunx/uvx, pnpm/yarn dlx, a bare `yarn` (which
// installs), pip/pipx/uv, poetry, pdm, pipenv, conda/mamba, gem, bundle,
// composer, brew, port, apt, yum, dnf, apk, zypper, pacman, snap, deno,
// cargo and go; and `kubic update`, which installs Kubic through npm.
const INSTALL =
  /(^|[|;&\s(])(npm\s+(i|install|add|clean-install|ci|exec|x)|pnpm\s+(i|install|add|dlx)|yarn(\s+(add|install|dlx|global\s+add)|(?=\s*($|[|;&)])))|bun\s+(i|install|add)|npx|bunx|uvx|pip(3)?\s+install|pipx\s+(install|run)|uv\s+(add|sync|pip\s+install|tool\s+install)|poetry\s+(add|install)|pdm\s+(add|install)|pipenv\s+install|(conda|mamba|micromamba)\s+(install|create)|gem\s+install|bundle\s+(install|add)|composer\s+(require|install)|brew\s+install|port\s+install|apt(-get)?\s+install|(yum|dnf|zypper)\s+(install|in)|apk\s+add|pacman\s+-S[a-zA-Z]*|snap\s+install|deno\s+(install|add)|cargo\s+(install|add)|go\s+install|kubic\s+update)\b/i;
// Changes to running infrastructure: cluster objects, releases, stacks and
// platform deploys.
const DEPLOY =
  /(^|[|;&\s])(kubectl\s+(apply|create|delete|rollout|patch|replace|scale|edit|set|label|annotate|drain|cordon|uncordon|taint|expose|autoscale)|helm\s+(install|upgrade|rollback|uninstall)|(terraform|tofu)\s+(apply|destroy|import)|pulumi\s+(up|destroy|refresh)|docker\s+push|gh\s+release\s+create|(fly|flyctl)\s+deploy|vercel\s+(deploy|--prod)|netlify\s+deploy|wrangler\s+(deploy|publish)|firebase\s+deploy|(serverless|sls|cdk|sam)\s+deploy|railway\s+up|supabase\s+(db\s+push|functions\s+deploy)|gcloud\s+(app|run|functions)\s+deploy|az\s+(webapp|functionapp)\s+(deploy|up))\b/i;
// Privilege escalation is a capability event on its own:
// `sudo systemctl restart …` is dangerous-shaped whatever verb follows.
// Word-boundary, anywhere in the raw command — quoted context included,
// because a literal scan cannot see into quotes — and over-triggering is
// the documented, safe direction: a raised capability becomes an ask,
// never a silent grant.
const SUDO = /\bsudo\b/;
const SHELL_EXPANDED = /^[~$]/;
// Stream pseudo-devices persist nothing: `2>/dev/null` or `> /dev/stderr`
// anywhere in a command is not an outside write (exact paths only — any
// other /dev target is a real device and still raises).
const STREAM_DEVICE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

function underKubicHome(path: string, home: string | undefined): boolean {
  if (home === undefined) return false;
  const state = resolve(home, '.kubic');
  return isInsideRoot(state, path);
}

function shellTargetOutside(
  target: string,
  cwd: string | null,
  ctx: TriggerContext,
): boolean {
  // `{a,/etc/x}` is two paths, and too many to list are not known.
  const paths = expandBraces(target);
  return paths?.some((path) => pathOutside(path, cwd, ctx)) ?? true;
}

function pathOutside(
  target: string,
  cwd: string | null,
  ctx: TriggerContext,
): boolean {
  if (SHELL_EXPANDED.test(target)) return true;
  if (isAbsolute(target)) {
    if (STREAM_DEVICE.test(resolve(target))) return false;
    return (
      underKubicHome(resolve(target), ctx.home) ||
      ctx.isOutsideWorkspace(target)
    );
  }
  if (cwd === null) return true;
  const absolute = resolve(cwd, target);
  if (underKubicHome(absolute, ctx.home)) return true;
  // No cd moved the cwd: hand the raw token over, exactly as before.
  return ctx.isOutsideWorkspace(
    cwd === resolve(ctx.workspace) ? target : absolute,
  );
}

// The read-family arguments that name what a call opens (the same path/root
// mapping the agent confines with, CONFINED_TOOLS in the agent interceptors/confine.ts) plus
// the name FILTERS: `grep.include` and `find.nameContains` select files by
// substring, so `include: '.env'` reaches a committed `.env` without naming
// a path at all. The ask runs before that rewrite, so an
// as-typed home path is still seen here.
const READ_PATH_ARGS: Record<string, readonly string[]> = {
  read: ['path'],
  ls: ['path'],
  grep: ['root', 'include'],
  find: ['root', 'nameContains'],
};
const READ_FILTER_ARGS: ReadonlySet<string> = new Set([
  'include',
  'nameContains',
]);

export function detectTriggers(
  toolName: string,
  args: Record<string, unknown>,
  ctx: TriggerContext,
): Capability[] {
  const found = triggersIn(toolName, args, ctx);
  if (toolName !== 'bash' || typeof args.command !== 'string') return found;
  // Either text can hide what the other shows, so both are judged.
  const command = onOneLine(args.command);
  if (command === args.command) return found;
  return [
    ...new Set([...found, ...triggersIn(toolName, { ...args, command }, ctx)]),
  ];
}

function triggersIn(
  toolName: string,
  args: Record<string, unknown>,
  ctx: TriggerContext,
): Capability[] {
  const found: Capability[] = [];
  if (ctx.requires?.includes(toolName) === true) {
    found.push(`requires:${toolName}`);
  }
  if (toolName === 'bash' && typeof args.command === 'string') {
    // A commit message is not a command, whatever it names, and a program's
    // `x => /a/` is not a redirection.
    const typed = withKnownPaths(args.command, ctx.scratch);
    const text = carriedText(typed);
    const command = blankText(typed, text.git);
    const shell = blankText(command, text.code);
    // One span scan per command: the target detectors trim a lifted token's
    // substitution closer by span-closer index, and the indirection cues
    // below reuse the same spans.
    const spans = substitutionSpans(command);
    const spanClosers = new Set(spans.map((span) => span.closer));
    if (ctx.isDestructive(command, ctx.workspace, ctx.scratch))
      found.push('destructive-shell');
    if (
      networkGated(ctx.network) &&
      ctx.isNetworkCommand(blankEscapes(command, text.code))
    )
      found.push('network');
    if (gitPushOrRemoteMutation(command)) found.push('git-push');
    // `git config` sets rewrite `.git/config` with no
    // file-write target, so the write-target detectors never fire.
    if (gitConfigMutation(command)) found.push(KUBIC_STATE_WRITE);
    if (INSTALL.test(command)) found.push('install');
    if (DEPLOY.test(command)) found.push('deploy');
    // Every write target (redirect, tee, cp/mv/install, the writer table)
    // goes through one check: resolved against the cwd a preceding
    // `cd`/`pushd` left behind, failing closed on shell-expanded prefixes.
    const cdTrail = cdEvents(shell, ctx.workspace);
    const typedCwd = resolve(ctx.workspace);
    const settled = settledCd(shell);
    // Outside if EITHER the path as typed OR its cd-tracked resolution is
    // (see the cd notes above).
    const outsidePath = (target: string, start: number): boolean => {
      if (target === '') return false;
      if (
        settled !== undefined &&
        start < settled.until &&
        isOwnFolder(ctx.workspace, settled.dir)
      ) {
        return shellTargetOutside(target, resolve(typedCwd, settled.dir), ctx);
      }
      if (shellTargetOutside(target, typedCwd, ctx)) return true;
      const tracked = cwdAt(cdTrail, start, ctx.workspace);
      return tracked !== typedCwd && shellTargetOutside(target, tracked, ctx);
    };
    // Scanned targets arrive raw: quotes always come off, and a lifted token
    // also loses its substitution closer (targetToken) — so `> "/etc/cron.d/x"`
    // and `echo $(cp a /etc/b)` cannot dodge the outside check while a plain
    // literal `)`/`]` stays part of the path.
    const outside = (raw: string, end: number, start: number): boolean =>
      outsidePath(targetToken(raw, end, spanClosers), start);
    const targets: Array<[string, number, number]> = [];
    for (const redirect of shell.matchAll(REDIRECT)) {
      const raw = redirect[2] ?? '';
      if (redirect[1]?.endsWith('&') === true && FD_DUPLICATION.test(raw)) {
        continue;
      }
      targets.push([raw, redirect.index + redirect[0].length, redirect.index]);
    }
    // Shell-side writes by another name: a tee or cp/mv/install word anywhere
    // has its last argument checked (see TEE_TARGET), with the closer trim
    // scoped to lifted tokens.
    for (const tee of shell.matchAll(TEE_TARGET)) {
      targets.push([tee[1] ?? '', tee.index + tee[0].length, tee.index]);
    }
    for (const copy of shell.matchAll(COPY_TARGET)) {
      targets.push([copy[2] ?? '', copy.index + copy[0].length, copy.index]);
    }
    // Every other writer, by the command table (a delete is destructive-shell's
    // to raise, not outside-write's).
    if (
      targets.some(([raw, end, start]) => outside(raw, end, start)) ||
      shellWrites(shell).some(
        (write) => !write.removal && outsidePath(write.path, write.at),
      )
    ) {
      found.push('outside-write');
    }
    // Privilege escalation and command indirection: sudo is a
    // capability event wherever it sits, and a destructive/network verb
    // behind $(…) (nested spans included), backticks, or eval raises the
    // UNDERLYING capability — never a new one — instead of hiding behind
    // the matcher layer's stated indirection gap.
    if (SUDO.test(command)) {
      found.push('privilege-escalation');
    }
    for (const nested of indirectCues(command, spans)) {
      const payload = unwrapIndirection(nested);
      if (payload === '') continue;
      if (ctx.isDestructive(payload, ctx.workspace, ctx.scratch)) {
        found.push('destructive-shell');
      }
      if (networkGated(ctx.network) && ctx.isNetworkCommand(payload)) {
        found.push('network');
      }
    }
    if (
      credentialGated(ctx.credentials) &&
      credentialAccessInCommand(command) !== undefined
    ) {
      found.push('credentials');
    }
    // A nested shell runs its text as a command of its own. Each level is
    // shorter than the one around it, so this ends.
    // Its `$TMPDIR` may be another one, so it is not taken for the session's.
    const { scratch: _own, ...elsewhere } = ctx;
    for (const inner of nestedCommands(command)) {
      found.push(...detectTriggers('bash', { command: inner }, elsewhere));
    }
  }
  // In-workspace credential files: confinement already keeps
  // the tools inside the workspace, but `.env*` and key material committed
  // there are exactly the files the class is about.
  const readArgs = READ_PATH_ARGS[toolName];
  if (readArgs !== undefined && credentialGated(ctx.credentials)) {
    for (const arg of readArgs) {
      const value = args[arg];
      if (typeof value !== 'string') continue;
      const linked = READ_FILTER_ARGS.has(arg)
        ? undefined
        : linkedWorkspacePath(ctx.workspace, value);
      const hit = READ_FILTER_ARGS.has(arg)
        ? (credentialAccessInPath(value) ?? credentialAccessInNameFilter(value))
        : (credentialAccessInPath(value) ??
          (linked === undefined ? undefined : credentialAccessInPath(linked)));
      if (hit !== undefined) {
        found.push('credentials');
        break;
      }
    }
  }
  // The structured git tools raise what their bash spelling raises: an
  // amended commit rewrites history, as `git commit --amend` does. A
  // `git_merge` of a local branch is a workspace write the journal records,
  // as `git merge` is, and raises nothing.
  if (toolName === 'git_commit' && args.amend === true) {
    found.push('destructive-shell');
  }
  if (
    (toolName === 'write' || toolName === 'edit') &&
    typeof args.path === 'string'
  ) {
    if (
      underKubicHome(resolve(ctx.workspace, args.path), ctx.home) ||
      ctx.isOutsideWorkspace(args.path)
    ) {
      found.push('outside-write');
    }
  }
  // A write under the workspace's own `.git/` (hooks, config)
  // is control-plane-grade tampering — a planted hook runs on the host's
  // later git commands — so it raises the same always-ask capability.
  if (
    writeTargets(
      toolName,
      args,
      ctx.workspace,
      ctx.controlPlane?.home ?? homedir(),
    ).some(
      (target) =>
        controlPlaneClass(ctx.workspace, target, ctx.controlPlane) !==
          undefined || isGitDirTarget(ctx.workspace, target),
    )
  ) {
    found.push(KUBIC_STATE_WRITE);
  }
  return [...new Set(found)];
}

// The workspace as the OS resolved it (macOS spells /tmp as /private/tmp),
// cached: the exec seam accepts a path under either spelling.
const physicalWorkspaces = new Map<string, string | undefined>();

function physicalWorkspace(workspace: string): string | undefined {
  if (!physicalWorkspaces.has(workspace)) {
    let real: string | undefined;
    try {
      real = createNodeFileBridge('/').realPath?.(workspace);
    } catch {
      real = undefined;
    }
    physicalWorkspaces.set(workspace, real);
  }
  return physicalWorkspaces.get(workspace);
}

// Whether `dir` is a folder of the workspace that no link leads to, so that
// `..` in it is the folder above it, for the shell and for the kernel.
function isOwnFolder(workspace: string, dir: string): boolean {
  const path = resolve(workspace, dir);
  const bridge = createNodeFileBridge('/');
  try {
    return (
      isInsideRoot(resolve(workspace), path) &&
      bridge.realPath?.(path) === path &&
      bridge.fileInfo(path).isDirectory
    );
  } catch {
    return false;
  }
}

// Where a read-family path leads through its links, as a workspace-relative
// path, when a link takes it somewhere else inside the workspace: a
// credential file reached through an innocently named link asks like the
// file itself. undefined for a path that resolves to itself, cannot be
// resolved, or leads outside (the tool refuses that as a symlink escape).
function linkedWorkspacePath(
  workspace: string,
  path: string,
): string | undefined {
  const lexical = resolve(workspace, path);
  let real: string | undefined;
  try {
    real = createNodeFileBridge('/').realPath?.(lexical);
  } catch {
    return undefined;
  }
  const root = physicalWorkspace(workspace) ?? resolve(workspace);
  if (real === undefined || real === lexical || real === root) return undefined;
  if (!isInsideRoot(root, real)) return undefined;
  return relative(root, real);
}

/**
 * The file tools write only inside the workspace: the exec seam refuses any
 * other path, whatever an approval says. An outside `write`/`edit` is
 * refused by name before any ask, so no card offers an allow the call could
 * not honour; a change outside the workspace goes through bash, which asks
 * for outside-write.
 */
export function outsideFileWriteRefusal(
  toolName: string,
  args: Record<string, unknown>,
  workspace: string,
): string | undefined {
  if (toolName !== 'write' && toolName !== 'edit') return undefined;
  const path = args.path;
  if (typeof path !== 'string' || !confinePath(workspace, path).rewritten) {
    return undefined;
  }
  const physical = physicalWorkspace(workspace);
  if (physical !== undefined && !confinePath(physical, path).rewritten) {
    return undefined;
  }
  return `refused: ${toolName} cannot change ${path}: it is outside the workspace, and the file tools write only inside it — a change outside the workspace goes through bash, which asks for outside-write`;
}

// The trigger context the shipped default evaluates capabilities with: the
// same classifiers the agent guards use, so the approval
// decision and the guard that blocks the call can never disagree.
export function triggerContextFor(
  classes: PermissionClasses,
  workspace: string,
  controlPlaneOrHome?: ControlPlaneRoots | string,
  home?: string,
  // Role-sourced approval obligations — tool names
  // that always challenge under the resolved role. Optional, so the
  // existing call shapes (and their tests) are untouched.
  requires?: string[],
  scratch?: string,
): TriggerContext {
  // HEAD passes the control plane as the third argument; the
  // branch passes the user's home string there (tests rely on both shapes),
  // so the third argument is either. `home` is always set — `~`-expanded
  // targets are checked against it.
  const controlPlane =
    typeof controlPlaneOrHome === 'string' ? undefined : controlPlaneOrHome;
  const resolvedHome =
    typeof controlPlaneOrHome === 'string'
      ? controlPlaneOrHome
      : (home ?? homedir());
  return {
    workspace,
    home: resolvedHome,
    ...(controlPlane === undefined ? {} : { controlPlane }),
    ...(requires === undefined ? {} : { requires: [...requires] }),
    network: classes.network,
    credentials: classes.credentials,
    isDestructive: defaultIsDestructive,
    isNetworkCommand,
    ...(scratch === undefined ? {} : { scratch }),
    isOutsideWorkspace: (path: string) =>
      confinePath(workspace, path).rewritten &&
      (scratch === undefined ||
        !isAbsolute(path) ||
        !isInsideRoot(scratch, resolve(path))),
  };
}
