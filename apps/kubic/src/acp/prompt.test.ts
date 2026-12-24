import type { ContentBlock } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { promptText } from './prompt.js';

const text = (value: string): ContentBlock => ({ type: 'text', text: value });
const link = (uri: string, name = 'a file'): ContentBlock => ({
  type: 'resource_link',
  uri,
  name,
});
const of = (...blocks: ContentBlock[]) => promptText(blocks, '/work/app');

describe('promptText', () => {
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
      of({ type: 'image', data: '', mimeType: 'image/png' }),
    ).toThrow("not 'image' content");
  });
});
