// What an ask points at in a command, and the version of it that needs no ask.
import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { describe, expect, it } from 'vitest';
import { commandCause, scratchVersion } from './cause.js';
import type { Capability } from './policy.js';
import { detectTriggers, triggerContextFor } from './triggers.js';

const SCRATCH = '/var/folders/k/kubic-Ab12';
const found = (command: string): Capability[] =>
  detectTriggers(
    'bash',
    { command },
    triggerContextFor(
      DEFAULT_PERMISSIONS,
      '/work/acme-web',
      '/home/me',
      undefined,
      undefined,
      SCRATCH,
    ),
  );

// The command with the marked words in [] and each part on a line of its own.
function shown(command: string, capability: Capability): string | undefined {
  const cause = commandCause(command, (part) =>
    found(part).includes(capability),
  );
  if (cause === undefined) return undefined;
  let out = '';
  for (let at = 0; at <= command.length; at += 1) {
    if (cause.hits.some(([, end]) => end === at)) out += ']';
    if (cause.breaks.includes(at)) out += '\n';
    if (cause.hits.some(([start]) => start === at)) out += '[';
    out += command[at] ?? '';
  }
  return out;
}

describe('the cause of an ask', () => {
  it.each<[string, Capability, string]>([
    [
      'npm run build && node cli.js report > /tmp/r.txt && head -4 /tmp/r.txt',
      'outside-write',
      'npm run build && \nnode cli.js report [> /tmp/r.txt] && \nhead -4 /tmp/r.txt',
    ],
    [
      'npm test; rm -rf dist; ls',
      'destructive-shell',
      'npm test; \n[rm -rf] dist; \nls',
    ],
    ['rm -rf dist', 'destructive-shell', '[rm -rf] dist'],
    [
      'git add . && git push origin main',
      'git-push',
      'git add . && \n[git push] origin main',
    ],
    // A folder change before it counts, and is not the cause.
    [
      'cd .. && echo hi > notes.txt',
      'outside-write',
      'cd .. && \necho hi [> notes.txt]',
    ],
    // Two targets of one part: the part.
    [
      'ls && cp a /etc/b > /etc/c',
      'outside-write',
      'ls && \n[cp a /etc/b > /etc/c]',
    ],
    // Each part that asks.
    [
      'rm -rf a && ls && rm -rf b',
      'destructive-shell',
      '[rm -rf] a && \nls && \n[rm -rf] b',
    ],
  ])('%s', (command, capability, expected) => {
    expect(shown(command, capability)).toBe(expected);
  });

  it('does not take text in quotes or a substitution apart', () => {
    expect(
      shown(
        'git commit -m "a; b && c" && echo $(date; id) > /tmp/x',
        'outside-write',
      ),
    ).toBe('git commit -m "a; b && c" && \necho $(date; id) [> /tmp/x]');
  });

  it.each([
    // The parts of a here-document are not commands.
    'cat <<EOF > /tmp/x\na && b\nEOF',
    'echo "open && rm -rf dist',
    `rm -rf dist ${'x '.repeat(3000)}`,
  ])('points at nothing it cannot read: %#', (command) => {
    expect(shown(command, 'destructive-shell')).toBeUndefined();
    expect(shown(command, 'outside-write')).toBeUndefined();
  });

  it('points at nothing when parts beside the marked one ask together', () => {
    const together = 't=/etc; echo x > $t/a; echo y > /tmp/b';
    const cause = shown(together, 'outside-write');
    // Either every cause is marked, or none.
    expect(cause === undefined || cause.includes('[> $t/a]')).toBe(true);
    // One part asks alone, two others only as a pair.
    const asks = (command: string): boolean =>
      command.includes('alone') || /one.*two/u.test(command);
    expect(commandCause('one; two; alone', asks)).toBeUndefined();
    expect(commandCause('one; alone', asks)?.hits).toHaveLength(1);
  });

  it('stops looking for the words of a very long chain', () => {
    let checks = 0;
    const command = Array.from({ length: 24 }, () => `rm ${'x '.repeat(50)}`);
    const cause = commandCause(command.join('; '), () => {
      checks += 1;
      return checks < 24 * 60;
    });
    expect(checks).toBeLessThan(200);
    expect(cause === undefined || cause.hits.length === 24).toBe(true);
  });

  it('points at nothing when no part asks by itself', () => {
    expect(
      commandCause('a && b', (command) => command === 'a && b'),
    ).toBeUndefined();
  });
});

describe('the version of a command that writes to the session’s own folder', () => {
  const none = (_path: string): boolean => false;
  const version = (command: string, exists = none) =>
    scratchVersion(command, found, exists);

  it('moves a file it makes in /tmp, wherever the command names it', () => {
    expect(version('node cli.js > /tmp/r.txt && head -4 "/tmp/r.txt"')).toEqual(
      {
        command: 'node cli.js > $TMPDIR/r.txt && head -4 "$TMPDIR/r.txt"',
        path: '$TMPDIR/r.txt',
      },
    );
  });

  it('moves a folder it makes, with what it puts there', () => {
    expect(
      version('mkdir -p /tmp/out && cp a.js /tmp/out/a.js && ls /tmp/out'),
    ).toEqual({
      command:
        'mkdir -p $TMPDIR/out && cp a.js $TMPDIR/out/a.js && ls $TMPDIR/out',
      path: '$TMPDIR/out',
    });
  });

  it('names the folder when there are several files', () => {
    expect(version('echo a > /tmp/a; echo b > /tmp/b')?.path).toBe('$TMPDIR');
  });

  it('leaves what the command only reads where it is', () => {
    expect(version('cp /tmp/in.txt out.txt')).toBeUndefined();
    expect(version('sort /tmp/in.txt > /tmp/out.txt')?.command).toBe(
      'sort /tmp/in.txt > $TMPDIR/out.txt',
    );
  });

  it.each([
    // Still asks: for another path, or for something else.
    'echo a > /etc/a && echo b > /tmp/b',
    'curl -s https://example.com > /tmp/page',
    'rm -rf dist && echo a > /tmp/a',
    // The shell would not expand the variable, or not to this folder.
    "echo a > '/tmp/a'",
    'sudo tee /tmp/a',
    "bash -c 'echo a > /tmp/a'",
    // Its folder would not be there.
    'cp a.js /tmp/kept/a.js',
    'cp a.js /tmp',
    'echo a > a.txt',
    // The variable is not the session's folder there, or the path leaves it.
    'TMPDIR=/etc; echo a > /tmp/a',
    'TMPDIR=/etc && echo a > /tmp/a',
    'export TMPDIR=$HOME; echo a > /tmp/a',
    'unset TMPDIR; echo a > /tmp/a',
    'read TMPDIR; echo a > /tmp/a',
    'for TMPDIR in /etc /usr; do echo a > /tmp/a; done',
    'mkdir /tmp/x && echo a > /tmp/x/../../y',
    'echo a > /tmp/../etc/a',
    'ssh host "echo a > /tmp/a"',
    'env -i sh -c "echo a > /tmp/a"',
    'env TMPDIR=/etc sh -c "echo a > /tmp/a"',
  ])('has none for: %s', (command) => {
    expect(version(command)).toBeUndefined();
  });

  it('has none when the file is there already: the command may need it', () => {
    const seen: string[] = [];
    const exists = (path: string): boolean => {
      seen.push(path);
      return true;
    };
    expect(version('echo a >> /tmp/log', exists)).toBeUndefined();
    expect(seen).toEqual(['/tmp/log']);
  });
});
