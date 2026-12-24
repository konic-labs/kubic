/** Runs steps one after another, in the order they were asked for. */
export class InOrder {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(step: () => Promise<T>): Promise<T> {
    const next = this.last.then(step);
    // One that fails fails for its own caller only.
    this.last = next.catch(() => undefined);
    return next;
  }
}
