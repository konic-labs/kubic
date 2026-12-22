import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createScratchDir } from './scratch.js';

it('makes a private folder per call and removes it with its files', () => {
  const a = createScratchDir();
  const b = createScratchDir();
  expect(a.path).not.toBe(b.path);
  if (process.platform !== 'win32') {
    expect(statSync(a.path).mode & 0o777).toBe(0o700);
  }
  writeFileSync(join(a.path, 'x'), 'x');
  a.remove();
  a.remove();
  expect(existsSync(a.path)).toBe(false);
  expect(existsSync(b.path)).toBe(true);
  b.remove();
});
