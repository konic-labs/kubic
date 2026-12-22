// A command handed to another shell (`bash -c '…'`) is judged like one typed
// directly.
import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { describe, expect, it } from 'vitest';
import { detectTriggers, triggerContextFor } from './triggers.js';

const context = triggerContextFor(DEFAULT_PERMISSIONS, '/work', '/home/u');
const triggers = (command: string) =>
  detectTriggers('bash', { command }, context).sort();

describe('a command in a nested shell', () => {
  it.each([
    [`bash -c "rm -rf /"`, 'destructive-shell'],
    [`bash -c 'rm -rf /etc'`, 'destructive-shell'],
    [`bash -lc 'rm -rf a'`, 'destructive-shell'],
    [`/bin/sh -c 'rm -rf a'`, 'destructive-shell'],
    [`bash -o pipefail -c 'rm -rf a'`, 'destructive-shell'],
    [`bash --norc -c 'rm -rf a'`, 'destructive-shell'],
    [`docker exec c sh -c 'rm -rf /etc'`, 'destructive-shell'],
    [`env -i bash -c 'rm -rf a'`, 'destructive-shell'],
    [`find . -exec sh -c 'rm -rf "$1"' _ {} +`, 'destructive-shell'],
    [`bash -c "bash -c 'rm -rf a'"`, 'destructive-shell'],
    [`bash -c "bash -c \\"rm -rf a\\""`, 'destructive-shell'],
    [`echo ok && zsh -c 'rm -rf a'`, 'destructive-shell'],
    [`bash -c 'cd .kubic && echo x > config.toml'`, 'kubic-state-write'],
    [`bash -c 'npm install left-pad'`, 'install'],
    [`bash -c 'cd /etc && echo x > a'`, 'outside-write'],
  ])('raises what it does: %s', (command, capability) => {
    expect(triggers(command)).toContain(capability);
  });

  it.each([
    `sh -c 'test "$(node cli.js 1..5)" = 15'`,
    `find . -name '*.md' -exec sh -c 'echo "--- $1"; cat "$1"' _ {} \\;`,
    `bash -c 'npm test > out.txt'`,
    `echo "bash -c is a flag" && ls`,
    `git commit -m "say bash -c 'rm -rf a'"`,
    `./publish.sh -c 'rm -rf a'`,
  ])('raises nothing: %s', (command) => {
    expect(triggers(command)).toEqual([]);
  });

  it('raises a capability once', () => {
    expect(triggers(`rm -rf a; bash -c 'rm -rf b'`)).toEqual([
      'destructive-shell',
    ]);
  });

  it.each([`sh -c '`, `sh -c "\\"`, 'sh -c "', 'sh -a ', `bash -c 'sh -c "`])(
    'stays fast on a long run of %s',
    (unit) => {
      const started = performance.now();
      triggers(unit.repeat(20_000));
      expect(performance.now() - started).toBeLessThan(2_000);
    },
  );
});
