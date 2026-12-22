// The interceptor options the lane installs, and the approval ask they call.
import type { NetworkLevel, ShellLevel } from '../../permissions.js';

export interface PolicyInterceptorOptions {
  workspace: string;
  // The session's folder for temporary files: a delete in it is no loss.
  scratch?: string;
  shell?: ShellLevel;
  network?: NetworkLevel;
  // Read-only confinement exception: the directories (or files) named to the
  // model with absolute paths outside the workspace — its skills, and the
  // session's saved command output. `read`, `ls`, `find` and `grep` may look
  // inside one; `write` and `edit` re-root every outside path.
  readRoots?: readonly string[];
  // Whether a workspace path exists. With it, a read-shaped call is re-rooted
  // only onto something that is there; any other outside path goes on
  // unchanged, for the tool to refuse by its own name.
  exists?: (path: string) => boolean;
  isDestructive?: (command: string, workspace: string) => boolean;
  // Approval decider. Consulted for every
  // call first: denials block; approvals let the call
  // through. Only challenged approvals (a real capability was raised and
  // granted) stand down the destructive/network/confine guards for that
  // exact toolCallId — an unchallenged fast-path keeps every guard up.
  // The type lives here (not in host) because the agent cannot import
  // host; the host adapts its ApprovalService to it.
  approve?: (call: ApprovalCall) => Promise<ApprovalAskVerdict>;
  // Data loss prevention before the model: present, every tool result is
  // scanned for secrets after the tool runs and before the model reads it,
  // and this hears each result that had values redacted.
  redactToolOutput?: (toolName: string, found: number) => void;
  // Admin hooks around each call (the host runs them; the agent cannot
  // import it).
  toolHooks?: ToolHookCalls;
}

export interface ToolHookCalls {
  // Runs once the approval ask allowed the call, on the arguments that will
  // run (an operator's edit included): a returned reason refuses the call,
  // and a throw refuses it too.
  before?: (call: {
    toolName: string;
    args: Record<string, unknown>;
  }) => Promise<string | undefined>;
  // Hears every result after the secret scan; it never changes the result.
  after?: (call: {
    toolName: string;
    args: Record<string, unknown>;
    isError: boolean;
    output: string;
  }) => Promise<void>;
}

export interface ApprovalCall {
  toolName: string;
  // The harness-validated arguments, untyped at this seam: the host's
  // detectors own the per-capability shape (same contract as before Pi 1.0).
  args: Record<string, unknown>;
  // The durable call id, which is the provider's toolCallId: the seat's
  // stand-down set is keyed on exactly this value.
  toolCallId: string;
}

export type ApprovalAskVerdict =
  | {
      approved: true;
      challenged: boolean;
      // The operator edited the call before allowing it — these
      // arguments replace the call's (and were judged themselves).
      arguments?: Record<string, unknown>;
    }
  | { approved: false; reason: string };
