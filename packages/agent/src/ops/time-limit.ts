// A limit on work that nothing else can interrupt: a regular expression that
// backtracks holds the thread, so no timer and no abort signal runs until it
// is done, which can take longer than anyone waits.

import { createContext, Script } from 'node:vm';

let guard: { readonly context: { work?: () => void }; readonly call: Script };

/**
 * Runs `work` and returns true, or ends it after `limitMs` and returns false.
 * What it had done by then stays done. A call costs about 0.1 ms, so give it a
 * batch of work rather than one item.
 */
export function finishesWithin(limitMs: number, work: () => void): boolean {
  guard ??= {
    context: createContext({}),
    call: new Script('work()'),
  };
  guard.context.work = work;
  try {
    guard.call.runInContext(guard.context, { timeout: limitMs });
    return true;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return false;
    throw error;
  } finally {
    delete guard.context.work;
  }
}
