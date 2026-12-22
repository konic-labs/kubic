// Checks that work grows with its input and not with the square of it, on a
// fast machine, a slow one and one that is busy. A fixed limit in
// milliseconds cannot tell a slow machine from a slow algorithm; the growth
// from a quarter of the input to all of it can: about 4 times for linear work,
// 16 times for quadratic work.
import { expect } from 'vitest';

// Quadratic work on the sizes these tests use takes far longer than this.
const QUICK_MS = 100;
const MAX_GROWTH = 10;
const ATTEMPTS = 3;

function timed(work: () => void): number {
  const started = performance.now();
  work();
  return performance.now() - started;
}

/** Fails when `work(size)` grows much faster than `size` does. */
export function expectLinear(work: (size: number) => void, size: number): void {
  const measured: string[] = [];
  // A pause of the machine can stretch one measurement, never all of them.
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const whole = timed(() => work(size));
    if (whole <= QUICK_MS) return;
    const quarter = timed(() => work(Math.round(size / 4)));
    if (whole <= quarter * MAX_GROWTH) return;
    measured.push(`${Math.round(quarter)} ms to ${Math.round(whole)} ms`);
  }
  expect.fail(
    `four times the input took much more than four times as long: ${measured.join(', ')}`,
  );
}
