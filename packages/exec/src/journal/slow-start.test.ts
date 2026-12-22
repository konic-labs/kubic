// A start that reads a large folder says so, once.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { beginReconciliation } from './reconcile.js';
import { FileJournalStore } from './store.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function start(stepMs: number) {
  const root = tempDir('slow-start-');
  mkdirSync(join(root, 'src'));
  for (let i = 0; i < 20; i++) writeFileSync(join(root, `src/${i}.txt`), 'x');
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => {
    now += stepMs;
    return now;
  });
  const onSlowStart = vi.fn();
  const run = beginReconciliation({
    store: new FileJournalStore(tempDir('slow-start-journal-')),
    root,
    runId: 'r1',
    sessionId: 's1',
    onSlowStart,
  });
  return { run, onSlowStart };
}

describe('the first walk of a session', () => {
  it('reports once when it takes more than a second', () => {
    const { run, onSlowStart } = start(200);
    expect(onSlowStart).toHaveBeenCalledTimes(1);
    // The walks of later turns run while the screen is up.
    run.sweep();
    run.rebaseline(1);
    expect(onSlowStart).toHaveBeenCalledTimes(1);
  });

  it('says nothing when it is quick', () => {
    expect(start(1).onSlowStart).not.toHaveBeenCalled();
  });
});
