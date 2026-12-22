// A settled turn's receipt: one line for a turn that changed nothing, else
// its files with bars, its checks, and what `/undo` cannot restore.
import { createUiTheme } from '@kubic/core/ui/style';
import { DARK_PALETTE } from '@kubic/core/ui/tokens';
import { describe, expect, it } from 'vitest';
import type { TurnReceipt } from './transcript-entry.js';
import { visibleWidth } from './tui-boundary.js';
import { renderReceipt } from './turn-receipt.js';

const ui = createUiTheme(DARK_PALETTE, 'none');
const base: TurnReceipt = {
  outcome: 'completed',
  elapsedMs: 41_000,
  tools: 9,
  files: 0,
  costUsd: 0.021,
  diffKey: '^O',
};
const draw = (receipt: Partial<TurnReceipt>, width = 100): string[] =>
  renderReceipt(ui, { ...base, ...receipt }, width);

describe('a turn receipt', () => {
  it('is one line for a turn that changed no file', () => {
    expect(draw({ elapsedMs: 18_400, tools: 4, costUsd: 0.031 })).toEqual([
      '  ✓ turn 18.4s · 4 tools · $0.031',
    ]);
    expect(draw({ tools: 1, costUsd: 0 })).toEqual([
      '  ✓ turn 41.0s · 1 tool · $0.00',
    ]);
    // Money spent never reads as nothing.
    expect(draw({ costUsd: 0.0004 })[0]).toMatch(/ · \$0\.0004$/);
  });

  it('names each file with the size of its change', () => {
    const rows = draw({
      files: 3,
      changes: [
        { path: 'src/tags.js', added: 5, removed: 12 },
        { path: 'src/tags.test.js', added: 8, removed: 0, state: 'new' },
        { path: 'old.js', added: 0, removed: 3, state: 'deleted' },
      ],
      checks: [
        { command: 'npm test', result: 'passed', durationMs: 3100 },
        { command: 'npm run lint', result: 'failed', durationMs: 1400 },
      ],
      unrestorable: ['dist/a.js', 'dist/sub/b.js'],
    });
    const right = '^O review diff   /undo revert ';
    const left = '  ✓ 3 files changed  in 41.0s · 9 tools · $0.021';
    expect(rows[0]).toBe(
      `${left}${' '.repeat(100 - visibleWidth(left) - visibleWidth(right))}${right}`,
    );
    expect(rows.slice(1)).toEqual([
      `  │ src/tags.js        +5 −12   ${'█'.repeat(17)}`,
      `  │ src/tags.test.js   +8       ${'█'.repeat(8)}   new`,
      `  │ old.js             −3       ${'█'.repeat(3)}   deleted`,
      '  └ ✓ npm test 3.1s     ✕ npm run lint 1.4s     ▲ /undo cannot restore 2 files: dist/',
    ]);
  });

  it('draws the bars to one scale and keeps the smallest visible', () => {
    const rows = draw({
      files: 2,
      changes: [
        { path: 'big.js', added: 2400, removed: 0 },
        { path: 'small.js', added: 1, removed: 0 },
      ],
    });
    expect(rows[1]).toContain(` ${'█'.repeat(24)}`);
    expect(rows[2]).toMatch(/\+1 {6}█$/);
    expect(rows.at(-1)).toMatch(/^ {2}└ small\.js/);
  });

  it('caps the list and says how many files more', () => {
    const changes = Array.from({ length: 9 }, (_, at) => ({
      path: `f${at}.js`,
      added: 1,
      removed: 0,
    }));
    const rows = draw({ files: 9, changes });
    expect(rows).toHaveLength(8);
    expect(rows.at(-1)).toBe('  └ +3 more files');
  });

  it('says when a check is out of date or its result is not known', () => {
    const changes = [{ path: 'a.js' }];
    const last = (check: object): string =>
      draw({
        files: 1,
        changes,
        checks: [{ command: 'npm test', result: 'passed', ...check }],
      }).at(-1) ?? '';
    expect(last({ stale: true })).toBe(
      '  └ ○ npm test ran before the last change',
    );
    expect(last({ result: 'unknown' })).toBe(
      '  └ ○ npm test ran, result unknown',
    );
  });

  it('keeps a failed and a cancelled turn’s own words', () => {
    expect(draw({ outcome: 'failed', detail: 'provider exploded' })).toEqual([
      '  ✕ turn failed · 41.0s · provider exploded',
    ]);
    expect(
      draw({
        outcome: 'cancelled',
        files: 1,
        changes: [{ path: 'a.js', added: 1, removed: 1 }],
      }),
    ).toEqual(['  ○ turn cancelled · 41.0s', '  └ a.js   +1 −1   ██']);
  });

  it('fits a narrow frame: the keys go, and a long path keeps its end', () => {
    const rows = draw(
      {
        files: 1,
        changes: [
          {
            path: 'packages/tui/src/a/very/long/path/to/file.ts',
            added: 3,
            removed: 0,
          },
        ],
      },
      50,
    );
    expect(rows[0]).toBe('  ✓ 1 file changed  in 41.0s · 9 tools · $0.021');
    expect(rows[1]).toMatch(/^ {2}└ ….*to\/file\.ts {3}\+3/);
    for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(50);
  });
});
