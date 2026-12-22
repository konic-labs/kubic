// The rail beside the transcript: its rows, what a short one gives up, and
// when the app shows it.
import { stripVTControlCharacters } from 'node:util';
import { createUiTheme } from '@kubic/core/ui/style';
import { DARK_PALETTE } from '@kubic/core/ui/tokens';
import { describe, expect, it } from 'vitest';
import { fakeTerminal } from '../../../test/fake-terminal.js';
import { RAIL_CELLS, RAIL_COLUMNS, type RailInfo, renderRail } from './rail.js';
import { bootScreen } from './screen.js';
import type { ReceiptFile } from './transcript-entry.js';
import { createTuiApp } from './tui-app.js';
import { visibleWidth } from './tui-boundary.js';

const plain = createUiTheme(DARK_PALETTE, 'none');
const rich = createUiTheme(DARK_PALETTE, 'truecolor');

const INFO: RailInfo = {
  turn: 'working',
  running: [{ text: 'npm test', ms: 3000 }],
  queued: [],
  files: [
    { path: 'src/slug.js', added: 2, removed: 0 },
    { path: 'src/tags.js', added: 5, removed: 12 },
    { path: 'test/slug.test.js', added: 24, removed: 0, state: 'new' },
  ],
  reviewKey: '^O',
  context: { used: 6100, window: 200_000 },
  costUsd: 0.02,
  limits: [],
};
const rows = (info: Partial<RailInfo> = {}, height?: number): string[] =>
  renderRail(plain, { ...INFO, ...info }, height).map((row) =>
    row.replace(/^│ {2}/u, '').trimEnd(),
  );

describe('the rail', () => {
  it('says what runs, what changed, the context and the cost', () => {
    expect(rows()).toEqual([
      '',
      'NOW',
      '◆ npm test · 3s',
      'then: nothing queued',
      '',
      'FILES  this session',
      `src/slug.js${' '.repeat(27)}+2`,
      `src/tags.js${' '.repeat(23)}+5 −12`,
      `test/slug.test.js${' '.repeat(16)}new +24`,
      '^O review   /undo last turn',
      '',
      'CONTEXT',
      `${'━'}${'─'.repeat(34)}   3%`,
      '6.1k of 200k tokens',
      '',
      'SPEND',
      '$0.020 this session',
    ]);
  });

  it('is the same width in every row, whatever the text', () => {
    const wide = '日本語のとても長いファイル名'.repeat(4);
    const all = renderRail(
      rich,
      {
        ...INFO,
        running: [{ text: wide, ms: 1 }],
        queued: [`${wide}\n${wide}`, 'b'],
        files: [{ path: `src/${wide}.ts`, added: 100, removed: 2000 }],
      },
      30,
    );
    expect(all).toHaveLength(30);
    for (const row of all) expect(visibleWidth(row)).toBe(RAIL_CELLS);
  });

  it('names several calls, and the next of several queued prompts', () => {
    const text = rows({
      running: ['one', 'two', 'three', 'four'].map((text) => ({
        text,
        ms: 1000,
      })),
      queued: ['fix the\ndocs', 'and the types'],
    });
    expect(text.slice(1, 6)).toEqual([
      'NOW',
      '◆ one · 1s',
      '◆ two · 1s',
      '◆ three · 1s',
      'then: fix the docs +1',
    ]);
  });

  it.each([
    ['approval', '◆ waiting for you'],
    ['cancelling', 'cancelling…'],
    ['ready', 'nothing running'],
    ['error', 'the last turn failed'],
  ] as const)('says %s', (turn, expected) => {
    expect(rows({ turn, running: [] })[2]).toBe(expected);
  });

  it('warns before the context is compacted, and near a cap', () => {
    const near = renderRail(rich, {
      ...INFO,
      context: { used: 181_000, window: 200_000, compactsAt: 180_000 },
      limits: [
        { spentUsd: 4.5, capUsd: 5, per: 'day' },
        { spentUsd: 0.02, capUsd: 1, per: 'run' },
      ],
    }).join('\n');
    expect(near).toContain(rich.fg('warn')(' · compacts next'));
    expect(near).toContain(rich.fg('warn')('$4.50'));
    expect(near).toContain(' of $5.00 today');
    expect(near).toContain(' of $1.00 since the start');
    expect(rows().join('\n')).not.toContain('compacts next');
  });

  it('gives up its rows in the order of their worth', () => {
    const files: ReceiptFile[] = Array.from({ length: 20 }, (_, n) => ({
      path: `src/file-${n}.ts`,
      added: 1,
      removed: 0,
    }));
    for (let height = 5; height <= 45; height += 1) {
      const text = rows({ files }, height);
      expect(text, String(height)).toHaveLength(height);
      // The context and the cost always show.
      expect(text).toContain('6.1k of 200k tokens');
      expect(text).toContain('$0.020 this session');
    }
    const some = rows({ files }, 20).join('\n');
    expect(some).toContain('… 15 earlier');
    expect(some).toContain('src/file-19.ts');
    expect(some).not.toContain('src/file-14.ts');
    expect(rows({ files }, 15).join('\n')).toContain('20 files changed');
    expect(rows({ files }, 9).join('\n')).not.toContain('FILES');
    expect(rows({ files }, 6).join('\n')).not.toContain('NOW');
  });
});

describe('the app', () => {
  const COLUMNS = RAIL_COLUMNS + 10;
  const boot = (seed: { rail?: boolean } = {}) => {
    const app = createTuiApp({
      sessionId: 's1',
      model: 'demo/scripted',
      approvalsSkipped: false,
      ...seed,
    });
    app.applyLaneEntries([
      {
        id: 'e1',
        seq: 1,
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'fix it' }] },
      },
    ]);
    return app;
  };
  const drawn = (screen: ReturnType<typeof bootScreen>): string[] => {
    screen.render();
    return screen.tui
      .getScreenLines()
      .map((line) => stripVTControlCharacters(line));
  };
  const lines = (app: ReturnType<typeof boot>, columns: number): string[] => {
    const screen = bootScreen(fakeTerminal(columns), app.root);
    const shown = drawn(screen);
    screen.restore();
    return shown;
  };
  const frame = (app: ReturnType<typeof boot>, columns: number): string =>
    lines(app, columns).join('\n');

  it('shows the rail from 150 columns on, and the status line then says less', () => {
    const app = boot();
    expect(frame(app, COLUMNS)).toContain('SPEND');
    expect(frame(app, COLUMNS).split('$0.00')).toHaveLength(2);
    const narrow = frame(app, RAIL_COLUMNS - 1);
    expect(narrow).not.toContain('SPEND');
    expect(narrow).toContain('$0.00');
  });

  it('gives the transcript the rest of the row, and the rail its height', () => {
    const all = lines(boot(), COLUMNS);
    const railed = all.filter((line) => line[COLUMNS - RAIL_CELLS] === '│');
    // All rows but the header, the editor's three, the status and the hints.
    expect(railed).toHaveLength(30 - 6);
    for (const line of all) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(COLUMNS);
    }
  });

  it('follows the size of the terminal', () => {
    const terminal = fakeTerminal(COLUMNS, 40);
    const screen = bootScreen(terminal, boot().root);
    const shows = (columns: number, rows: number): boolean => {
      terminal.setSize(columns, rows);
      terminal.resize();
      const text = drawn(screen).join('\n');
      expect(text).toContain('fix it');
      // The cost is said once, by the rail or by the status line.
      expect(text.split('$0.00')).toHaveLength(2);
      return text.includes('SPEND');
    };
    expect(shows(COLUMNS, 40)).toBe(true);
    expect(shows(100, 40)).toBe(false);
    expect(shows(COLUMNS, 24)).toBe(true);
    expect(shows(COLUMNS, 20)).toBe(false);
    expect(shows(240, 60)).toBe(true);
    screen.restore();
  });

  it('leaves the cost on the status line when a card takes the height', () => {
    const app = boot();
    const screen = bootScreen(fakeTerminal(COLUMNS, 24), app.root);
    app.editor.setText(Array.from({ length: 30 }, () => 'line').join('\n'));
    drawn(screen);
    const text = drawn(screen).join('\n');
    expect(text).toContain('$0.00');
    screen.restore();
  });

  it('prints no control sequence of a file, a call or a prompt', () => {
    const app = boot();
    const evil = 'a\u001b[2Jb\u0007c';
    app.setJournalChanges([
      {
        path: `src/${evil}.ts`,
        op: 'edit',
        toolCallId: 'c1',
        sessionId: 's1',
        timestamp: 5,
        unattributed: false,
        reversible: true,
        before: 'a\n',
        after: 'b\n',
      },
    ]);
    app.applyLaneEntries([
      {
        id: 'e1',
        seq: 1,
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'fix it' }] },
      },
      {
        id: 'e2',
        seq: 2,
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'c9',
              name: 'bash',
              arguments: { command: evil },
            },
          ],
        },
      },
    ]);
    app.setBusy(true);
    app.applyPresentation({
      session: { sessionId: 's1', approvalsSkipped: false },
      lane: {
        status: 'running',
        tools: [
          {
            toolCallId: 'c9',
            toolName: 'bash',
            status: 'running',
            isError: false,
          },
        ],
        queued: [evil],
        compacting: false,
      },
      approvals: [],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      connection: { status: 'connected' },
    });
    const terminal = fakeTerminal(COLUMNS);
    const screen = bootScreen(terminal, app.root);
    const before = terminal.output().length;
    const text = drawn(screen);
    const out = terminal.output().slice(before);
    screen.restore();
    const rail = text
      .map((line) => line.slice(COLUMNS - RAIL_CELLS))
      .join('\n');
    expect(rail).toMatch(/◆ a.*b.*c.* · \d+s/u);
    expect(rail).toMatch(/then: a.*b.*c/u);
    expect(out).not.toContain('a\u001b[2J');
    expect(out).not.toContain('\u0007c');
  });

  it('leaves it out of the document printed on quit', () => {
    const app = boot();
    expect(frame(app, COLUMNS)).toContain('SPEND');
    const printed = app.root.render(COLUMNS).join('\n');
    expect(printed).not.toContain('SPEND');
    expect(printed).toContain('$0.00');
  });

  it('has none on the first screen, nor when the config says so', () => {
    const first = createTuiApp({
      sessionId: 's1',
      model: 'demo/scripted',
      approvalsSkipped: false,
    });
    expect(frame(first, COLUMNS)).not.toContain('SPEND');
    expect(frame(boot({ rail: false }), COLUMNS)).not.toContain('SPEND');
  });

  it('lists the files that are not as the session found them', () => {
    const app = boot();
    const row = {
      op: 'edit' as const,
      toolCallId: 'c1',
      sessionId: 's1',
      timestamp: 5,
      unattributed: false,
      reversible: true,
    };
    app.setJournalChanges([
      { ...row, path: 'src/kept.ts', before: 'a\n', after: 'a\nb\n' },
      { ...row, path: 'src/undone.ts', before: 'a\n', after: 'a\n' },
    ]);
    const text = frame(app, COLUMNS);
    expect(text).toContain('src/kept.ts');
    expect(text).not.toContain('src/undone.ts');
  });
});
