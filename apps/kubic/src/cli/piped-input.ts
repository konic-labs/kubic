// Text piped into a command (`git diff | kubic run "review this"`), read to
// its end. A parent process that hands down a pipe it never writes to must not
// hang the command, so the first byte has a time limit; once it came, the
// writer decides when the input ends. Nothing is ever cut: input that does not
// fit or is not text is refused by name.

/** @internal */
export const PIPED_INPUT_MAX_BYTES = 1024 * 1024;
/** How long an open pipe may stay silent. */
export const PIPED_INPUT_WAIT_MS = 3000;

export type PipedInput =
  | { readonly kind: 'text'; readonly text: string }
  // Closed, empty or blank.
  | { readonly kind: 'none' }
  // Open, and silent for the whole wait.
  | { readonly kind: 'idle' }
  | { readonly kind: 'refused'; readonly reason: string };

function decoded(chunks: readonly Buffer[]): PipedInput {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    );
  } catch {
    return { kind: 'refused', reason: 'stdin is not UTF-8 text' };
  }
  if (text.includes('\0')) {
    return { kind: 'refused', reason: 'stdin is not UTF-8 text' };
  }
  return text.trim() === '' ? { kind: 'none' } : { kind: 'text', text };
}

export function readPipedInput(
  stream: NodeJS.ReadableStream & { unref?: () => unknown },
  options: { readonly waitMs?: number } = {},
): Promise<PipedInput> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const settle = (input: PipedInput): void => {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.pause();
      // A pipe left open must not keep the process alive.
      stream.unref?.();
      resolve(input);
    };
    const timer = setTimeout(
      () => settle({ kind: 'idle' }),
      options.waitMs ?? PIPED_INPUT_WAIT_MS,
    );
    const onData = (chunk: Buffer | string): void => {
      clearTimeout(timer);
      const part = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      bytes += part.length;
      if (bytes > PIPED_INPUT_MAX_BYTES) {
        settle({
          kind: 'refused',
          reason:
            'stdin holds more than 1 MiB: save it to a file in the workspace and name the file in the prompt',
        });
        return;
      }
      chunks.push(part);
    };
    const onEnd = (): void => settle(decoded(chunks));
    const onError = (error: Error): void =>
      settle({
        kind: 'refused',
        reason: `cannot read stdin: ${error.message}`,
      });
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}
