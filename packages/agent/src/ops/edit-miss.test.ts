// What a refused edit tells the model. The edit stays exact — a near match is
// never applied — but the refusal carries what the next call needs.

import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import { describe, expect, it } from 'vitest';
import { inv } from '../test-support/invocation.js';
import { callOperation } from './registry.js';

const FILE = [
  'function add(a, b) {',
  '  return a + b;',
  '}',
  '',
  'function sub(a, b) {',
  '\tconst out = a - b;',
  '\treturn out;',
  '}',
  '',
].join('\n');

async function refusal(
  oldText: string,
  newText = 'x',
  file = FILE,
): Promise<string> {
  const env = new FakeExecutionEnv({});
  env.fs.writeFile('m.js', file);
  const out = await callOperation(
    'edit',
    { path: 'm.js', oldText, newText },
    inv(),
    { env, sessionId: 's1', agentId: 'a1' },
  );
  if (out.ok) throw new Error('the edit was applied');
  expect(env.fs.readFile('m.js')).toBe(file);
  return `${out.error.code}: ${out.error.message}`;
}

describe('a refused edit', () => {
  it('shows the real text when only whitespace differs', async () => {
    expect(await refusal('    const out = a - b;\n    return out;')).toBe(
      [
        'no_match: edit: oldText not found in m.js. Lines 6-7 match except for whitespace; the file has:',
        '\tconst out = a - b;',
        '\treturn out;',
      ].join('\n'),
    );
  });

  it('shows the closest lines and the first one that differs', async () => {
    expect(
      await refusal(
        'function sub(a, b) {\n\tconst res = a - b;\n\treturn out;',
      ),
    ).toBe(
      [
        'no_match: edit: oldText not found in m.js. The closest text is lines 5-7, which first differs at line 6; the file has:',
        'function sub(a, b) {',
        '\tconst out = a - b;',
        '\treturn out;',
      ].join('\n'),
    );
  });

  it('says so when the change is already there', async () => {
    expect(await refusal('  return b + a;', '  return a + b;')).toBe(
      'no_match: edit: oldText not found in m.js. newText is already there, at line 2',
    );
  });

  it('names an applied change before the text it resembles', async () => {
    expect(
      await refusal(
        'function add(a, b) {\n  return a - b;\n}',
        'function add(a, b) {\n  return a + b;\n}',
      ),
    ).toContain('newText is already there, at line 1');
  });

  it('does not call an unrelated line close', async () => {
    const bare =
      'no_match: edit: oldText not found in m.js. Nothing in the file is close to it; read the file again';
    expect(await refusal('class Missing {}')).toBe(bare);
    // A shared brace is no resemblance.
    expect(await refusal('class A {\n  x() {}\n}')).toBe(bare);
  });

  it('names the line of every match when there are too many', async () => {
    expect(await refusal('(a, b)')).toBe(
      'ambiguous_match: edit: found 2 matches in m.js (lines 1, 5), expected 1; add surrounding lines to oldText, or set expectCount to 2 to replace them all',
    );
    const many = await refusal('x', 'y', 'x\n'.repeat(40));
    expect(many).toContain(
      'found 40 matches in m.js (lines 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, …)',
    );
  });

  it('bounds what it quotes', async () => {
    const long = Array.from({ length: 400 }, (_, i) => `  line ${i};`);
    const message = await refusal(
      long.map((line) => line.trim()).join('\n'),
      'x',
      long.join('\n'),
    );
    expect(message).toContain('Lines 1-400 match except for whitespace');
    expect(message.length).toBeLessThan(2400);
    expect(message.endsWith('… read the file for the rest')).toBe(true);
  });
});
