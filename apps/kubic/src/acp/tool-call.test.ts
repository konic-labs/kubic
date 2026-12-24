import type { JournalEntry } from '@kubic/exec/journal';
import { describe, expect, it } from 'vitest';
import {
  callFace,
  fenced,
  type JournalReads,
  outputContent,
  plannedChange,
  recordedChange,
  textContent,
} from './tool-call.js';

const CWD = '/work/app';

describe('callFace', () => {
  it.each([
    ['read', { path: 'a.ts' }, 'Read a.ts', 'read'],
    ['read', { path: 'a.ts', offset: 5, limit: 3 }, 'Read a.ts (lines 5-7)'],
    ['read', { path: 'a.ts', offset: 5 }, 'Read a.ts (from line 5)'],
    ['ls', {}, 'List .', 'read'],
    ['find', { nameContains: '*.ts', root: 'src' }, 'Find *.ts in src'],
    ['grep', { pattern: 'TODO', root: '.' }, 'Search TODO', 'search'],
    ['git_conflict_status', {}, 'git conflict status', 'read'],
    ['git_commit', { message: 'x' }, 'git commit', 'execute'],
    ['mcp__docs__search', { q: 'x' }, 'mcp__docs__search', 'other'],
    ['write', {}, 'Write a file', 'edit'],
  ])('names %s %j', (name, args, title, kind?: string) => {
    const face = callFace(name, args, CWD);
    expect(face.title).toBe(title);
    if (kind !== undefined) expect(face.kind).toBe(kind);
  });

  it('points at the file, and at the line a read starts on', () => {
    expect(
      callFace('read', { path: 'a.ts', offset: 5 }, CWD).locations,
    ).toEqual([{ path: '/work/app/a.ts', line: 5 }]);
    expect(callFace('bash', { command: 'ls' }, CWD).locations).toBeUndefined();
  });
});

describe('plannedChange', () => {
  it('never reads a file outside the workspace', () => {
    const read: string[] = [];
    const change = plannedChange(
      'write',
      { path: '../secret', content: 'x' },
      CWD,
      (path) => {
        read.push(path);
        return 'secret';
      },
    );
    expect(read).toEqual([]);
    expect(change).toEqual([textContent('```\nx\n```')]);
  });

  it('calls a file new only when there is none', () => {
    const write = (old: string | null | undefined) =>
      plannedChange('write', { path: 'a', content: 'x' }, CWD, () => old);
    expect(write(null)).toMatchObject([{ type: 'diff', oldText: null }]);
    expect(write('old')).toMatchObject([{ type: 'diff', oldText: 'old' }]);
    expect(write(undefined)).toMatchObject([{ type: 'content' }]);
  });

  it('is left out when it is too large to send, or not a change', () => {
    const content = 'x'.repeat(400_001);
    expect(
      plannedChange('write', { path: 'a', content }, CWD, () => null),
    ).toEqual([]);
    expect(plannedChange('read', { path: 'a' }, CWD, () => undefined)).toEqual(
      [],
    );
    expect(plannedChange('edit', {}, CWD, () => undefined)).toEqual([]);
  });
});

describe('recordedChange', () => {
  const entry = (fields: Partial<JournalEntry>) =>
    ({
      path: 'a.ts',
      toolCallId: 'call',
      beforeHash: 'b',
      afterHash: 'a',
      ...fields,
    }) as JournalEntry;
  const journal = (
    entries: JournalEntry[],
    before: string | null,
    after: string | null,
  ): JournalReads => ({
    entries: () => entries,
    readBefore: () => before,
    readAfter: () => after,
  });

  it('is the whole file of the call that asked', () => {
    const entries = [entry({}), entry({ toolCallId: 'other', path: 'b.ts' })];
    expect(recordedChange(journal(entries, 'old', 'new'), 'call', CWD)).toEqual(
      [
        {
          type: 'diff',
          path: '/work/app/a.ts',
          oldText: 'old',
          newText: 'new',
        },
      ],
    );
  });

  it('is nothing when the journal holds no text or cannot be read', () => {
    expect(
      recordedChange(journal([entry({})], null, 'new'), 'call', CWD),
    ).toEqual([]);
    expect(
      recordedChange(journal([entry({})], 'old', null), 'call', CWD),
    ).toEqual([]);
    expect(recordedChange(undefined, 'call', CWD)).toEqual([]);
    expect(
      recordedChange(
        {
          ...journal([], '', ''),
          entries: () => {
            throw new Error('damaged');
          },
        },
        'call',
        CWD,
      ),
    ).toEqual([]);
  });
});

describe('outputContent', () => {
  const shown = (output: string): string =>
    JSON.stringify(outputContent(output));

  it('strips the colours of a terminal, and is nothing for no output', () => {
    expect(shown('\u001b[31mred\u001b[0m\n')).toContain('```\\nred\\n```');
    expect(outputContent(' \n')).toEqual([]);
  });

  it('keeps both ends of a long output and says what is missing', () => {
    const long = `start${'x'.repeat(30_000)}end`;
    expect(shown(long)).toMatch(/start.*… 10008 characters left out ….*end/u);
  });

  it('fences text that holds a fence itself', () => {
    expect(fenced('a\n````\nb')).toBe('`````\na\n````\nb\n`````');
  });
});
