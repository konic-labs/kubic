// With no `[ui] theme`, the TUI asks the terminal for its background and
// takes the light palette on a light one. A theme somebody chose always wins.
import { createModels, fauxProvider } from '@kubic/agent/pi-boundary';
import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import {
  builtinThemePalette,
  createThemeFromPalette,
  type ThemeBuiltin,
  tuiTheme,
} from '@kubic/tui/theme';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { terminalRig } from '../../../../test/fake-terminal.js';
import { tempDir } from '../../../../test/temp-dir.js';
import { bootTuiLane } from '../../src/tui/boot.js';
import type { TuiRunDeps } from '../../src/tui/options.js';
import { runTuiCommand } from '../../src/tui/run.js';
import { waitFor } from '../fixtures/wait.js';

beforeEach(() => {
  vi.stubEnv('KUBIC_NO_NOTICE', '1');
  vi.stubEnv('TERM', 'xterm-256color');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const ASKS = '\x1b]11;?';
const LIGHT = '\x1b]11;rgb:fafa/fafa/f5f5\x07';
const DARK = '\x1b]11;rgb:1e1e/1e1e/2e2e\x07';
const END = '\x1b[?62;22c';

async function tui(
  extra: Partial<TuiRunDeps>,
  body: (fake: ReturnType<typeof terminalRig>) => Promise<void>,
): Promise<void> {
  const fake = terminalRig(120, 30);
  const faux = fauxProvider({ models: [{ id: 'lane', input: ['text'] }] });
  const registry = createModels();
  registry.setProvider(faux.provider);
  const exit = runTuiCommand(
    {},
    {
      out: () => {},
      createTerminal: () => fake.terminal,
      colorLevel: 'truecolor',
      bootLane: async (sessionId) =>
        await bootTuiLane(sessionId, {
          sessionsRoot: tempDir('auto-theme-'),
          models: registry,
          env: new FakeExecutionEnv({}),
          model: { provider: 'faux', id: 'lane' },
        }),
      ...extra,
    },
  );
  await waitFor(() => fake.writes.join('').includes('faux/lane'));
  await body(fake);
  fake.feed('\x03');
  fake.feed('\x03');
  expect((await exit).exitCode).toBe(0);
}

const accentOf = (name: ThemeBuiltin) =>
  createThemeFromPalette(builtinThemePalette(name), 'truecolor').accent('x');
const accent = () => tuiTheme().accent('x');
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const asked = (fake: ReturnType<typeof terminalRig>) =>
  fake.writes.join('').includes(ASKS);

describe('the theme follows the background of the terminal', () => {
  it('takes the light palette on a light one', async () => {
    expect(accentOf('light')).not.toBe(accentOf('dark'));
    await tui({}, async (fake) => {
      await waitFor(() => asked(fake));
      expect(accent()).toBe(accentOf('dark'));
      fake.feed(LIGHT);
      fake.feed(END);
      await waitFor(() => accent() === accentOf('light'));
      // The screen is drawn again in it.
      await waitFor(() =>
        fake.writes
          .slice(-3)
          .join('')
          .includes(accentOf('light').split('x')[0] as string),
      );
    });
  });

  it.each([
    ['a dark one', DARK + END],
    ['one that does not say', END],
  ])('stays dark on %s', async (_name, reply) => {
    await tui({ theme: 'auto' }, async (fake) => {
      await waitFor(() => asked(fake));
      fake.feed(reply);
      await settle();
      expect(accent()).toBe(accentOf('dark'));
    });
  });

  it('takes an answer that comes late', { timeout: 10_000 }, async () => {
    await tui({}, async (fake) => {
      await waitFor(() => asked(fake));
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      fake.feed(LIGHT);
      fake.feed(END);
      await waitFor(() => accent() === accentOf('light'));
    });
  });

  it('leaves a theme picked in the meantime alone', async () => {
    await tui({}, async (fake) => {
      await waitFor(() => asked(fake));
      for (const key of '/theme terminal') fake.feed(key);
      fake.feed('\r');
      await waitFor(() => accent() === accentOf('terminal'));
      fake.feed(LIGHT);
      fake.feed(END);
      await settle();
      expect(accent()).toBe(accentOf('terminal'));
    });
  });

  it.each([
    ['dark is configured', { theme: 'dark' }],
    ['default is configured', { theme: 'default' }],
    ['there are no colours', { colorLevel: 'none' as const }],
  ])('does not ask when %s', async (_name, extra) => {
    await tui(extra, async (fake) => {
      await settle();
      expect(asked(fake)).toBe(false);
    });
  });
});
