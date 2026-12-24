// The TUI opens after the first walk of the workspace. Until then the main
// screen says what is going on; once the screen is up, nothing prints under it.
import { describe, expect, it } from 'vitest';
import type { LiveBootFlags } from '../../src/session/live-options.js';
import type { TuiRunDeps } from '../../src/tui/options.js';
import { runTuiCommand } from '../../src/tui/run.js';

describe('a slow start of the TUI', () => {
  it('hands the first boot a line for the main screen', async () => {
    const errors: string[] = [];
    let flags: LiveBootFlags | undefined;
    const deps: TuiRunDeps = {
      out: () => {},
      err: (line) => errors.push(line),
      createTerminal: () => {
        throw new Error('the screen must not open');
      },
      bootLane: async (_id, _seat, given) => {
        flags = given;
        given?.onSlowStart?.('reading');
        throw new Error('stop here');
      },
      colorLevel: 'none',
    };
    await runTuiCommand({}, deps);
    expect(flags?.onSlowStart).toBeTypeOf('function');
    expect(errors).toEqual(['reading', 'error: stop here']);
  });
});
