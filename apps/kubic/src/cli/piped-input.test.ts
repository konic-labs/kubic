import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PIPED_INPUT_MAX_BYTES, readPipedInput } from './piped-input.js';

function piped(...chunks: (string | Buffer)[]): PassThrough {
  const stream = new PassThrough();
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  return stream;
}

describe('piped input', () => {
  it('reads the whole text, a character split across chunks included', async () => {
    const bytes = Buffer.from('größe\n', 'utf8');
    expect(
      await readPipedInput(piped(bytes.subarray(0, 3), bytes.subarray(3))),
    ).toEqual({ kind: 'text', text: 'größe\n' });
  });

  it('is nothing for a closed or blank stdin', async () => {
    expect(await readPipedInput(piped())).toEqual({ kind: 'none' });
    expect(await readPipedInput(piped(' \n\n'))).toEqual({ kind: 'none' });
  });

  it('gives up on an open pipe that sends nothing, and lets go of it', async () => {
    const stream = new PassThrough();
    expect(await readPipedInput(stream, { waitMs: 5 })).toEqual({
      kind: 'idle',
    });
    expect(stream.listenerCount('data')).toBe(0);
    expect(stream.isPaused()).toBe(true);
  });

  it('waits for the end once the first byte came, however slow the rest', async () => {
    const stream = new PassThrough();
    const read = readPipedInput(stream, { waitMs: 5 });
    stream.write('one ');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stream.end('two');
    expect(await read).toEqual({ kind: 'text', text: 'one two' });
  });

  it('refuses what it would have to cut or guess at', async () => {
    const refusal = async (chunk: string | Buffer): Promise<string> => {
      const read = await readPipedInput(piped(chunk));
      return read.kind === 'refused' ? read.reason : read.kind;
    };
    expect(await refusal('x'.repeat(PIPED_INPUT_MAX_BYTES))).toBe('text');
    expect(await refusal('x'.repeat(PIPED_INPUT_MAX_BYTES + 1))).toBe(
      'stdin holds more than 1 MiB: save it to a file in the workspace and name the file in the prompt',
    );
    expect(await refusal(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      'stdin is not UTF-8 text',
    );
    expect(await refusal('a\0b')).toBe('stdin is not UTF-8 text');
  });

  it('names a read failure', async () => {
    const stream = new PassThrough();
    const read = readPipedInput(stream);
    stream.destroy(new Error('EISDIR: illegal operation on a directory'));
    expect(await read).toEqual({
      kind: 'refused',
      reason: 'cannot read stdin: EISDIR: illegal operation on a directory',
    });
  });
});
