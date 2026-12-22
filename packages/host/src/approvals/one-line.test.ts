import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { describe, expect, it } from 'vitest';
import { detectTriggers, triggerContextFor } from './triggers.js';

const ctx = triggerContextFor(
  DEFAULT_PERMISSIONS,
  '/home/u/ws',
  '/home/u',
  undefined,
  undefined,
  '/tmp/kubic-a',
);
const triggers = (command: string) => detectTriggers('bash', { command }, ctx);

describe('a command over several lines, or with a copied descriptor', () => {
  it.each([
    ['rm \\\n-rf src', 'destructive-shell'],
    ['rm \\\n  -r \\\n  -f \\\n  src', 'destructive-shell'],
    ['rm 2>&1 -rf src', 'destructive-shell'],
    ['git reset \\\n  --hard', 'destructive-shell'],
    ['git \\\n  push', 'git-push'],
    ['git 2>&1 push', 'git-push'],
    ['git config \\\n  core.hooksPath x', 'kubic-state-write'],
    ['echo x > \\\n/etc/a', 'outside-write'],
    ['cp f \\\n  /etc/a', 'outside-write'],
    ['cp 2>&1 f /etc/a', 'outside-write'],
    ['echo x | tee 2>&1 /etc/a', 'outside-write'],
    ['rm 2>&- /etc/a', 'destructive-shell'],
    // Joins nothing: the command after it is its own.
    ['# why \\\ngit push', 'git-push'],
    ["cat <<'E'\n\\\nE\ngit push", 'git-push'],
    ['echo a \\\\\ngit push', 'git-push'],
  ])('asks: %j', (command, trigger) => {
    expect(triggers(command)).toContain(trigger);
  });

  it.each([
    'npm test 2>&1 | tail -20',
    'node a.js \\\n  --out dist \\\n  2>&1 | tee out.txt',
    'grep -rn \\\n  --include=*.js \\\n  timeout src >&2',
    'T=$(mktemp -d) && \\\n  cp a.js "$T/a.js" 2>&1',
    'cp a.js \\\n  b.js',
    'git log \\\n  --oneline',
  ])('does not ask: %j', (command) => {
    expect(triggers(command)).toEqual([]);
  });

  it('names each cause once', () => {
    expect(triggers('git push \\\n  origin main 2>&1')).toEqual(['git-push']);
  });
});
