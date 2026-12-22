// grep's `context` and `ignoreCase`, through the text the model reads.

import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import { describe, expect, it } from 'vitest';
import { renderGrepText } from '../lane/tools-adapter.js';
import { inv } from '../test-support/invocation.js';
import {
  GREP_MAX_CONTEXT,
  GREP_MAX_LINE_LENGTH,
  GREP_RESULT_MAX_BYTES,
} from './grep.js';
import { callOperation } from './registry.js';

async function grep(files: Record<string, string>, args: object) {
  const env = new FakeExecutionEnv({});
  for (const [path, text] of Object.entries(files)) {
    env.fs.writeFile(path, text);
  }
  const out = await callOperation('grep', args, inv(), {
    env,
    sessionId: 's1',
    agentId: 'a1',
  });
  if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
  return out.result;
}

async function shown(files: Record<string, string>, args: object) {
  const [head, ...rows] = renderGrepText(await grep(files, args)).split('\n');
  expect(rows.pop()).toBe('');
  return { head, rows };
}

const numbered = (count: number, hits: readonly number[]): string =>
  Array.from({ length: count }, (_, i) =>
    hits.includes(i + 1) ? `hit ${i + 1}\n` : `row ${i + 1}\n`,
  ).join('');

describe('grep context', () => {
  it('shows the lines around a match, marked apart from it', async () => {
    const { head, rows } = await shown(
      { 'a.ts': numbered(9, [5]) },
      { pattern: 'hit', context: 2 },
    );
    expect(head).toBe('[grep /hit/: 1 match]');
    expect(rows).toEqual([
      'a.ts-3- row 3',
      'a.ts-4- row 4',
      'a.ts:5: hit 5',
      'a.ts-6- row 6',
      'a.ts-7- row 7',
    ]);
  });

  it('prints a shared line once, and a match as a match', async () => {
    const { head, rows } = await shown(
      { 'a.ts': numbered(12, [3, 4, 7]) },
      { pattern: 'hit', context: 2 },
    );
    expect(head).toBe('[grep /hit/: 3 matches]');
    expect(rows).toEqual([
      'a.ts-1- row 1',
      'a.ts-2- row 2',
      'a.ts:3: hit 3',
      'a.ts:4: hit 4',
      'a.ts-5- row 5',
      'a.ts-6- row 6',
      'a.ts:7: hit 7',
      'a.ts-8- row 8',
      'a.ts-9- row 9',
    ]);
  });

  it('separates groups that do not touch, and files', async () => {
    const { rows } = await shown(
      { 'a.ts': numbered(9, [2, 5, 9]), 'b.ts': 'hit\n' },
      { pattern: 'hit', context: 1 },
    );
    expect(rows).toEqual([
      'a.ts-1- row 1',
      'a.ts:2: hit 2',
      'a.ts-3- row 3',
      'a.ts-4- row 4',
      'a.ts:5: hit 5',
      'a.ts-6- row 6',
      '--',
      'a.ts-8- row 8',
      'a.ts:9: hit 9',
      '--',
      'b.ts:1: hit',
    ]);
  });

  it('stops at the ends of the file, with no line past the last', async () => {
    const { rows } = await shown(
      { 'a.ts': 'hit\r\nlast\r\n', 'b.ts': 'first\nhit' },
      { pattern: 'hit', context: 5 },
    );
    expect(rows).toEqual([
      'a.ts:1: hit',
      'a.ts-2- last',
      '--',
      'b.ts-1- first',
      'b.ts:2: hit',
    ]);
  });

  it('counts matching lines, not context, against maxMatches', async () => {
    const { head, rows } = await shown(
      { 'a.ts': numbered(9, [2, 4, 6]) },
      { pattern: 'hit', context: 1, maxMatches: 2 },
    );
    expect(head).toContain('2 matches, truncated');
    expect(head).toContain('result cap 2 reached');
    // Line 6 matches too, so it is not shown as if it did not.
    expect(rows).toEqual([
      'a.ts-1- row 1',
      'a.ts:2: hit 2',
      'a.ts-3- row 3',
      'a.ts:4: hit 4',
      'a.ts-5- row 5',
    ]);
  });

  it('keeps the context inside the output cap', async () => {
    const wide = 'x'.repeat(400);
    const text = Array.from({ length: 900 }, (_, i) =>
      i % 9 === 4 ? `hit ${wide}\n` : `row ${wide}\n`,
    ).join('');
    const result = await grep(
      { 'a.ts': text },
      { pattern: 'hit', context: 3, maxMatches: 1000 },
    );
    expect(result.truncated).toBe(true);
    expect(result.notice).toContain(`output cap ${GREP_RESULT_MAX_BYTES}B`);
    const body = renderGrepText(result).split('\n').slice(1).join('\n');
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(GREP_RESULT_MAX_BYTES);
    // Close to the cap: the separators and context are what fill it.
    expect(Buffer.byteLength(body)).toBeGreaterThan(
      GREP_RESULT_MAX_BYTES * 0.9,
    );
  });

  it('clips a long context line and says so', async () => {
    const { head, rows } = await shown(
      { 'a.ts': `${'y'.repeat(2000)}\nhit\n` },
      { pattern: 'hit', context: 1 },
    );
    expect(head).toContain(`lines clipped at ${GREP_MAX_LINE_LENGTH} chars`);
    expect(rows[0]).toBe(`a.ts-1- ${'y'.repeat(GREP_MAX_LINE_LENGTH)}`);
  });

  it('answers as it does without context when none is asked for', async () => {
    const files = { 'a.ts': numbered(9, [2, 5]), 'b.ts': 'hit\n' };
    const bare = await grep(files, { pattern: 'hit' });
    expect(await grep(files, { pattern: 'hit', context: 0 })).toEqual(bare);
    expect(await grep(files, { pattern: 'hit', ignoreCase: false })).toEqual(
      bare,
    );
    expect(bare.matches[0]).toEqual({ path: 'a.ts', line: 2, text: 'hit 2' });
    expect(renderGrepText(bare)).toBe(
      '[grep /hit/: 3 matches]\na.ts:2: hit 2\na.ts:5: hit 5\nb.ts:1: hit\n',
    );
  });

  it('refuses a context it would not serve', async () => {
    for (const context of [-1, 1.5, GREP_MAX_CONTEXT + 1, '2']) {
      await expect(grep({}, { pattern: 'x', context })).rejects.toThrow(
        `grep: context must be a whole number from 0 to ${GREP_MAX_CONTEXT}`,
      );
    }
  });
});

describe('grep ignoreCase', () => {
  it('matches either case, and the header says so', async () => {
    const files = { 'a.ts': 'const Todo = 1;\n', 'b.ts': 'TODO\n' };
    const { head, rows } = await shown(files, {
      pattern: 'todo',
      ignoreCase: true,
    });
    expect(head).toBe('[grep /todo/i: 2 matches]');
    expect(rows).toEqual(['a.ts:1: const Todo = 1;', 'b.ts:1: TODO']);
    expect((await shown(files, { pattern: 'todo' })).head).toBe(
      '[grep /todo/: 0 matches in 2 files]',
    );
  });

  it('refuses a value that is not a boolean', async () => {
    await expect(grep({}, { pattern: 'x', ignoreCase: 'yes' })).rejects.toThrow(
      'grep: ignoreCase must be a boolean',
    );
  });
});
