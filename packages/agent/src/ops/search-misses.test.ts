// A search that finds nothing must mean nothing is there. Every way a call
// can miss without saying so — a glob read as a substring, a root that is a
// file or does not exist, a filter that matched no file — is pinned here.

import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import { describe, expect, it } from 'vitest';
import { inv } from '../test-support/invocation.js';
import { pathMatcher } from './path-matcher.js';
import { callOperation } from './registry.js';
import type { OpContext } from './types.js';

function ctx(signal?: AbortSignal): OpContext {
  const env = new FakeExecutionEnv({});
  env.fs.writeFile('.gitignore', 'dist/\n');
  env.fs.writeFile('top.ts', 'needle top\n');
  env.fs.writeFile('src/app.ts', 'before\nneedle app\nafter\n');
  env.fs.writeFile('src/ui/card.tsx', 'needle card\n');
  env.fs.writeFile('src/ui/card.css', 'needle css\n');
  env.fs.writeFile('pkg/a/main.js', 'needle main\n');
  env.fs.writeFile('pkg/a/dist/main.js', 'needle built\n');
  return {
    env,
    sessionId: 's1',
    agentId: 'a1',
    ...(signal === undefined ? {} : { signal }),
  };
}

async function grepPaths(args: object, context = ctx()): Promise<string[]> {
  const out = await callOperation(
    'grep',
    { pattern: 'needle', ...args },
    inv(),
    context,
  );
  if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
  return out.result.matches.map((match) => match.path);
}

async function findPaths(args: object): Promise<string[]> {
  const out = await callOperation('find', args, inv(), ctx());
  if (!out.ok) throw new Error(`${out.error.code}: ${out.error.message}`);
  return out.result.paths;
}

describe('path filters', () => {
  it('reads a glob as a glob and other text as a substring', async () => {
    expect(await grepPaths({ include: '*.ts' })).toEqual([
      'top.ts',
      'src/app.ts',
    ]);
    expect(await grepPaths({ include: '*.{ts,tsx}' })).toEqual([
      'top.ts',
      'src/app.ts',
      'src/ui/card.tsx',
    ]);
    expect(await grepPaths({ include: 'src/**/*.ts' })).toEqual(['src/app.ts']);
    expect(await grepPaths({ include: 'ui/*' })).toEqual([
      'src/ui/card.css',
      'src/ui/card.tsx',
    ]);
    expect(await grepPaths({ include: '.ts' })).toEqual([
      'top.ts',
      'src/app.ts',
      'src/ui/card.tsx',
    ]);
    // A glob is matched below the root too, however the root is spelled.
    expect(await grepPaths({ root: 'src/', include: 'src/*.ts' })).toEqual([
      'src/app.ts',
    ]);
  });

  it('gives find the same filter, on the name or on a path', async () => {
    expect(await findPaths({ nameContains: '*.ts' })).toEqual([
      'top.ts',
      'src/app.ts',
    ]);
    expect(await findPaths({ nameContains: 'card.' })).toEqual([
      'src/ui/card.css',
      'src/ui/card.tsx',
    ]);
    expect(await findPaths({ nameContains: 'src/**/card.*' })).toEqual([
      'src/ui/card.css',
      'src/ui/card.tsx',
    ]);
    expect(await findPaths({ nameContains: 'ui/card.tsx' })).toEqual([
      'src/ui/card.tsx',
    ]);
  });

  it('takes brackets literally, as route files are named', () => {
    const on = (filter: string, path: string) =>
      pathMatcher(filter, 'path')(path);
    expect(on('app/[id]/page.tsx', 'app/[id]/page.tsx')).toBe(true);
    expect(on('app/[id]/*.tsx', 'app/[id]/page.tsx')).toBe(true);
    expect(on('app/[id]/*.tsx', 'app/i/page.tsx')).toBe(false);
    // Nested and unclosed braces, and a bound on how many a filter expands to.
    expect(on('*.{c,h{,pp}}', 'a.hpp')).toBe(true);
    expect(on('*.{c,h{,pp}}', 'a.h')).toBe(true);
    expect(on('*{', 'a{')).toBe(true);
    expect(() => on('{a,b}'.repeat(30), 'abab')).toThrow(
      'expands to more than 256 patterns',
    );
  });
});

describe('the search root', () => {
  it('searches the file a root names', async () => {
    expect(await grepPaths({ root: 'src/app.ts' })).toEqual(['src/app.ts']);
    expect(await findPaths({ root: 'src/app.ts' })).toEqual(['src/app.ts']);
  });

  it('refuses a root that does not exist', async () => {
    await expect(grepPaths({ root: 'sorc' })).rejects.toThrow(
      'not_found: grep: no such file or directory: sorc',
    );
    await expect(findPaths({ root: 'sorc' })).rejects.toThrow(
      'not_found: find: no such file or directory: sorc',
    );
  });

  it('keeps the ignore rules above the root, unless the root is ignored', async () => {
    expect(await grepPaths({ root: 'pkg/a' })).toEqual(['pkg/a/main.js']);
    expect(await grepPaths({ root: 'pkg/a/dist' })).toEqual([
      'pkg/a/dist/main.js',
    ]);
  });
});

describe('an empty search', () => {
  it('says how many files it read, and when the filter matched none', async () => {
    const run = async (args: object) => {
      const out = await callOperation('grep', args, inv(), ctx());
      if (!out.ok) throw new Error(out.error.message);
      return out.result;
    };
    expect(await run({ pattern: 'absent' })).toMatchObject({
      searched: 6,
      truncated: false,
    });
    const none = await run({ pattern: 'needle', include: '*.py' });
    expect(none.searched).toBe(0);
    expect(none.notice).toBe('no file matches include "*.py"');
  });

  it('names a find filter that matched nothing', async () => {
    const out = await callOperation(
      'find',
      { nameContains: '*.py' },
      inv(),
      ctx(),
    );
    expect(out.ok && out.result.notice).toBe(
      'nothing under . matches nameContains "*.py"',
    );
  });
});

describe('grep lines', () => {
  it('ends a CRLF line before its carriage return', async () => {
    const context = ctx();
    context.env.fs.writeFile('win.txt', 'a needle\r\nb\r\n');
    const out = await callOperation(
      'grep',
      { pattern: 'needle$', include: 'win.txt' },
      inv(),
      context,
    );
    expect(out.ok && out.result.matches).toEqual([
      { path: 'win.txt', line: 1, text: 'a needle' },
    ]);
  });

  it('finds what a lookahead sees at the end of a line', async () => {
    expect(await grepPaths({ pattern: 'app(?!\\s)' })).toEqual(['src/app.ts']);
  });
});

describe('a long search', () => {
  it('lets the event loop run, and stops when the turn is cancelled', async () => {
    const abort = new AbortController();
    const context = ctx(abort.signal);
    let clock = 0;
    for (let i = 0; i < 200; i += 1) {
      context.env.fs.writeFile(`many/f${i}.txt`, 'x\n');
    }
    const read = context.env.fs.readFile.bind(context.env.fs);
    context.env.fs.readFile = (path: string) => {
      const until = performance.now() + 1;
      while (performance.now() < until) clock += 1;
      return read(path);
    };
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      if (ticks === 3) abort.abort();
    }, 1);
    try {
      await expect(grepPaths({ pattern: 'x' }, context)).rejects.toThrow(
        'aborted',
      );
    } finally {
      clearInterval(timer);
    }
    expect(clock).toBeGreaterThan(0);
  });
});
