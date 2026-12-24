// The context gauge's reading. Every commit can change what the next request
// carries (a response, a tool result, a prompt, a compaction summary), so the
// root asks for a fresh measure after each one, at boot and after a session
// switch. The gauge then moves while a turn runs instead of waiting for the
// next response to report its usage.
import type { KubicLaneEvent } from '@kubic/agent/lane/events';

/**
 * The lane events that commit something the next request carries: a response,
 * a tool result, a prompt, a compaction summary.
 */
export const CONTEXT_COMMITS: ReadonlySet<KubicLaneEvent['type']> = new Set([
  'usage',
  'tool-end',
  'entry',
  'snapshot',
  'compaction',
]);

export interface ContextMeterOptions<Reading> {
  // One measure. `undefined` means there is nothing to show (no live lane, or
  // the session it measured is no longer the one on screen).
  readonly read: () => Promise<Reading | undefined>;
  readonly apply: (reading: Reading) => void;
}

// One read runs at a time: the requests that land while it is in flight fold
// into one more read after it, so a burst of tool results costs two reads,
// not one per result. A failed read keeps the last reading; the next commit
// asks again.
export class ContextMeter<Reading = number> {
  private readonly read: ContextMeterOptions<Reading>['read'];
  private readonly apply: ContextMeterOptions<Reading>['apply'];
  private running: Promise<void> | undefined;
  private stale = false;

  constructor(options: ContextMeterOptions<Reading>) {
    this.read = options.read;
    this.apply = options.apply;
  }

  // Resolves once a read that started after this request has landed. It
  // never rejects, so callers may drop the promise.
  request(): Promise<void> {
    this.stale = true;
    this.running ??= this.drain();
    return this.running;
  }

  private async drain(): Promise<void> {
    while (this.stale) {
      this.stale = false;
      try {
        const reading = await this.read();
        if (reading !== undefined) this.apply(reading);
      } catch {
        // A storage closing under a quit, or a torn entry: keep the reading.
      }
    }
    this.running = undefined;
  }
}
