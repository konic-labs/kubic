// Shared .gitignore-subset matcher. The journal baseline
// and the find/grep walk both call `isIgnored`, so these pin the semantics
// they share, plus the adversarial-pattern bound (a wildcard-heavy
// .gitignore must not cost exponential time).
import { describe, expect, it } from 'vitest';
import { compileGlob, isIgnored, parseIgnoreFile } from './ignore.js';

function ignored(pattern: string, path: string, isDir = false): boolean {
  return isIgnored(parseIgnoreFile(pattern), path, isDir);
}

describe('gitignore-subset matcher', () => {
  it('matches *, ?, ** and negation with last-match-wins', () => {
    expect(ignored('*.log\n', 'a.log')).toBe(true);
    expect(ignored('*.log\n', 'sub/a.log')).toBe(true);
    expect(ignored('*.log\n', 'a.txt')).toBe(false);
    expect(ignored('a?c.txt\n', 'abc.txt')).toBe(true);
    expect(ignored('helper?.txt\n', 'sub/helper1.txt')).toBe(true);
    expect(ignored('*.log\n!keep.log\n', 'keep.log')).toBe(false);
    expect(ignored('!keep.log\n*.log\n', 'keep.log')).toBe(true);
  });

  it('treats a leading **/ as zero or more directories', () => {
    expect(ignored('**/foo.txt\n', 'foo.txt')).toBe(true);
    expect(ignored('**/foo.txt\n', 'a/foo.txt')).toBe(true);
    expect(ignored('**/foo.txt\n', 'a/b/foo.txt')).toBe(true);
    expect(ignored('**/foo.txt\n', 'a/foo.txt.bak')).toBe(false);
  });

  it('treats a mid-pattern /**/ as zero or more directories', () => {
    expect(ignored('a/**/b.txt\n', 'a/b.txt')).toBe(true);
    expect(ignored('a/**/b.txt\n', 'a/x/y/b.txt')).toBe(true);
    expect(ignored('a/**/b.txt\n', 'a/xb.txt')).toBe(false);
    expect(ignored('a/**/b.txt\n', 'c/a/b.txt')).toBe(false);
  });

  it('applies a dirOnly rule to directories, never to a file of the same name', () => {
    expect(ignored('build/\n', 'build', true)).toBe(true);
    expect(ignored('build/\n', 'build', false)).toBe(false);
    expect(ignored('build/\n', 'sub/build', true)).toBe(true);
    expect(ignored('build/\n', 'sub/build', false)).toBe(false);
    // A path INSIDE an ignored directory is ignored by its ancestor, which
    // is a directory by construction — the file's own isDir does not matter.
    expect(ignored('build/\n', 'build/out.js', false)).toBe(true);
    expect(ignored('build/\n', 'sub/build/out.js', false)).toBe(true);
  });

  // A glob dir rule matches directories by
  // its compiled glob, per segment — `*.egg-info/` must hide the whole
  // subtree, not hash it on every boot and sweep.
  it('matches a glob dir rule against each directory segment', () => {
    expect(ignored('*.egg-info/\n', 'pkg.egg-info', true)).toBe(true);
    expect(ignored('*.egg-info/\n', 'pkg.egg-info/PKG-INFO')).toBe(true);
    expect(ignored('*.egg-info/\n', 'sub/pkg.egg-info/PKG-INFO')).toBe(true);
    expect(ignored('*.egg-info/\n', 'pkg.egg-info.txt')).toBe(false);
    expect(ignored('.venv*/\n', '.venv/bin/python')).toBe(true);
  });

  it('keeps anchored and bare-name rules distinct', () => {
    expect(ignored('/only-root.txt\n', 'only-root.txt')).toBe(true);
    expect(ignored('/only-root.txt\n', 'sub/only-root.txt')).toBe(false);
    expect(ignored('sub/only-root.txt\n', 'sub/only-root.txt')).toBe(true);
    expect(ignored('sub/only-root.txt\n', 'other/sub/only-root.txt')).toBe(
      false,
    );
    expect(ignored('only-root.txt\n', 'sub/only-root.txt')).toBe(true);
  });

  it('agrees with the plain definition of the subset on any pattern', () => {
    // The definition, by recursion: slow, and short enough to read.
    const matches = (glob: string, text: string, i = 0, j = 0): boolean => {
      if (i === glob.length) return j === text.length;
      const rest = (from: number, at: number) => matches(glob, text, from, at);
      const later = Array.from(
        { length: text.length - j + 1 },
        (_, k) => j + k,
      );
      if (glob.startsWith('**/', i) && (i === 0 || glob[i - 1] === '/')) {
        return later.some(
          (at) => (at === j || text[at - 1] === '/') && rest(i + 3, at),
        );
      }
      if (glob.startsWith('**', i)) return later.some((at) => rest(i + 2, at));
      if (glob[i] === '*') {
        return later.some(
          (at) => !text.slice(j, at).includes('/') && rest(i + 1, at),
        );
      }
      if (j === text.length) return false;
      const hit = glob[i] === '?' ? text[j] !== '/' : glob[i] === text[j];
      return hit && rest(i + 1, j + 1);
    };
    // A fixed sequence, so a failure repeats.
    let seed = 7;
    const pick = (from: readonly string[], most: number): string => {
      let out = '';
      seed = (seed * 48271) % 2147483647;
      for (let left = seed % (most + 1); left > 0; left -= 1) {
        seed = (seed * 48271) % 2147483647;
        out += from[seed % from.length];
      }
      return out;
    };
    let hits = 0;
    for (let round = 0; round < 30_000; round += 1) {
      const glob = pick(['a', 'b', '/', '*', '**', '**/', '?', '.'], 6);
      const text = pick(['a', 'b', '/', '.', 'ab', 'a/'], 6);
      const expected = matches(glob, text);
      if (expected) hits += 1;
      if (compileGlob(glob)(text) !== expected) {
        expect.fail(`${glob} on ${text}: expected ${expected}`);
      }
    }
    expect(hits).toBeGreaterThan(1000);
  });

  it('matches a wildcard-heavy pattern without regex backtracking', () => {
    // `*a*a*a*a*a*a` against 'a'*80+'c': a backtracking regex explores the
    // nested `[^/]*` runs exponentially (seconds for this input, minutes for
    // a handful more a's). The linear matcher answers in microseconds; the
    // ceiling is a complexity bound, not a benchmark.
    const rules = parseIgnoreFile('*a*a*a*a*a*a\n');
    const name = `${'a'.repeat(80)}c`;
    const start = performance.now();
    expect(isIgnored(rules, name, false)).toBe(false);
    expect(performance.now() - start).toBeLessThan(250);
  });
});
