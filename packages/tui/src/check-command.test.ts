import { describe, expect, it } from 'vitest';
import { checkIn } from './check-command.js';

describe('the check in a command', () => {
  it.each([
    ['npm test', 'npm test'],
    ['npm run lint', 'npm run lint'],
    ['cd app && npm test 2>&1', 'npm test'],
    ['CI=1 npx vitest run src/a.test.ts', 'CI=1 npx vitest run src/a.test.ts'],
    ['timeout 60 python -m pytest -q', 'timeout 60 python -m pytest -q'],
    ['cargo clippy --all', 'cargo clippy --all'],
    ['node --test', 'node --test'],
    ['node --test 2>&1 > /tmp/out.txt && tail -5 /tmp/out.txt', 'node --test'],
    ['npm test >out.log 2>&1', 'npm test'],
    ['npm test -- "a > b"', 'npm test -- "a > b"'],
    ['npm run typecheck && npm test', 'npm run typecheck && npm test'],
    ['make check-all', 'make check-all'],
    ['node test/slug.js', 'node test/slug.js'],
    ['python3 -u test_slug.py', 'python3 -u test_slug.py'],
    ['bash scripts/run-tests.sh', 'bash scripts/run-tests.sh'],
    ['./node_modules/.bin/tsc -p .', './node_modules/.bin/tsc -p .'],
  ])('%s', (command, label) => {
    expect(checkIn(command)).toEqual({ label, decides: true });
  });

  it.each([
    'npm test | tail -5',
    'npm test; echo done',
    'npm test || true',
    'npm test &',
  ])('%s: its exit code is not the check’s', (command) => {
    expect(checkIn(command)).toEqual({ label: 'npm test', decides: false });
  });

  it.each([
    'git commit -m "fix; npm test passes"',
    "echo 'npm test'",
    'npm install',
    'node server.js',
    'cat test.txt',
    'node src/latest.js',
    'python3 contest.py',
    'go run main.go',
    '',
  ])('%s: no check', (command) => {
    expect(checkIn(command)).toBeUndefined();
  });

  it('cuts a long check', () => {
    const label = checkIn(`npm test -- ${'a'.repeat(90)}`)?.label ?? '';
    expect(label).toHaveLength(48);
    expect(label.endsWith('…')).toBe(true);
  });
});
