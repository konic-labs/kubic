// A cancel withdraws every prompt that still waited behind the running turn.
// None of them reached the model, so their text and images go back to the
// editor, and the footer says so.
import { fauxAssistantMessage } from '@kubic/agent/pi-boundary';
import { describe, expect, it } from 'vitest';
import { terminalRig } from '../../../../test/fake-terminal.js';
import { tempDir } from '../../../../test/temp-dir.js';
import type { LiveSession } from '../../src/session/live-types.js';
import { runTuiCommand } from '../../src/tui/run.js';
import { fauxLaneBoot, fauxModels } from '../fixtures/faux-lane.js';

const STEER = '\x1b\r';
const PASTED = Array.from({ length: 30 }, (_, i) => `row ${i}`).join('\n');

async function waitFor(condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition() && Date.now() - start < 10_000)
    await new Promise((resolve) => setTimeout(resolve, 2));
  expect(condition()).toBe(true);
}

function terminal() {
  const rig = terminalRig(100, 40, {});
  const text = (): string => rig.writes.join('');
  return {
    ...rig,
    text,
    type: (line: string, key = '\r') => {
      for (const ch of line) rig.feed(ch);
      rig.feed(key);
    },
  };
}

describe('the queue of a cancelled turn', () => {
  it('comes back to the editor in order, before the draft, and can be sent', async () => {
    const root = tempDir('tui-queue-');
    const lines: string[] = [];
    const fake = terminal();
    let release: () => void = () => {};
    const gated = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen: string[] = [];
    const { models, calls } = fauxModels([
      async () => {
        await gated;
        return fauxAssistantMessage('never delivered');
      },
      (context) => {
        seen.push(JSON.stringify(context.messages.at(-1)));
        return fauxAssistantMessage('second answer');
      },
    ]);
    const exit = runTuiCommand(
      {},
      {
        out: (line: string) => lines.push(line),
        createTerminal: () => fake.terminal,
        colorLevel: 'none',
        bootLane: fauxLaneBoot(root, models),
      },
    );
    await waitFor(() => fake.counts.started === 1);
    fake.type('first prompt');
    await waitFor(() => fake.text().includes('first prompt'));
    fake.type('then run the tests');
    await waitFor(() => fake.text().includes('queued: then run the tests'));
    fake.type('use pnpm', STEER);
    await waitFor(() => calls() === 1);
    // A draft with a pasted block, which the editor shows as a marker.
    for (const ch of 'and read ') fake.feed(ch);
    fake.feed(`\x1b[200~${PASTED}\x1b[201~`);
    await waitFor(() => fake.text().includes('[paste #1 +30 lines]'));
    fake.feed('\x1b');
    await waitFor(() => fake.text().includes('cancelling'));
    release();
    await waitFor(() =>
      fake
        .text()
        .includes('cancelled · 2 queued prompts are back in the editor'),
    );
    expect(calls()).toBe(1);

    fake.feed('\r');
    await waitFor(() => fake.text().includes('second answer'));
    expect(seen[0]).toContain(
      JSON.stringify(
        `then run the tests\n\nuse pnpm\n\nand read ${PASTED}`,
      ).slice(1, -1),
    );
    fake.feed('\x03');
    fake.feed('\x03');
    expect((await exit).exitCode).toBe(0);
    // One turn ran before the cancel, so one receipt says so.
    expect(lines.join('\n').match(/turn cancelled/g)).toHaveLength(1);
  });

  it('gives back a skill command as typed, and arms its images again', async () => {
    const fake = terminal();
    const sent: Array<{ prompt: string; images: number }> = [];
    let cancel: () => void = () => {};
    const cancelled = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const loop = {
      runTurn: async (
        prompt: string,
        opts: {
          images?: readonly unknown[];
          onSubmitted?: (id: string, admitted: string) => void;
        },
      ) => {
        sent.push({ prompt, images: opts.images?.length ?? 0 });
        const id = `sub-${sent.length}`;
        if (sent.length > 2) return { kind: 'completed', submissionId: id };
        opts.onSubmitted?.(id, sent.length === 1 ? 'placed' : 'queued');
        await cancelled;
        return { kind: 'aborted', submissionId: id };
      },
      supportsImages: async () => true,
      subscribe: async (sink: (event: unknown) => void) => {
        sink({ type: 'run-start', inputs: ['sub-1'] });
        return async () => {};
      },
      entries: async () => [],
      abort: async () => {
        cancel();
        return ['sub-2'];
      },
      forgetKills: () => {},
      killsKey: 'conversation',
      kills: { track: () => {}, drain: () => [] },
      context: { signal: new AbortController().signal },
    };
    const exit = runTuiCommand(
      {},
      {
        out: () => {},
        createTerminal: () => fake.terminal,
        colorLevel: 'none',
        bootLane: async () =>
          ({
            sessionId: 's1',
            model: 'faux/test',
            loop,
            skillInvocation: {
              skills: [{ name: 'review', description: 'Reviews' }],
              invoke: (_name: string, extra?: string) => `Skill body. ${extra}`,
            },
          }) as unknown as LiveSession,
      },
    );
    await waitFor(() => fake.counts.started === 1);
    fake.type('first prompt');
    await waitFor(() => sent.length === 1);
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    fake.feed(`\x1b]1337;File=name=YS5wbmc=;inline=1:${png}\x07`);
    await waitFor(() => fake.text().includes('image attached'));
    fake.type('/skill:review the parser');
    await waitFor(() => sent.length === 2);
    expect(sent[1]).toEqual({ prompt: 'Skill body. the parser', images: 1 });
    fake.feed('\x1b');
    await waitFor(() =>
      fake
        .text()
        .includes('cancelled · the queued prompt is back in the editor'),
    );
    await waitFor(() => fake.text().includes('/skill:review the parser'));
    fake.feed('\r');
    await waitFor(() => sent.length === 3);
    expect(sent[2]).toEqual(sent[1]);
    fake.feed('\x03');
    fake.feed('\x03');
    expect((await exit).exitCode).toBe(0);
  });
});
