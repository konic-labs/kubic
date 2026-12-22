// Finished turns fold to one line: what the line says, what stays, and how it
// opens again.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTuiTheme, setTuiTheme } from './theme.js';
import { createTranscriptView } from './transcript.js';
import type { TranscriptEntry, TurnReceipt } from './transcript-entry.js';

beforeEach(() => setTuiTheme(createTuiTheme('none')));
afterEach(() => setTuiTheme(createTuiTheme('none')));

let made = 0;
const call = (
  name: string,
  target: string,
  output: Partial<TranscriptEntry> = {},
): TranscriptEntry[] => {
  made += 1;
  const id = `call${made}`;
  return [
    {
      id: `t${id}`,
      kind: 'tool',
      markdown: `tool ${name}`,
      detail: target,
      toolCallId: id,
    },
    {
      id: `o${id}`,
      kind: 'output',
      markdown: 'fine',
      toolCallId: id,
      ...output,
    },
  ];
};
const prompt = (id: string): TranscriptEntry => ({
  id,
  kind: 'prompt',
  markdown: `› ${id}`,
});
const text = (id: string): TranscriptEntry => ({
  id,
  kind: 'text',
  markdown: `${id} says so.`,
});
const receipt = (
  id: string,
  facts: Partial<TurnReceipt> = {},
): TranscriptEntry => ({
  id,
  kind: 'receipt',
  markdown: '',
  receipt: {
    outcome: 'completed',
    elapsedMs: 4600,
    tools: 1,
    files: 0,
    costUsd: 0.031,
    diffKey: '^O',
    ...facts,
  },
});
const failed = '[bash exit 1 (bash)]\n--- stdout ---\nno\n';

const first: TranscriptEntry[] = [
  prompt('p1'),
  { id: 'think', kind: 'thinking', markdown: 'Look first.' },
  text('interim'),
  ...call('read', 'a.js'),
  ...call('read', 'b.js'),
  ...call('bash', 'npm test', { markdown: failed }),
  text('answer'),
];

function view(cells: TranscriptEntry[], settled: number, options = {}) {
  const transcript = createTranscriptView(options);
  transcript.applyLaneSnapshot({ laneId: 'l' }, cells, 1);
  transcript.setSettledTurns(settled);
  const rows = (width = 79): string[] =>
    transcript
      .render(width)
      .map((row) => row.trimEnd())
      .filter((row) => row !== '');
  return { transcript, rows };
}

describe('a finished turn', () => {
  it('folds its calls, reasoning and interim text, not its answer', () => {
    expect(view(first, 1).rows()).toEqual([
      ' ▌ p1',
      '  ▸ 3 tools: read 2, bash ✕ exit 1',
      '  ◆ answer says so.',
    ]);
  });

  it('names the key that opens it, on the newest turn only', () => {
    const cells = [
      ...first,
      prompt('p2'),
      ...call('read', 'c.js'),
      text('more'),
    ];
    const rows = view(cells, 2).rows(100);
    expect(rows[1]).not.toContain('^X');
    expect(rows[4]).toMatch(/^ {2}▸ 1 tool: read +\^X expand$/);
  });

  it('stays open while it runs', () => {
    const rows = view(first, 0).rows().join('\n');
    expect(rows).not.toContain('▸ 3 tools');
    expect(rows).toContain('interim says so.');
  });

  it('keeps its last text when it ended on a call', () => {
    const cells = [prompt('p'), text('said'), ...call('write', 'a.js')];
    expect(view(cells, 1).rows()).toEqual([
      ' ▌ p',
      '  ◆ said says so.',
      '  ▸ 1 tool: write',
    ]);
  });

  it('has no line without a call', () => {
    const rows = view([prompt('p'), text('answer')], 1).rows();
    expect(rows).toEqual([' ▌ p', '  ◆ answer says so.']);
  });

  it('counts the failures of one tool', () => {
    const cells = [
      prompt('p'),
      ...call('bash', 'a', { markdown: failed }),
      ...call('bash', 'b', { markdown: failed }),
      ...call('read', 'c', { isError: true }),
      text('answer'),
    ];
    expect(view(cells, 1).rows()[1]).toBe(
      '  ▸ 3 tools: bash 2 ✕ 2 failed, read ✕ failed',
    );
  });
});

describe('the receipt of a folded turn', () => {
  const files = {
    files: 2,
    changes: [
      { path: 'src/slug.js', added: 2, removed: 0 },
      { path: 'test/slug.test.js', added: 6, removed: 1 },
    ],
  };

  it('stays under the last turn, and moves into the line of an older one', () => {
    const turn = [...first, receipt('r1', files)];
    const last = view(turn, 1).rows();
    expect(last[1]).toBe('  ▸ 3 tools: read 2, bash ✕ exit 1');
    expect(last.join('\n')).toContain('2 files changed');

    const older = view([...turn, prompt('p2')], 1).rows(120);
    expect(older.join('\n')).not.toContain('files changed');
    expect(older[1]).toMatch(
      /^ {2}▸ 3 tools: read 2, bash ✕ exit 1 {3}src\/slug\.js \+2 {3}test\/slug\.test\.js \+6 −1 +4\.6s · \$0\.031$/,
    );
  });

  it('names the files that fit, then how many more', () => {
    const older = view([...first, receipt('r1', files), prompt('p2')], 1);
    expect(older.rows(85)[1]).toMatch(/src\/slug\.js \+2 {3}\+1 file +4\.6s/);
    expect(older.rows(60)[1]).toMatch(/exit 1 {3}\+2 files +4\.6s/);
  });

  it('stays when the turn failed', () => {
    const cells = [
      ...first,
      receipt('r1', { outcome: 'failed', detail: 'no answer' }),
      prompt('p2'),
    ];
    expect(view(cells, 1).rows().join('\n')).toContain('✕ turn failed');
  });

  it('is not needed: a resumed turn names the files its edits changed', () => {
    const diff = {
      kind: 'diff',
      text: '',
      firstChangedLine: 1,
      added: 2,
      removed: 1,
    } as const;
    const cells = [
      prompt('p'),
      ...call('edit', 'a.js', { display: diff }),
      ...call('edit', 'a.js', { display: diff }),
      text('answer'),
    ];
    expect(view(cells, 1).rows()[1]).toBe('  ▸ 2 tools: edit 2   a.js +4 −2');
  });
});

describe('opening a folded turn', () => {
  it('opens one as a block, and all with the expand key', () => {
    const { transcript, rows } = view(first, 1);
    rows();
    const block = transcript.blocks()[1];
    expect(block).toMatchObject({
      id: 'fold:p1',
      kind: 'fold',
      rowCount: 1,
      copyText: '3 tools: read 2, bash ✕ exit 1',
    });
    transcript.toggleBlock('fold:p1');
    const open = rows();
    expect(open[1]).toBe('  ▾ 3 tools: read 2, bash ✕ exit 1');
    expect(open.join('\n')).toContain('interim says so.');
    transcript.toggleBlock('fold:p1');
    expect(rows()).toHaveLength(3);
    transcript.toggleExpanded();
    expect(rows().join('\n')).toContain('interim says so.');
  });

  it('shows the whole turn in the block viewer', () => {
    const { transcript } = view(first, 1);
    transcript.render(100);
    const lines = transcript.blockLines('fold:p1', 100).join('\n');
    expect(lines).toContain('Look first.');
    expect(lines).toContain('b.js');
    expect(lines).not.toContain('answer');
    expect(lines.match(/npm test/gu)).toHaveLength(1);
  });

  it('never folds rows above a reader who scrolled up', () => {
    const { transcript, rows } = view(first, 0);
    transcript.updateLayout(rows().length, 3);
    transcript.scrollUp(2);
    transcript.setSettledTurns(1);
    expect(rows().join('\n')).toContain('interim says so.');
    transcript.rePin();
    expect(rows()).toHaveLength(3);
  });

  it('never folds with the setting off', () => {
    const { rows } = view(first, 1, { foldTurns: false });
    expect(rows().join('\n')).toContain('interim says so.');
  });
});
