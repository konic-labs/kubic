// A pattern that backtracks holds the only thread: the search must still end,
// and say what it did not search.

import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import { describe, expect, it } from 'vitest';
import { inv } from '../test-support/invocation.js';
import { GREP_FILE_LIMIT_MS, GREP_MAX_SLOW_FILES } from './grep.js';
import { callOperation } from './registry.js';
import { finishesWithin } from './time-limit.js';

// `(a+)+$` tries every way to split the run of a's: 2^40 of them here.
const RUNAWAY = '^(a+)+$';
const SLOW = `${'a'.repeat(40)}!\n`;

async function grep(files: Record<string, string>, args: object) {
  const env = new FakeExecutionEnv({});
  for (const [path, text] of Object.entries(files)) {
    env.fs.writeFile(path, text);
  }
  const ctx = { env, sessionId: 's1', agentId: 'a1' };
  const out = await callOperation('grep', args, inv(), ctx);
  if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
  return out.result;
}

describe('a pattern that backtracks without end', () => {
  it('leaves the file it is stuck in and searches the others', async () => {
    const result = await grep(
      { 'a.txt': 'aaa\n', 'b.txt': `aa\n${SLOW}aaaa\n`, 'c.txt': 'a\n' },
      { pattern: RUNAWAY },
    );
    // b.txt keeps what was found before the line it is stuck on.
    expect(result.matches.map((m) => `${m.path}:${m.line}`)).toEqual([
      'a.txt:1',
      'b.txt:1',
      'c.txt:1',
    ]);
    expect(result.truncated).toBe(true);
    expect(result.notice).toBe(
      'the pattern backtracks too long in b.txt, so the rest of it is not searched; use a simpler pattern, or leave the file out with include',
    );
  });

  it('gives up after a few such files', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`f${i}.txt`, SLOW]),
    );
    const started = performance.now();
    const result = await grep(files, { pattern: RUNAWAY });
    expect(performance.now() - started).toBeLessThan(
      GREP_FILE_LIMIT_MS * 2 * (GREP_MAX_SLOW_FILES + 1),
    );
    expect(result.notice).toContain('in f0.txt, f1.txt, f2.txt');
    expect(result.notice).toContain('the search ended there');
  });
});

describe('finishesWithin', () => {
  it('returns true for finished work, and passes its error on', () => {
    const ran: string[] = [];
    expect(finishesWithin(1000, () => void ran.push('once'))).toBe(true);
    expect(ran).toEqual(['once']);
    expect(() =>
      finishesWithin(1000, () => {
        throw new TypeError('mine');
      }),
    ).toThrow(TypeError);
  });
});
