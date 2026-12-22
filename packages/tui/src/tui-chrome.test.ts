// The app's chrome: the header facts, the status
// line's state word and journal count, and the key-hint row per context.
// Headless renders of the real app at colour depth none.
import { describe, expect, it } from 'vitest';
import { createTuiApp, type TuiAppSeed } from './tui-app.js';

const seed = (over: Partial<TuiAppSeed> = {}) =>
  createTuiApp({
    sessionId: '01a1c0de-7a6b-4c1e-9f00-3d2a5e9cb6b8',
    model: 'faux/m',
    approvalsSkipped: false,
    ...over,
  });

const promptEntry = (id: string, seq: number, text: string) => ({
  id,
  seq,
  type: 'message' as const,
  message: { role: 'user', content: [{ type: 'text', text }] },
});

describe('header facts', () => {
  it('names the session by its short id, then by its first committed prompt', () => {
    const app = seed();
    expect(app.render(120)[0]).toContain('session 01a1…b6b8 │ approvals on');
    app.applyLaneEntries([
      promptEntry('u1', 1, 'run npm test and fix the failing test'),
    ]);
    expect(app.render(120)[0]).toContain(
      'session run npm test and fix th… │ approvals on',
    );
    // Later prompts never rename the session.
    app.applyLaneEntries([
      promptEntry('u1', 1, 'run npm test and fix the failing test'),
      promptEntry('u2', 2, 'now something else'),
    ]);
    expect(app.render(120)[0]).toContain('session run npm test and fix th…');
    // A new session starts from its own id again.
    app.resetSession({ sessionId: 'fresh-session-id-0001', model: 'faux/m' });
    expect(app.render(120)[0]).toContain('session fres…0001');
  });

  it('shows the workspace and the clock the composition root supplies', () => {
    const app = seed({
      workspace: { project: 'kubic-playground', branch: 'main', dirty: 2 },
      clock: () => '14:02',
    });
    expect(app.render(120)[0]).toMatch(
      /^ ■ KUBIC │ kubic-playground {2}⎇ main ●2 .* │ 14:02 $/,
    );
    app.setWorkspace({ project: 'kubic-playground', branch: 'fix', dirty: 0 });
    const header = app.render(120)[0] ?? '';
    expect(header).toContain('⎇ fix ');
    expect(header).not.toContain('●');
    // A directory name never reaches the terminal with its control bytes.
    app.setWorkspace({ project: 'evil\u001b[2Jdir', branch: 'main' });
    expect(app.render(120)[0]).not.toContain('\u001b[2J');
  });

  it('carries the lane notice in the welcome block, wrapped whole', () => {
    const notice =
      'Kubic runs in-process with your authority: no isolation (files, network, credentials); controls: approvals + journal';
    const app = seed({ laneNotice: () => notice });
    // It is the preflight's isolation row, wrapped under the value column.
    const narrow = app.render(60).join('\n').replace(/\s+/gu, ' ');
    expect(narrow).toContain('controls: approvals + journal');
  });
});

describe('status line state word', () => {
  const stateOf = (app: ReturnType<typeof seed>): string =>
    (app.render(100).at(-2) ?? '').trimEnd().split('  ').at(-1)?.trim() ?? '';

  it('reads ready, working, cancelling and error through a turn', () => {
    const app = seed();
    expect(stateOf(app)).toBe('ready');
    app.setBusy(true);
    expect(stateOf(app)).toBe('working');
    app.setCancelling(true);
    expect(stateOf(app)).toBe('cancelling…');
    app.setTurnOutcome('cancelled');
    app.setBusy(false);
    expect(stateOf(app)).toBe('ready');
    app.setBusy(true);
    app.setTurnOutcome('failed');
    app.setBusy(false);
    expect(stateOf(app)).toBe('error');
    // The next turn clears the error.
    app.setBusy(true);
    expect(stateOf(app)).toBe('working');
  });

  it('never marks an idle session as cancelling', () => {
    const app = seed();
    app.setCancelling(true);
    expect(stateOf(app)).toBe('ready');
  });

  it('reads needs approval while a request waits, and shows its keys', async () => {
    const app = seed();
    app.setBusy(true);
    const decision = app.requestApproval({
      key: 'bash:rm',
      capability: 'destructive-shell',
      toolName: 'bash',
      summary: 'rm -rf /tmp/x',
    });
    const rows = app.render(100);
    expect(rows.at(-2)?.endsWith(' needs approval ')).toBe(true);
    expect(rows.at(-1)).toMatch(/^ PgUp read transcript .*\^C \^C quit $/);
    expect(rows.join('\n')).toContain('◆ Waiting for you · 0:00');
    expect(rows.join('\n')).not.toContain('interrupt');
    app.handleInput('\x1b');
    await decision;
    expect(stateOf(app)).toBe('working');
  });

  it('counts the session journal', () => {
    const app = seed();
    const change = (path: string) => ({
      path,
      op: 'edit' as const,
      toolCallId: 'tc-1',
      sessionId: 's',
      timestamp: 1,
      unattributed: false,
      reversible: true,
      before: 'a',
      after: 'b',
    });
    app.setJournalChanges([change('a.ts'), change('b.ts')]);
    expect(app.render(120).at(-2)).toContain('journal 2 changes');
    app.resetSession({ sessionId: 's2', model: 'faux/m' });
    expect(app.render(120).at(-2)).not.toContain('journal');
  });
});

describe('key-hint row', () => {
  it('switches between idle and working sets', () => {
    const app = seed();
    expect(app.render(100).at(-1)).toMatch(/^ ⏎ send {3}\^J newline/);
    expect(app.render(100).at(-1)?.endsWith(' ^C ^C quit ')).toBe(true);
    app.setBusy(true);
    expect(app.render(100).at(-1)).toMatch(/^ esc interrupt {3}⏎ queue/);
    expect(app.render(100).at(-1)?.endsWith(' ^C ^C quit ')).toBe(true);
  });

  it('names the file key only when @-mentions complete files', () => {
    expect(seed().render(100).at(-1)).not.toContain('@ file');
    expect(
      seed({ listFiles: () => [] })
        .render(100)
        .at(-1),
    ).toContain('@ file');
  });
});

describe('tool cards on the app', () => {
  const call = (id: string) => ({
    id: 'a1',
    seq: 1,
    type: 'message' as const,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id,
          name: 'bash',
          arguments: { command: 'rm -rf dist' },
        },
      ],
    },
  });
  const lanes = (status: 'running' | 'done', durationMs?: number) => ({
    session: { sessionId: 's', approvalsSkipped: false },
    lane: {
      status: 'running' as const,
      tools: [
        {
          toolCallId: 'tc1',
          toolName: 'bash',
          status,
          isError: false,
          ...(durationMs === undefined ? {} : { durationMs }),
        },
      ],
      queued: [],
      compacting: false,
    },
    approvals: [],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    connection: { status: 'connected' as const },
  });

  it('marks the held call by its id before the lane reports it running', async () => {
    const app = seed();
    app.setBusy(true);
    app.applyLaneEntries([call('tc1')]);
    const row = (): string =>
      app.transcript.render(100).find((line) => line.includes('bash')) ?? '';
    expect(row()).toMatch(/○ bash .*queued $/);
    const decision = app.requestApproval({
      key: 'bash:rm',
      capability: 'destructive-shell',
      toolName: 'bash',
      toolCallId: 'tc1',
      summary: 'rm -rf dist',
    });
    expect(row()).toMatch(/◆ bash .*waiting for you $/);
    app.handleInput('\x1b');
    await decision;
    expect(row()).toMatch(/○ bash .*queued $/);
    // Its turn ended with no result: it runs no more.
    app.setBusy(false);
    expect(row()).toMatch(/○ bash .*not finished $/);
  });

  it('marks the call an approval holds, then shows its duration', async () => {
    const app = seed();
    app.applyLaneEntries([call('tc1')]);
    app.applyPresentation(lanes('running'));
    expect(app.transcript.render(100).join('\n')).toMatch(
      /bash {2}rm -rf dist .*running/,
    );
    const decision = app.requestApproval({
      key: 'bash:rm',
      capability: 'destructive-shell',
      toolName: 'bash',
      summary: 'rm -rf dist',
    });
    expect(app.transcript.render(100).join('\n')).toContain('◆ bash');
    expect(app.transcript.render(100).join('\n')).toContain('waiting for you');
    app.handleInput('\x1b');
    await decision;
    app.applyLaneEntries([
      call('tc1'),
      {
        id: 'r1',
        seq: 2,
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [
            { type: 'text', text: '[bash exit 0 (bash)]\n(no output)' },
          ],
        },
      },
    ]);
    app.applyPresentation(lanes('done', 410));
    const doc = app.transcript.render(100).join('\n');
    expect(doc).toContain('✓ exit 0 · 410ms');
    expect(doc).not.toContain('waiting');
  });
});

describe('turn receipts and thinking time on the app', () => {
  const user = (id: string, seq: number, text: string) => ({
    id,
    seq,
    type: 'message' as const,
    message: { role: 'user', content: [{ type: 'text', text }] },
  });
  const answer = (
    id: string,
    seq: number,
    text: string,
    timestamp?: number,
  ) => ({
    id,
    seq,
    type: 'message' as const,
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Weigh it. Then act.' },
        { type: 'text', text },
      ],
      ...(timestamp === undefined ? {} : { timestamp }),
    },
  });

  it('ends a turn with its receipt, before the next prompt', () => {
    const app = seed();
    app.setBusy(true);
    app.applyLaneEntries([user('u1', 1, 'first'), answer('a1', 2, 'one')]);
    app.setJournalChanges([
      {
        path: 'src/cart.js',
        op: 'edit',
        toolCallId: 'tc1',
        sessionId: 's',
        timestamp: Date.now(),
        unattributed: false,
        reversible: true,
        before: 'a\nqty = qty\nb',
        after: 'a\nqty += qty\nb',
      },
    ]);
    app.setTurnOutcome('completed', { startedAt: Date.now() - 1000 });
    app.setBusy(false);
    let doc = app.transcript.render(120).join('\n');
    expect(doc).toMatch(
      /✓ 1 file changed {2}in \d+\.\ds · \$0\.00 +\^O review diff {3}\/undo revert/,
    );
    expect(doc).toMatch(/└ src\/cart\.js {3}\+1 −1 {3}██/);
    // The next turn's prompt lands after the receipt; a late entry of the
    // settled turn would still sit above it.
    app.setBusy(true);
    app.applyLaneEntries([
      user('u1', 1, 'first'),
      answer('a1', 2, 'one'),
      user('u2', 3, 'second'),
    ]);
    doc = app.transcript.render(120).join('\n');
    expect(doc.indexOf('✓ 1 file')).toBeGreaterThan(doc.indexOf('one'));
    expect(doc.indexOf('✓ 1 file')).toBeLessThan(doc.indexOf('second'));
    app.setTurnOutcome('failed', { detail: 'provider exploded\nstack' });
    expect(app.transcript.render(120).join('\n')).toContain('✕ turn failed · ');
    expect(app.transcript.render(120).join('\n')).toContain(
      '· provider exploded',
    );
  });

  it('times thinking only for entries that arrive live', () => {
    const app = seed();
    // Loaded history (the first snapshot): no measured time.
    app.applyLaneEntries([answer('a0', 1, 'old', Date.now() - 5000)]);
    expect(app.transcript.render(100).join('\n')).toContain(
      '⋯ thinking — Weigh it.',
    );
    app.applyLaneEntries([
      answer('a0', 1, 'old', Date.now() - 5000),
      answer('a1', 2, 'new', Date.now() - 4100),
    ]);
    expect(app.transcript.render(100).join('\n')).toMatch(
      /⋯ thought for 4\.\ds — Weigh it\./,
    );
  });
});

describe('a silent provider', () => {
  it('is named on the working line from the boot’s own state', () => {
    let silentMs = 5_000;
    const app = seed({
      responseState: () => ({
        open: {
          provider: 'de\u001b[31mmo',
          silentMs,
          repeats: 0,
          repeatsAtMs: 60_000,
          endsAtMs: 300_000,
        },
        repeatAnswered: false,
      }),
    });
    app.setBusy(true);
    const screen = (): string => app.render(120).join('\n');
    expect(screen()).toContain('Working · 0:00');
    silentMs = 22_000;
    expect(screen()).toContain(
      '◆ Nothing from demo for 22s · 0:00 · asks again at 60s · esc stops',
    );
    app.setBusy(false);
    expect(screen()).not.toContain('Nothing from');
  });
});

describe('finished turns on the app', () => {
  const entry = (id: string, seq: number, message: object) => ({
    id,
    seq,
    type: 'message' as const,
    message: message as { role: string; content: unknown[] },
  });
  const say = (id: string, seq: number, text: string) =>
    entry(id, seq, { role: 'assistant', content: [{ type: 'text', text }] });
  const ask = (id: string, seq: number, text: string) =>
    entry(id, seq, { role: 'user', content: [{ type: 'text', text }] });
  const ran = (id: string, seq: number, command: string, output: string) => [
    entry(id, seq, {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: `c-${id}`,
          name: 'bash',
          arguments: { command },
        },
      ],
    }),
    entry(`${id}r`, seq + 1, {
      role: 'toolResult',
      toolCallId: `c-${id}`,
      toolName: 'bash',
      content: [{ type: 'text', text: output }],
    }),
  ];
  const ok = '[bash exit 0 (bash)]\n(no output)';
  const present = (id: string) => ({
    lane: {
      status: 'running',
      queued: [],
      tools: [
        {
          toolCallId: `c-${id}`,
          toolName: 'bash',
          status: 'ok',
          durationMs: 3100,
        },
      ],
    },
    usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 },
  });
  const change = (over: object) => ({
    path: 'src/cart.js',
    op: 'edit' as const,
    toolCallId: 'c',
    sessionId: 's',
    timestamp: Date.now(),
    unattributed: false,
    reversible: true,
    before: 'a\n',
    after: 'a\nb\n',
    ...over,
  });
  const text = (app: ReturnType<typeof seed>): string =>
    app.transcript.render(120).join('\n');

  it('folds a resumed session, and each turn once it is over', () => {
    const app = seed();
    const old = [
      ask('u1', 1, 'first'),
      ...ran('t1', 2, 'ls', ok),
      say('a1', 4, 'one'),
    ];
    app.applyLaneEntries(old);
    expect(text(app)).toContain('▸ 1 tool: bash');
    app.setBusy(true);
    const running = [
      ...old,
      ask('u2', 5, 'second'),
      ...ran('t2', 6, 'pwd', ok),
    ];
    app.applyLaneEntries(running);
    expect(text(app)).toContain('● bash  pwd');
    app.applyLaneEntries([...running, say('a2', 8, 'two')]);
    app.setTurnOutcome('completed', {});
    app.setBusy(false);
    expect(text(app)).not.toContain('● bash  pwd');
    expect(text(app)).toContain('two');
  });

  it('leaves a failed turn open until the next prompt', () => {
    const app = seed();
    app.setBusy(true);
    const work = [ask('u1', 1, 'first'), ...ran('t1', 2, 'ls', ok)];
    app.applyLaneEntries(work);
    app.setTurnOutcome('failed', { detail: 'no answer' });
    app.setBusy(false);
    expect(text(app)).toContain('● bash  ls');
    app.setBusy(true);
    app.applyLaneEntries([...work, ask('u2', 4, 'again')]);
    expect(text(app)).toContain('▸ 1 tool: bash');
    expect(text(app)).toContain('✕ turn failed');
  });

  it('counts a file against what it held when the turn began', () => {
    const app = seed();
    app.applyLaneEntries([]);
    const turn = (at: string, after: string): string => {
      app.setBusy(true);
      app.applyLaneEntries([ask(at, 1, at), say(`a${at}`, 2, 'done')]);
      app.setJournalChanges([change({ after, timestamp: Date.now() + 5 })]);
      app.setTurnOutcome('completed', {});
      app.setBusy(false);
      return text(app);
    };
    expect(turn('u1', 'a\nb\n')).toMatch(/src\/cart\.js {3}\+1 {3}█\n?/);
    // The journal still counts from the first content: `a` only.
    expect(turn('u2', 'a\nb\nc\n')).toMatch(/src\/cart\.js {3}\+1 {3}█\s/);
  });

  it('names the checks of the turn, and what /undo cannot restore', () => {
    const app = seed();
    app.applyLaneEntries([]);
    app.setBusy(true);
    app.applyPresentation(present('t1') as never);
    app.applyLaneEntries([
      ask('u1', 1, 'test'),
      ...ran('t1', 2, 'npm test', ok),
      say('a1', 4, 'done'),
    ]);
    app.setJournalChanges([
      change({
        path: 'dist/a.js',
        unattributed: true,
        reversible: false,
        before: null,
        op: 'create',
      }),
      change({}),
    ]);
    app.setTurnOutcome('completed', {});
    const rows = text(app);
    expect(rows).toMatch(
      /✓ npm test 3\.1s {5}▲ \/undo cannot restore 1 file: dist\/a\.js/,
    );
    expect(rows.indexOf('src/cart.js')).toBeLessThan(rows.indexOf('dist/a.js'));
    expect(rows).toMatch(/dist\/a\.js {5}\+2 {3}██ {3}new/);
  });
});
