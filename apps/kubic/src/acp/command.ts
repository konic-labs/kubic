// `kubic acp`: the Agent Client Protocol on standard input and output, for an
// editor that starts Kubic as its agent. It serves until the editor closes the
// connection, then ends every session it opened.
import { Readable, type Writable } from 'node:stream';
import {
  type CommandResult,
  EXIT_FAILED,
  EXIT_OK,
  type ExitCode,
  INTERRUPT_EXIT_CODES,
} from '@kubic/core/cli/exit-codes';
import { createAcpAgent } from './agent.js';
import { AcpSessions, type AcpSessionsDeps } from './sessions.js';
import { claimStdout } from './stdio.js';

export interface AcpCommandDeps extends AcpSessionsDeps {
  readonly version: string;
  readonly stdin: Readable;
  readonly stdout: Writable;
  readonly stderr: Writable;
  /** The process, for its signals and its uncaught errors. */
  readonly events: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const FATAL = ['uncaughtException', 'unhandledRejection'] as const;

// How long each step of a session's end may take: the running turn, then the
// close. An editor kills an agent that does not leave.
const CLOSE_BOUND_MS = 3_000;

export async function runAcpCommand(
  deps: AcpCommandDeps,
): Promise<CommandResult> {
  const output = claimStdout(deps.stdout, deps.stderr);
  const sessions = new AcpSessions(deps);
  const stop = stopSignals(deps);
  try {
    // Loaded here, so that no other command pays for the protocol.
    const sdk = await import('@agentclientprotocol/sdk');
    const input = Readable.toWeb(deps.stdin) as ReadableStream<Uint8Array>;
    const connection = createAcpAgent(sdk, sessions, deps.version).connect(
      sdk.ndJsonStream(output.stream, input),
    );
    const exitCode = await Promise.race([
      connection.closed.then((): ExitCode => EXIT_OK),
      stop.asked,
    ]);
    await sessions.closeAll(CLOSE_BOUND_MS);
    connection.close();
    return { exitCode };
  } finally {
    stop.detach();
    output.release();
  }
}

// What ends the command besides the editor: a signal, with the shell's exit
// code for it, or an error nothing caught, which leaves no state to trust.
function stopSignals(deps: AcpCommandDeps): {
  readonly asked: Promise<ExitCode>;
  detach(): void;
} {
  let resolve: (code: ExitCode) => void = () => {};
  const asked = new Promise<ExitCode>((done) => {
    resolve = done;
  });
  const listeners: [string, (value: unknown) => void][] = [
    ...SIGNALS.map((name): [string, () => void] => [
      name,
      () => resolve(INTERRUPT_EXIT_CODES[name]),
    ]),
    ...FATAL.map((name): [string, (error: unknown) => void] => [
      name,
      (error) => {
        const detail =
          error instanceof Error ? (error.stack ?? error.message) : error;
        deps.log(`error: kubic acp crashed: ${detail}`);
        resolve(EXIT_FAILED);
      },
    ]),
  ];
  for (const [name, listener] of listeners) deps.events.on(name, listener);
  return {
    asked,
    detach: () => {
      for (const [name, listener] of listeners) deps.events.off(name, listener);
    },
  };
}
