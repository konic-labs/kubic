// A steady-state frame rebuilds no cached row. A committed prompt's block is
// drawn once per text, stamp, width and theme, like prose, and the rows of both
// are closed once, when they are cached. Redrawing every prompt and re-scanning
// every row each frame made a coloured 400-turn frame about six times slower.
// Counted, not timed: the helpers are wrapped so the test reads how often they
// ran.
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ close: 0, fill: 0, head: 0 }));

vi.mock('./ui/line.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/line.js')>();
  return {
    ...actual,
    closeOpenStyles: (line: string): string => {
      calls.close += 1;
      return actual.closeOpenStyles(line);
    },
    leftRight: (...args: Parameters<typeof actual.leftRight>): string => {
      calls.head += 1;
      return actual.leftRight(...args);
    },
  };
});

vi.mock('./ui/surface.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/surface.js')>();
  return {
    ...actual,
    fillLine: (...args: Parameters<typeof actual.fillLine>): string => {
      calls.fill += 1;
      return actual.fillLine(...args);
    },
  };
});

const { createTuiTheme, setTuiTheme } = await import('./theme.js');
const { createTranscriptView } = await import('./transcript.js');
const { entriesToCells } = await import('./lane-cells.js');

afterEach(() => {
  setTuiTheme(createTuiTheme('none'));
});

function session(turns: number) {
  const view = createTranscriptView();
  const cells: Array<{
    id: string;
    kind: 'prompt' | 'text';
    markdown: string;
    timestamp?: number;
  }> = [];
  for (let i = 0; i < turns; i += 1) {
    cells.push({
      id: `p${i}`,
      kind: 'prompt',
      markdown: `› prompt ${i}`,
      timestamp: 1_700_000_000_000 + i,
    });
    cells.push({
      id: `a${i}`,
      kind: 'text',
      markdown: `answer ${i}\n\n- a **bold** point with \`code\``,
    });
  }
  view.applyLaneSnapshot({ laneId: 'l' }, cells, 1);
  return view;
}

type Cell = Parameters<
  ReturnType<typeof createTranscriptView>['applyLaneSnapshot']
>[1][number];

const work: Cell[] = [
  { id: 't', kind: 'thinking', markdown: 'First thought. Second thought.' },
  {
    id: 'c1',
    kind: 'tool',
    markdown: 'tool bash',
    detail: 'npm test',
    toolCallId: 'c1',
  },
  {
    id: 'r1',
    kind: 'output',
    markdown: `[bash exit 0 (bash)]\n--- stdout ---\n${'a line\n'.repeat(20)}`,
    toolCallId: 'c1',
  },
  { id: 'k', kind: 'compaction', markdown: 'one\ntwo', detail: 'auto' },
  {
    id: 'e',
    kind: 'receipt',
    markdown: '',
    receipt: {
      outcome: 'completed',
      elapsedMs: 1000,
      tools: 1,
      files: 0,
      costUsd: 0,
      diffKey: '^O',
    },
  },
];

describe('a steady-state transcript frame', () => {
  it('redraws no finished tool card, reasoning, compaction or receipt', () => {
    setTuiTheme(createTuiTheme('truecolor'));
    const view = createTranscriptView({
      toolState: () => ({ durationMs: 40 }),
      expandKey: () => '^X',
    });
    view.applyLaneSnapshot({ laneId: 'l' }, work, 1);
    const first = view.render(100);
    calls.close = 0;
    calls.head = 0;
    expect(view.render(100)).toEqual(first);
    expect(calls.close).toBe(0);
    expect(calls.head).toBe(0);
  });

  it('redraws a finished card when its facts, its result or its fold change', () => {
    let durationMs: number | undefined;
    const view = createTranscriptView({
      toolState: () => (durationMs === undefined ? {} : { durationMs }),
      expandKey: () => '^X',
    });
    view.applyLaneSnapshot({ laneId: 'l' }, work, 1);
    const frame = (width = 100): string => view.render(width).join('\n');
    expect(frame()).not.toContain('40ms');
    durationMs = 40;
    expect(frame()).toContain('40ms');
    expect(frame()).not.toContain('Second thought');
    view.toggleExpanded();
    expect(frame()).toContain('Second thought');
    expect(frame().split('a line').length).toBe(21);
    view.toggleExpanded();
    view.toggleBlock('c1');
    expect(frame().split('a line').length).toBe(21);
    expect(frame()).not.toContain('Second thought');
    view.applyLaneSnapshot(
      { laneId: 'l' },
      work.map((cell) =>
        cell.id === 'r1'
          ? { ...cell, markdown: '[bash exit 3 (bash)]\n(no output)' }
          : cell,
      ),
      2,
    );
    expect(frame()).toContain('exit 3');
  });

  it('keeps a running card moving', () => {
    let runningMs = 1000;
    const view = createTranscriptView({ toolState: () => ({ runningMs }) });
    view.applyLaneSnapshot({ laneId: 'l' }, work.slice(1, 2), 1);
    expect(view.render(100).join('\n')).toContain('1.00s');
    runningMs = 2000;
    expect(view.render(100).join('\n')).toContain('2.00s');
  });

  it('builds the cells of a committed entry once', () => {
    const entries = [
      {
        id: 'e1',
        seq: 1,
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'an answer' }],
        },
      },
    ];
    expect(entriesToCells(entries)[0]).toBe(entriesToCells(entries)[0]);
  });

  it('draws no prompt block and closes no row it already cached', () => {
    setTuiTheme(createTuiTheme('truecolor'));
    const view = session(20);
    const first = view.render(100);
    calls.close = 0;
    calls.fill = 0;
    expect(view.render(100)).toEqual(first);
    expect(calls.fill).toBe(0);
    expect(calls.close).toBe(0);
  });

  it('redraws a prompt when its width, theme or stamp changes', () => {
    setTuiTheme(createTuiTheme('truecolor'));
    const view = session(2);
    view.render(100);
    calls.fill = 0;
    view.render(90);
    expect(calls.fill).toBeGreaterThan(0);
    calls.fill = 0;
    setTuiTheme(createTuiTheme('256'));
    view.render(90);
    expect(calls.fill).toBeGreaterThan(0);
    calls.fill = 0;
    view.applyLaneSnapshot(
      { laneId: 'l' },
      [
        {
          id: 'p0',
          kind: 'prompt',
          markdown: '› prompt 0',
          timestamp: 1_800_000_000_000,
        },
      ],
      2,
    );
    view.render(90);
    expect(calls.fill).toBeGreaterThan(0);
  });
});
