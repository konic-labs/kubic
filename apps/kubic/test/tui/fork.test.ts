// `/fork <entry>` copies the live session into a NEW session at the entry and
// switches the TUI to it; `/tree` branches the session in place (a pi-durable
// fork of the lane inside the same storage). Either way the next prompt
// continues from the chosen point and the abandoned path stays whole. Faux
// provider, the real boot path; temp dirs cleaned up in afterEach.
import { readdirSync } from 'node:fs';
import {
  attachSession,
  openSessionStore,
} from '@kubic/agent/lane/session-store';
import { readSessionEntries } from '@kubic/agent/lane/transcript';
import {
  BACKGROUND_CONTEXT,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from '@kubic/agent/pi-boundary';
import { bootFauxLane } from '@kubic/agent/test-support/lane-harness';
import { NodeExecutionEnv } from '@kubic/exec/env';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import { describe, expect, it } from 'vitest';
import { terminalRig } from '../../../../test/fake-terminal.js';
import { tempDir } from '../../../../test/temp-dir.js';
import { bootLiveSession } from '../../src/session/live.js';
import type { TuiRunDeps } from '../../src/tui/options.js';
import { runTuiCommand } from '../../src/tui/run.js';

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 5000 && !condition(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(condition()).toBe(true);
}

const csi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
const plain = (text: string): string => text.replace(csi, '');

function textOf(entry: { model?: unknown }): string {
  const content = (entry.model as Array<{ content?: unknown }> | undefined)?.[0]
    ?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((part) => (part as { text?: string }).text ?? '')
      .join('');
  return '';
}

async function transcriptOf(root: string, id: string): Promise<string[]> {
  const store = openSessionStore(root, createNodeFileBridge(root));
  const handle = await attachSession(store, id, BACKGROUND_CONTEXT);
  try {
    return (await readSessionEntries(handle.storage, BACKGROUND_CONTEXT))
      .map(textOf)
      .filter((text) => text !== '');
  } finally {
    await handle.release(BACKGROUND_CONTEXT);
  }
}

/** A released two-turn session: first → one, second → two. */
async function twoTurnSource(root: string, workspace: string) {
  const lane = await bootFauxLane({
    storage: 'jsonl',
    root,
    cwd: workspace,
    responses: [fauxAssistantMessage('one'), fauxAssistantMessage('two')],
  });
  await lane.run('first');
  await lane.run('second');
  const entries = await readSessionEntries(
    lane.session.storage,
    BACKGROUND_CONTEXT,
  );
  const answerOne = entries.find((entry) => textOf(entry) === 'one');
  await lane.cleanup();
  return { id: lane.sessionId, answerOneId: Number(answerOne?.id) };
}

function openTui(
  sessionsRoot: string,
  workspace: string,
  session: string,
  responses: string[],
) {
  const models = createModels();
  const faux = fauxProvider();
  faux.setResponses(responses.map((text) => fauxAssistantMessage(text)));
  models.setProvider(faux.provider);
  const bootLane: TuiRunDeps['bootLane'] = async (sid, answer) =>
    bootLiveSession(sid, {
      sessionsRoot,
      models,
      env: new NodeExecutionEnv(workspace),
      ...(answer === undefined ? {} : { answer }),
    });
  const fake = terminalRig(140, 30);
  const exit = runTuiCommand(
    { session },
    {
      out: () => undefined,
      createTerminal: () => fake.terminal,
      colorLevel: 'none',
      bootLane,
    },
  );
  const type = (text: string): void => {
    for (const ch of text) fake.feed(ch);
    fake.feed('\r');
  };
  return { fake, exit, type };
}

function sessionDirs(root: string): string[] {
  return readdirSync(root).filter((entry) => !entry.startsWith('.'));
}

describe('/fork and /tree in the TUI', () => {
  it('/fork <entry> switches to a new session; the next prompt continues from the fork', {
    timeout: 30000,
  }, async () => {
    const sessionsRoot = tempDir('tui-fork-sessions-');
    const workspace = tempDir('tui-fork-ws-');
    const source = await twoTurnSource(sessionsRoot, workspace);
    const tui = openTui(sessionsRoot, workspace, source.id, ['three']);
    await waitFor(() => tui.fake.counts.started === 1);
    tui.type(`/fork ${source.answerOneId}`);
    await waitFor(() =>
      plain(tui.fake.frame).includes(`from ${source.id} at #`),
    );
    tui.type('third');
    await waitFor(() => plain(tui.fake.frame).includes('three'));
    tui.fake.feed('\x04');
    expect((await tui.exit).exitCode).toBe(0);

    const [forkId] = sessionDirs(sessionsRoot).filter((id) => id !== source.id);
    expect(forkId).toBeDefined();
    const fork = await transcriptOf(sessionsRoot, forkId as string);
    expect(fork).toEqual(['first', 'one', 'third', 'three']);
    // The abandoned path is still in the original session.
    expect(await transcriptOf(sessionsRoot, source.id)).toEqual([
      'first',
      'one',
      'second',
      'two',
    ]);
  });

  it('/fork refuses an entry id past the exact integer range', {
    timeout: 30000,
  }, async () => {
    const sessionsRoot = tempDir('tui-fork-unsafe-sessions-');
    const workspace = tempDir('tui-fork-unsafe-ws-');
    const source = await twoTurnSource(sessionsRoot, workspace);
    const tui = openTui(sessionsRoot, workspace, source.id, []);
    await waitFor(() => tui.fake.counts.started === 1);
    const before = sessionDirs(sessionsRoot).length;
    tui.type('/fork 9007199254740993');
    await waitFor(() => plain(tui.fake.frame).includes('usage: /fork <entry>'));
    expect(sessionDirs(sessionsRoot)).toHaveLength(before);
    // The refused draft stays in the editor: clear it, then exit.
    tui.fake.feed('\x03');
    tui.fake.feed('\x04');
    expect((await tui.exit).exitCode).toBe(0);
  });

  it('/tree branches the session in place before the picked prompt, and shows both branches', {
    timeout: 30000,
  }, async () => {
    const sessionsRoot = tempDir('tui-tree-sessions-');
    const workspace = tempDir('tui-tree-ws-');
    const source = await twoTurnSource(sessionsRoot, workspace);
    const tui = openTui(sessionsRoot, workspace, source.id, ['retried']);
    await waitFor(() => tui.fake.counts.started === 1);
    tui.type('/tree');
    // The tree opens on the current entry, the reply `two`; Up reaches the
    // prompt before it.
    await waitFor(() => plain(tui.fake.frame).includes('4 of 4'));
    expect(plain(tui.fake.frame)).toContain('Session tree');
    tui.fake.feed('\x1b[A');
    await waitFor(() => plain(tui.fake.frame).includes('3 of 4'));
    tui.fake.feed('\r');
    await waitFor(() =>
      plain(tui.fake.frame).includes('edit the prompt and press enter'),
    );
    // The editor holds the picked prompt: Enter resubmits it on the branch.
    tui.fake.feed('\r');
    await waitFor(() => plain(tui.fake.frame).includes('retried'));
    // Both branches hang off `one`, the current one first.
    tui.type('/tree');
    await waitFor(() => plain(tui.fake.frame).includes('└⊟ user: second'));
    expect(plain(tui.fake.frame)).toContain('├⊟ • user: second');
    tui.fake.feed('\x1b');
    tui.fake.feed('\x04');
    expect((await tui.exit).exitCode).toBe(0);

    // No new session: the branch lives in this one, which now runs it.
    expect(sessionDirs(sessionsRoot)).toEqual([source.id]);
    expect(await transcriptOf(sessionsRoot, source.id)).toEqual([
      'first',
      'one',
      'second',
      'retried',
    ]);
  });
});
