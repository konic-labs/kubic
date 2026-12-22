// Starting npm: never through a shell, and a missing or stuck npm is told apart
// from one that failed.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../test/temp-dir.js';
import { npmCommand, runNpm } from './npm.js';

afterEach(() => vi.unstubAllEnvs());

function fakeNpm(script: string): void {
  const bin = join(tempDir('npm-bin-'), 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  vi.stubEnv('PATH', `${bin}${delimiter}/usr/bin${delimiter}/bin`);
}

describe('npmCommand', () => {
  it('is npm on the PATH, and its own script beside Node on Windows', () => {
    expect(npmCommand('linux', '/usr/bin/node', () => false)).toEqual(['npm']);
    const windows = npmCommand('win32', '/node/node.exe', () => true);
    expect(windows?.[0]).toBe('/node/node.exe');
    expect(windows?.[1]).toMatch(/npm-cli\.js$/);
    expect(npmCommand('win32', '/node/node.exe', () => false)).toBeUndefined();
  });
});

describe.skipIf(process.platform === 'win32')('runNpm', () => {
  const at = { cwd: '/', timeoutMs: 4_000 };

  it('hands every argument over as it is, and gives back what npm said', async () => {
    fakeNpm('printf "%s|" "$@"; pwd; echo said >&2; exit 7');
    expect(await runNpm(['install', 'a b', '$(id)'], at)).toEqual({
      status: 7,
      stdout: 'install|a b|$(id)|/\n',
      stderr: 'said\n',
    });
  });

  it('tells a missing npm and one that never ends from a failure', async () => {
    vi.stubEnv('PATH', tempDir('no-npm-'));
    expect(await runNpm(['view'], at)).toMatchObject({ problem: 'missing' });
    fakeNpm('exec sleep 5');
    expect(await runNpm(['view'], { cwd: '/', timeoutMs: 50 })).toMatchObject({
      status: 1,
      problem: 'timeout',
    });
  });
});
