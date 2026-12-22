// What a run says about approvals when nobody is there to give one: once in the
// system prompt, before the model plans its work, and again in the refusal of
// a call it makes all the same. Both name what is refused and what works
// instead, so that a model neither runs into the refusal nor looks for a way
// around it.
import {
  effectiveCredentialLevel,
  effectiveNetworkLevel,
  type PermissionClasses,
} from '@kubic/agent/permissions';
import type { Capability } from './policy.js';

interface Unattended {
  readonly classes: PermissionClasses;
  readonly autoApprove: readonly string[];
  /** The session has a folder for temporary files. */
  readonly scratch: boolean;
  /** Some calls were approved before the run (`--pre-approvals`). */
  readonly preApproved: boolean;
}

// In the order the prompt lists them: the ones ordinary work runs into first.
const REFUSED: Readonly<Record<Capability, string>> = {
  'outside-write': 'writing outside the workspace',
  'destructive-shell':
    'rm with -r or -f, and git commands that discard or rewrite work',
  install: 'installing or fetching packages',
  network: 'using the network',
  'git-push': 'git push and changes to remotes',
  deploy: 'deploys',
  'privilege-escalation': 'sudo',
  credentials: 'reading credentials',
  'kubic-state-write': 'changing .kubic or .git',
};

function isCapability(name: string): name is Capability {
  return Object.hasOwn(REFUSED, name);
}

function instead(capability: string, scratch: boolean): string {
  if (capability === 'outside-write') {
    return scratch
      ? ' Files belong in the workspace, temporary ones in $TMPDIR.'
      : ' Files belong in the workspace.';
  }
  return capability === 'destructive-shell'
    ? ' A file you made can go with plain `rm <file>`, or stay.'
    : '';
}

/** Why a challenged call is refused when nobody can answer for it. */
export function noAnswerReason(capability: string, scratch: boolean): string {
  const what = isCapability(capability) ? `: ${REFUSED[capability]}` : '';
  return `this needs an approval (${capability}${what}), and nobody can give one in this run.${instead(capability, scratch)} Do not look for another way to do the same; if the work needs it, say so in the answer. To allow it, answer approvals in kubic tui, configure an approval broker or a pre-approval file, or change the approval route or policy`;
}

/** The prompt's word on approvals in a run nobody attends. */
export function unattendedSection(run: Unattended): string {
  const allowed = new Set<string>(run.autoApprove);
  if (effectiveNetworkLevel(run.classes.network) !== 'none') {
    allowed.add('network');
  }
  if (effectiveCredentialLevel(run.classes.credentials) !== 'none') {
    allowed.add('credentials');
  }
  const refused = Object.entries(REFUSED)
    .filter(([capability]) => !allowed.has(capability))
    .map(([capability, what]) =>
      capability === 'outside-write' && run.scratch
        ? `${what} and $TMPDIR`
        : what,
    );
  return [
    `Nobody can approve a command in this run, so these are refused${run.preApproved ? ' unless approved beforehand' : ''}: ${refused.join('; ')}.`,
    'A refused command makes the whole run count as failed, so do not try one. Delete your own files with plain rm, one by one. If the work needs a refused command, leave that part and say so in the answer.',
  ].join(' ');
}
