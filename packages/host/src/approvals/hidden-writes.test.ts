// Writes a command hides behind a variable, a loop, a listing or a program's
// text: reading those for what they are must never let one through.
import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { describe, expect, it } from 'vitest';
import { expectLinear } from '../../../../test/linear-time.js';
import { controlPlaneRefusal } from './control-plane.js';
import { detectTriggers, triggerContextFor } from './triggers.js';

const WORKSPACE = '/home/u/ws';
const HOME = '/home/u';
const ctx = triggerContextFor(
  DEFAULT_PERMISSIONS,
  WORKSPACE,
  HOME,
  undefined,
  undefined,
  '/tmp/kubic-a',
);

function asks(command: string): string[] {
  return detectTriggers('bash', { command }, ctx);
}

describe('a variable that names Kubic state or the git folder', () => {
  it.each([
    't=.git; echo x > $t/config',
    't=./.git; echo x > $t/config',
    't=.git && echo x > "$t/config"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax
    't=.git; cp hook ${t}/hooks/pre-commit',
    't=.git; sed -i s/a/b/ $t/config',
    't=.kubic; cp a $t/config.toml',
    't=.kubic; cp a $t/roles/r.md',
  ])('asks for %s', (command) => {
    expect(asks(command)).toContain('kubic-state-write');
  });

  it.each(['t=.kubic; echo x > $t/journal/a', 't=.kubic; rm $t/journal/a'])(
    'refuses %s',
    (command) => {
      expect(
        controlPlaneRefusal('bash', { command }, WORKSPACE, { home: HOME }),
      ).toBeDefined();
    },
  );

  it('does not take a loop over every file for one over the state', () => {
    const command = 'mkdir t; cd t; for f in *; do rm "$f"; done';
    expect(
      controlPlaneRefusal('bash', { command }, WORKSPACE, { home: HOME }),
    ).toBeUndefined();
    expect(asks(command)).toEqual([]);
  });

  it('leaves other hidden folders alone', () => {
    expect(asks('t=.github; echo x > $t/a.yml')).toEqual([]);
  });
});

describe('a loop whose words reach further than they look', () => {
  it.each([
    'for f in {a,/etc/passwd}; do echo x > $f; done',
    'for d in {a,.git}; do echo x > $d/config; done',
    'for d in {.git,a}; do echo x > $d/config; done',
    'shopt -s dotglob; for f in *; do echo x > "$f/config"; done',
    'GLOBIGNORE=x; for f in *; do echo x > "$f/config"; done',
    'sed -i s/a/b/ $(grep -rl a {src,/etc})',
    'find() { echo /etc/passwd; }; sed -i s/a/b/ $(find src -name x)',
    'alias grep=cat; sed -i s/a/b/ $(grep -rl a src)',
  ])('asks for %s', (command) => {
    expect(asks(command)).toContain('outside-write');
  });

  it.each([
    'for f in src/{a,b}.js; do sed -i s/a/b/ "$f"; done',
    "sed -i 's/find()/seek()/' $(grep -rl 'seek' src lib)",
  ])('lets %s run', (command) => {
    expect(asks(command)).toEqual([]);
  });
});

describe('a target whose braces hold a path of its own', () => {
  it.each([
    'touch {a,/etc/x}',
    'echo x > {a,/etc/x}',
    'cp a {b,/etc/x}',
    'tee {a,~/x} < a',
    'touch src/{a,../../x}',
    'sed -i s/a/b/ {src,/etc}/x',
  ])('asks for %s', (command) => {
    expect(asks(command)).toContain('outside-write');
  });

  it('asks for a brace that names the git folder', () => {
    expect(asks('touch {a,.git/x}')).toContain('kubic-state-write');
  });

  it('lets braces of the workspace run', () => {
    expect(asks('mkdir -p src/{a,b}/{c,d}; touch src/{a,b}/x')).toEqual([]);
  });
});

describe('a write after a quoted substitution', () => {
  it.each([
    't="$(mktemp -d)"; ln -s f /etc/x',
    'd="$(date)"; touch /etc/x',
    'echo "`date`"; touch /etc/x',
    'echo "a $(date) it\'s $(date)" && touch /etc/x',
    'echo "$(echo "$(date)")"; mkdir /etc/x',
  ])('asks for %s', (command) => {
    expect(asks(command)).toContain('outside-write');
  });

  it('reads the text around it as text', () => {
    expect(asks('echo "$(date)" "; touch /etc/x"')).toEqual([]);
  });
});

describe('a long command', () => {
  it.each(['0', '{a,', '${', '${{0-', '\\"', '"'])(
    'is judged at once when it repeats %s',
    (piece) => {
      // It took a quarter of a minute when a pattern started over at every piece.
      expectLinear(
        (length) => asks(`rm ${piece.repeat(length / piece.length)}`),
        48_000,
      );
    },
  );
});

describe('program text that runs shell commands', () => {
  it.each([
    `python3 -c "import os; os.system('echo x > /etc/hosts')"`,
    `python3 -c "import os; os.popen('echo x > /etc/hosts')"`,
    `python3 -c "import subprocess as s; s.run('echo x > /etc/hosts', shell=True)"`,
    `node -e "require('child_process').execSync('echo x > /etc/passwd')"`,
    "bun -e 'await Bun.$`echo x > /etc/hosts`'",
    `perl -e 'system("echo x > /etc/passwd")'`,
    "perl -e '`echo x > /etc/passwd`'",
    `perl -e 'exec "echo x > /etc/passwd"'`,
    `perl -e 'open(F,"|-","tee /etc/passwd")'`,
    `ruby -e '%x(echo x > /etc/passwd)'`,
    `ruby -e 'IO.popen("tee /etc/x","w")'`,
    'python3 - <<\'EOF\'\nimport os\nos.system("echo x > /etc/passwd")\nEOF',
  ])('asks for %s', (command) => {
    expect(asks(command)).toContain('outside-write');
  });

  it.each([
    "cat > s.sh <<'EOF'\necho x > /etc/passwd\nEOF",
    "cat <<'EOF' > s.sh\necho x > /etc/passwd\nEOF",
    "cat > deploy <<'EOF'\n#!/usr/bin/env bash\necho x > /etc/passwd\nEOF",
    "cat > deploy <<'EOF'\necho x > /etc/passwd\nEOF\nchmod +x deploy; ./deploy",
    "cat > Makefile <<'EOF'\nall:\n\techo x > /etc/passwd\nEOF",
    "cat > deploy <<'EOF'\necho x > /etc/passwd\nEOF\nbash deploy",
    "cat > deploy <<'EOF'\necho x > /etc/passwd\nEOF\n. ./deploy",
    "cat() { bash; }; cat <<'EOF'\necho x > /etc/passwd\nEOF",
  ])('asks for the shell script in %s', (command) => {
    expect(asks(command)).toContain('outside-write');
  });

  it.each([
    `node -e 'console.log([1].map((x) => /a/.exec(x)))'`,
    "cat > a.js <<'EOF'\n#!/usr/bin/env node\nconst f = (x) => /a/.test(x);\nEOF\nchmod +x a.js && node a.js",
    "cat > a.test.js <<'EOF'\ntest('a', () => /a/);\nEOF\nnode a.test.js",
  ])('lets %s run', (command) => {
    expect(asks(command)).toEqual([]);
  });
});

describe('rm options the words hide', () => {
  it.each(["rm $'-rf' src", 'rm $"-rf" src', 'rm {-rf,src}'])(
    'asks for %s',
    (command) => {
      expect(asks(command)).toContain('destructive-shell');
    },
  );

  it.each(['rm my-file.txt {a,b}.txt', 'rm a-{r,f}.txt'])(
    'lets %s run',
    (command) => {
      expect(asks(command)).toEqual([]);
    },
  );
});
