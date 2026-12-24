// The reconciliation turns: a sweep only ever sees what changed while a turn
// was running, so the operator's own edits between turns are never journaled.
import { describe, expect, it } from 'vitest';
import { TurnJournal } from './turn-journal.js';

function recorded() {
  const calls: string[] = [];
  let current: () => number | undefined = () => undefined;
  const journal = new TurnJournal({
    reconcile: () => calls.push('sweep'),
    rebaseline: (turn) => calls.push(`baseline ${turn}`),
    setCurrentTurnSupplier: (supplier) => {
      current = supplier;
    },
  });
  return { journal, calls, turn: () => current() };
}

describe('TurnJournal', () => {
  it('takes a baseline when a turn starts and again when it settles', () => {
    const { journal, calls, turn } = recorded();
    expect(turn()).toBe(0);
    journal.started();
    expect(turn()).toBe(1);
    journal.toolEnded('edit');
    journal.settled(false);
    expect(calls).toEqual(['baseline 1', 'baseline 1']);
  });

  it('sweeps a turn that used the shell before the next baseline', () => {
    const { journal, calls } = recorded();
    journal.started();
    journal.toolEnded('bash');
    journal.settled(false);
    expect(calls).toEqual(['baseline 1', 'sweep', 'baseline 1']);
  });

  it('keeps the turn open while a queued run is already in flight', () => {
    const { journal, calls } = recorded();
    journal.started();
    journal.toolEnded('bash');
    journal.started();
    expect(calls).toEqual(['baseline 1', 'sweep', 'baseline 2']);
    journal.settled(true);
    journal.closing();
    expect(calls).toHaveLength(3);
  });

  it('takes a baseline before an idle close, never before an interrupted one', () => {
    const idle = recorded();
    idle.journal.started();
    idle.journal.settled(false);
    idle.journal.closing();
    expect(idle.calls).toEqual(['baseline 1', 'baseline 1', 'baseline 1']);
    const interrupted = recorded();
    interrupted.journal.started();
    interrupted.journal.closing();
    expect(interrupted.calls).toEqual(['baseline 1']);
  });

  it('survives a failing sweep and a boot without reconciliation', () => {
    const failing = new TurnJournal({
      reconcile: () => {
        throw new Error('unreadable');
      },
      rebaseline: () => {
        throw new Error('unreadable');
      },
    });
    failing.started();
    failing.toolEnded('bash');
    expect(() => failing.settled(false)).not.toThrow();
    expect(() => new TurnJournal({}).started()).not.toThrow();
  });
});
