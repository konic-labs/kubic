import type { ContentBlock } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { promptBlocks, readPrompt, withAttached } from './prompt.js';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const text = (value: string): ContentBlock => ({ type: 'text', text: value });
const link = (uri: string, name = 'a file'): ContentBlock => ({
  type: 'resource_link',
  uri,
  name,
});
const file = (uri: string, body: string): ContentBlock => ({
  type: 'resource',
  resource: { uri, text: body },
});
const read = (...blocks: ContentBlock[]) => readPrompt(blocks, '/work/app');
const of = (...blocks: ContentBlock[]) => read(...blocks).text;

describe('the words of a prompt', () => {
  it('writes a linked file as the mention it stands for', () => {
    expect(
      of(text('look at '), link('file:///work/app/src/a.ts'), text(', please')),
    ).toBe('look at @src/a.ts, please');
  });

  it('keeps a mention apart from the words around it', () => {
    expect(
      of(text('see'), link('file:///work/app/a.ts'), text('and fix it')),
    ).toBe('see @a.ts and fix it');
  });

  it('quotes a path with spaces and names a file outside in full', () => {
    expect(of(link('file:///work/app/my%20notes.md'))).toBe('@"my notes.md"');
    expect(of(link('file:///work/other/b.ts'))).toBe('@/work/other/b.ts');
  });

  it('leaves a link that is not a file a link', () => {
    expect(of(link('https://example.com/spec', 'the spec'))).toBe(
      '[the spec](https://example.com/spec)',
    );
    expect(of(link('file://host/share/x', 'x'))).toBe(
      '[x](file://host/share/x)',
    );
  });

  it('puts separate texts on separate lines', () => {
    expect(of(text('one'), text('two'))).toBe('one\ntwo');
  });

  it('refuses an empty prompt and content it does not take', () => {
    expect(() => of()).toThrow('the prompt is empty');
    expect(() => of(text('  \n'))).toThrow('the prompt is empty');
    expect(() =>
      of({ type: 'audio', data: '', mimeType: 'audio/wav' }),
    ).toThrow("not 'audio' content");
  });
});

describe('an attached text', () => {
  it('is mentioned in place and follows the prompt', () => {
    const { text: words, attached } = read(
      text('fix '),
      file('file:///work/app/src/a.ts#L3:9', 'const a = 1;\n'),
      text(' now'),
    );
    expect(words).toBe('fix @src/a.ts now');
    expect(withAttached(words, attached)).toBe(
      'fix @src/a.ts now\n\nAttached src/a.ts#L3:9:\n```\nconst a = 1;\n```',
    );
  });

  it('keeps its address when it is no file', () => {
    const { text: words, attached } = read(
      text('see'),
      file('zed:///agent/thread/1', 'an earlier thread'),
    );
    expect(words).toBe('see zed:///agent/thread/1');
    expect(attached).toContain('Attached zed:///agent/thread/1:\n');
  });

  it('is cut where it is too long, and says so', () => {
    const { attached } = read(file('file:///work/app/log', 'x'.repeat(60_000)));
    expect(attached).toContain(
      'Attached log (the first 50000 of 60000 characters):\n',
    );
    expect(attached.length).toBeLessThan(50_200);
  });

  it('is an attachment again when the prompt is shown later', () => {
    const body = '# Notes\n\n```sh\nls\n```\n\nAttached x:\n```\ny\n```';
    const { text: words, attached } = read(
      text('compare'),
      file('file:///work/app/my%20notes.md', body),
      file('file:///work/other/b.ts#L1:2', 'const b = 2;'),
      file('zed:///agent/thread/1', 'a thread'),
    );
    expect(promptBlocks(withAttached(words, attached), '/work/app')).toEqual([
      text('compare @"my notes.md" @/work/other/b.ts zed:///agent/thread/1'),
      file('file:///work/app/my%20notes.md', body),
      file('file:///work/other/b.ts#L1:2', 'const b = 2;'),
      file('zed:///agent/thread/1', 'a thread'),
    ]);
  });

  it('leaves a prompt without one as it is', () => {
    const words = 'Attached to the wall:\n\n```\ncode\n```\nand more';
    expect(promptBlocks(words, '/work/app')).toEqual([text(words)]);
  });
});

describe('an image', () => {
  const image = (data: string, uri?: string): ContentBlock => ({
    type: 'image',
    data,
    // The bytes decide, not this.
    mimeType: 'image/jpeg',
    ...(uri === undefined ? {} : { uri }),
  });

  it('is taken for what its bytes are, also without words', () => {
    expect(read(image(PNG, 'file:///tmp/shot.png'))).toEqual({
      text: '',
      attached: '',
      images: [
        { filename: 'shot.png', mimeType: 'image/png', bytes: 70, data: PNG },
      ],
    });
  });

  it('may come as the bytes of a file', () => {
    const { images } = read({
      type: 'resource',
      resource: {
        uri: 'file:///work/app/logo.png',
        blob: PNG,
        mimeType: 'image/png',
      },
    });
    expect(images.map(({ filename }) => filename)).toEqual(['logo.png']);
  });

  it('is refused when it is none, or too large', () => {
    expect(() => read(image('aGVsbG8='))).toThrow('not a supported image');
    expect(() => read(image('A'.repeat(7_000_000)))).toThrow('too large');
  });
});

describe('other bytes', () => {
  const blob = (uri: string): ContentBlock => ({
    type: 'resource',
    resource: { uri, blob: 'JVBERi0=', mimeType: 'application/pdf' },
  });

  it('are left to the tools when they are a file', () => {
    expect(read(text('read'), blob('file:///work/app/a.pdf'))).toEqual({
      text: 'read @a.pdf',
      attached: '',
      images: [],
    });
  });

  it('are refused by name otherwise', () => {
    expect(() => read(blob('db://row/1'))).toThrow(
      "cannot read 'db://row/1' (application/pdf)",
    );
  });
});
