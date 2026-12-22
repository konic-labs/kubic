// What a delete names decides whether it asks: its options, and where each
// target leads, read the way the shell reads the words.
import { describe, expect, it } from 'vitest';
import { defaultIsDestructive } from './detectors.js';

const destructive = (command: string) => defaultIsDestructive(command, '/work');

describe('a delete of named files in the workspace', () => {
  it.each([
    'rm my-file.txt',
    'rm .test-notes/notes.json a-rf/b.txt',
    'rmdir old-folder',
    'rm "my report-final.txt"',
    "rm 'a b.txt' c.txt",
    'rm -v a.txt',
    'rm --verbose --interactive=never a.txt',
    'rm -- -rf',
    'rm a.txt > /dev/null 2>&1',
    'rm a.txt 2>/dev/null',
    'rm "$f"',
    '(cd sub && rm a-f.txt)',
  ])('does not count as destructive: %s', (command) => {
    expect(destructive(command)).toBe(false);
  });
});

describe('a recursive or forced delete, or one outside the workspace', () => {
  it.each([
    'rm -r a',
    'rm -Rv a',
    'rm -f a.txt',
    'rm a.txt -f',
    'rm "-rf" a',
    'rm \\-rf a',
    'rm --recursive a',
    'rm --rec a',
    'rm --force a.txt',
    'rm --no-preserve-root a',
    'rm /usr/local/x',
    'rm "/usr/local/x"',
    "rm a.txt '/usr/local/x'",
    'rm /usr/"local"/x',
    'rm ../x',
    'rm "../x"',
    'rm ~/x',
    'rm ~',
    'rm ~other/x',
    'rm $HOME/x',
    'rm "$HOME/x"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'rm "${HOME}/x"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'rm ${HOME:-/}/x',
    'rm keys/server.pem',
    'rm > /dev/null /usr/local/x',
  ])('counts as destructive: %s', (command) => {
    expect(destructive(command)).toBe(true);
  });
});
