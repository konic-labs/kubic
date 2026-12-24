// Standard output belongs to the protocol while the agent serves: one stray
// line in it and the editor loses the connection.
import type { Writable } from 'node:stream';

export interface ProtocolOutput {
  readonly stream: WritableStream<Uint8Array>;
  /** Gives standard output back to the process. */
  release(): void;
}

/**
 * Takes `stdout` for the protocol. Everything else the process writes to it,
 * `console.log` included, goes to `stderr`, which the editor keeps as the log.
 */
export function claimStdout(
  stdout: Writable,
  stderr: Writable,
): ProtocolOutput {
  const write = stdout.write;
  const send = write.bind(stdout);
  stdout.write = stderr.write.bind(stderr) as typeof stdout.write;
  // An editor that is gone is an error on the pipe. The write below reports
  // it; without a listener it would end the process mid-close.
  const ignore = (): void => {};
  stdout.on('error', ignore);
  return {
    stream: new WritableStream({
      write: (chunk) =>
        new Promise<void>((resolve, reject) => {
          send(chunk, (error) => {
            if (error === null || error === undefined) resolve();
            else reject(error);
          });
        }),
    }),
    release: () => {
      stdout.write = write;
      stdout.off('error', ignore);
    },
  };
}
