// A slash command is not a prompt: it runs, and leaves no prompt row behind.

import { describe, expect, it } from 'vitest';
import { terminalRig } from '../../../../test/fake-terminal.js';
import { tempDir } from '../../../../test/temp-dir.js';
import { runTuiCommand } from '../../src/tui/run.js';
import { fauxLaneBoot, fauxModels } from '../fixtures/faux-lane.js';

describe('slash commands in the transcript', () => {
  it('leaves no prompt row for a command, and one for a prompt', async () => {
    const fake = terminalRig(100, 30);
    const { models } = fauxModels(['hello back']);
    const pending = runTuiCommand(
      {},
      {
        out: () => {},
        createTerminal: () => fake.terminal,
        colorLevel: 'none',
        bootLane: fauxLaneBoot(tempDir('kubic-tui-echo-'), models),
      },
    );
    const waitFor = async (text: string): Promise<void> => {
      const end = Date.now() + 5000;
      while (!fake.frame.includes(text) && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      expect(fake.frame).toContain(text);
    };
    const enter = (line: string): void => {
      for (const ch of line) fake.feed(ch);
      fake.feed('\r');
    };
    await waitFor('ready');
    enter('say hello');
    await waitFor('hello back');
    for (const [command, shows] of [
      ['/tree', 'Session tree'],
      ['/session', 'session'],
      ['/model', 'model'],
    ] as const) {
      enter(command);
      await waitFor(shows);
      fake.feed('\u001b');
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(fake.frame, command).not.toContain(`▌ ${command}`);
      expect(fake.frame, command).toContain('▌ say hello');
    }
    fake.feed('\x03');
    fake.feed('\x03');
    expect((await pending).exitCode).toBe(0);
  });
});
