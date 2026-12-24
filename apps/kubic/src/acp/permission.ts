// An approval ask as the protocol's permission request, and the answer back.
import type {
  PermissionOption,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import {
  ALLOW_ONCE,
  ALLOW_TURN_EDITS,
  type ApprovalRequest,
  type ApprovalVerdict,
} from '@kubic/host/approvals';

const ALLOW_SESSION = 'allow-session';
const DENY = 'deny';

/**
 * The answers `request` can take. Every name says how long the answer lasts:
 * an allow for the session and a deny are both remembered for the same call.
 */
export function permissionOptions(
  request: Pick<ApprovalRequest, 'toolName' | 'batchable'>,
): PermissionOption[] {
  const call = request.toolName === 'bash' ? 'this command' : 'this call';
  return [
    { optionId: ALLOW_ONCE, name: 'Allow once', kind: 'allow_once' },
    {
      optionId: ALLOW_SESSION,
      name: `Allow ${call} for this session`,
      kind: 'allow_always',
    },
    ...(request.batchable === true
      ? [
          {
            optionId: ALLOW_TURN_EDITS,
            name: 'Allow all edits in this turn',
            kind: 'allow_always' as const,
          },
        ]
      : []),
    {
      optionId: DENY,
      name: `Deny ${call} for this session`,
      kind: 'reject_always',
    },
  ];
}

/**
 * The verdict of an answer. Undefined is no answer (a cancelled question, an
 * option nobody offered): the call is denied and nothing is remembered.
 */
export function verdictOf(
  response: RequestPermissionResponse,
  offered: readonly PermissionOption[],
): ApprovalVerdict | undefined {
  const { outcome } = response;
  if (outcome.outcome !== 'selected') return undefined;
  const { optionId } = outcome;
  if (!offered.some((option) => option.optionId === optionId)) return undefined;
  return optionId === DENY
    ? { approved: false, reason: 'denied by the user' }
    : { approved: true, by: optionId };
}
