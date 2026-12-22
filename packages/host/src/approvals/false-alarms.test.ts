// Commands an agent runs all day that raise nothing, next to the ones that look
// like them and do.
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectTriggers, triggerContextFor } from './triggers.js';

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kubic-alarms-')));
  mkdirSync(join(root, 'repo/src'), { recursive: true });
  mkdirSync(join(root, 'away'));
  symlinkSync(tmpdir(), join(root, 'link'));
  writeFileSync(join(root, 'file'), '');
  return root;
}

const root = project();
const raised = (command: string, workspace = root) =>
  detectTriggers(
    'bash',
    { command },
    triggerContextFor(DEFAULT_PERMISSIONS, workspace, '/home/u'),
  );

afterEach(() => vi.unstubAllEnvs());

describe('a write after `cd` into a folder of the workspace', () => {
  it.each([
    'cd repo && echo x > ../ANSWER.txt',
    "cd repo && git add -A && git commit -m 'fix: sum' && printf '%s\\n' x > ../ANSWER.txt && cat ../ANSWER.txt",
    'cd repo/src && node a.js 2>&1 | tee ../../out.txt',
    'cd repo; cp a.txt ../b.txt',
    'cd repo\necho x > ../a.txt',
    'cd ./repo/ && echo x > ../a.txt',
  ])('is judged where it lands: %s', (command) => {
    expect(raised(command)).toEqual([]);
  });

  it.each([
    'cd repo && echo x > ../../a.txt',
    'cd repo/src && echo x > ../../../a.txt',
    'cd repo && echo x > /etc/a.txt',
    'cd repo && echo x > ~/a.txt',
    'cd repo && echo x > "$OUT"',
    // The folder is not there, is a file, or a link leads out of the workspace.
    'cd nowhere && echo x > ../a.txt',
    'cd nowhere; echo x > ../a.txt',
    'cd file; echo x > ../a.txt',
    'cd link && echo x > ../a.txt',
    // Something else moves on, or the `cd` is not the shell's own.
    'cd repo && cd .. && echo x > ../a.txt',
    'cd repo && cd - && echo x > ../a.txt',
    'cd repo && popd; echo x > ../a.txt',
    'cd repo && eval "$MOVE"; echo x > ../a.txt',
    'cd repo && . ./move.sh && echo x > ../a.txt',
    'cd repo && source move.sh && echo x > ../a.txt',
    'cd repo && true & echo x > ../a.txt',
    'cd repo & echo x > ../a.txt',
    'cd repo | echo x > ../a.txt',
    'cd repo || echo x > ../a.txt',
    '(cd repo); echo x > ../a.txt',
    'false && cd repo; echo x > ../a.txt',
    'cd $DIR && echo x > ../a.txt',
    'cd && echo x > ../a.txt',
    'cd repo extra; echo x > ../a.txt',
  ])('still asks: %s', (command) => {
    expect(raised(command)).toContain('outside-write');
  });

  it('is not trusted when CDPATH may lead the `cd` elsewhere', () => {
    vi.stubEnv('CDPATH', '/srv');
    expect(raised('cd repo && echo x > ../a.txt')).toEqual(['outside-write']);
  });

  it('is judged as typed in a workspace reached through a link', () => {
    symlinkSync(root, join(root, 'away/self'));
    expect(
      raised('cd repo && echo x > ../a.txt', join(root, 'away/self')),
    ).toEqual(['outside-write']);
  });
});

describe('program text', () => {
  // biome-ignore-start lint/suspicious/noTemplateCurlyInString: it is JavaScript in a shell command
  it.each([
    "cat > a.js <<'EOF'\nconst f = (a) => /etc/.test(a) ? `<b>${a}</b>` : a;\nEOF",
    "node --input-type=module - <<'EOF'\nconst s = (t) => ${t};\nlog('a\\nc');\nEOF",
    'python3 - <<EOF\nprint(3 >/2)\nEOF',
    "node -e 'const f = (a) => /x/.test(a); console.log(f(1))'",
    'node -e "console.log(\'a\\nc\')" 2>&1 | head -5',
    "python3 -c 'print(a >/b)'",
    "node - <<'EOF'\nconst re = /a|b/; const f = (a) => `${a || re}`;\nEOF",
  ])('raises nothing: %s', (command) => {
    expect(raised(command)).toEqual([]);
  });
  // biome-ignore-end lint/suspicious/noTemplateCurlyInString: it is JavaScript in a shell command

  it.each([
    ["cat > /etc/a.js <<'EOF'\nx\nEOF", 'outside-write'],
    ["cat <<'EOF' > ../a.js\nx\nEOF", 'outside-write'],
    ["cat > a.js <<'EOF'\nx\nEOF\necho x > /etc/a", 'outside-write'],
    ["bash <<'EOF'\necho x > /etc/a\nEOF", 'outside-write'],
    ["cat <<'EOF' | bash\necho x > /etc/a\nEOF", 'outside-write'],
    ["{\ncat <<'EOF'\necho x > /etc/a\nEOF\n} | sh", 'outside-write'],
    ["bash <(cat <<'EOF'\necho x > /etc/a\nEOF\n)", 'outside-write'],
    ["sh -c $(cat <<'EOF'\necho x > /etc/a\nEOF\n)", 'outside-write'],
    ["eval $(cat <<'EOF'\necho x > /etc/a\nEOF\n)", 'outside-write'],
    ["node -e 'console.log(`echo x > /etc/a`)' | sh", 'outside-write'],
    ["node -e 'log(`echo x > /etc/a`)' | head -1 | sh", 'outside-write'],
    ["cat <<'EOF' |& sh\\necho x > /etc/a\\nEOF", 'outside-write'],
    ["bash -c 'echo x > /etc/a'", 'outside-write'],
    ["ssh host <<'EOF'\necho x > /etc/a\nEOF", 'outside-write'],
    ["node - <<'EOF'\nexec('curl example.com')\nEOF", 'network'],
    ["node - <<'EOF'\nexec('nc -l 1')\nEOF", 'network'],
    ['\\nc -l 1', 'network'],
    ["python3 - <<'EOF'\nos.system('rm -rf /')\nEOF", 'destructive-shell'],
  ])('still raises: %s', (command, capability) => {
    expect(raised(command)).toContain(capability);
  });
});

describe('a commit message that names a command', () => {
  it.each([
    'git commit -m "docs: say when npm install runs"',
    'git commit -m "docs: git push --force-with-lease; never sudo"',
    'git commit -m "feat: write the report > /tmp/report.txt"',
    'git commit -m "docs: kubectl apply, step by step"',
    'cd repo && git commit -m "fix: restore the total"',
    'git log --oneline --grep "npm install"',
  ])('raises nothing: %s', (command) => {
    expect(raised(command)).toEqual([]);
  });

  it.each([
    ['git commit -m "x" && npm install left-pad', 'install'],
    ['git commit -m "x" && git push', 'git-push'],
    ['git commit -m "x" > /etc/log', 'outside-write'],
    ['git commit -m "$(rm -rf /)"', 'destructive-shell'],
    ['git commit -m "x"; sudo true', 'privilege-escalation'],
  ])('still raises: %s', (command, capability) => {
    expect(raised(command)).toContain(capability);
  });
});

describe('a write into the folder for temporary files', () => {
  const scratch = '/tmp/kubic-abc123';
  const inScratch = (command: string) =>
    detectTriggers(
      'bash',
      { command },
      triggerContextFor(
        DEFAULT_PERMISSIONS,
        root,
        '/home/u',
        undefined,
        undefined,
        scratch,
      ),
    );

  it.each([
    'node a.js > $TMPDIR/out.txt 2>&1; tail -3 $TMPDIR/out.txt',
    'node a.js > "$TMPDIR/out.txt"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'cp a.json "${TMPDIR}/b.json"',
    'cd "$TMPDIR" && echo x > a.json',
    `echo x > ${scratch}/a.txt`,
    'T=$(mktemp -d); cd "$T"; echo x > a.json',
    't="$(mktemp -d)" && cp a.json "$t/a.json" && node b.js "$t"',
    'f=$(mktemp); node a.js > "$f"; cat "$f"',
    'T=$(mktemp -d "$TMPDIR/notes.XXXXXX") && cd "$T" && echo x > a',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'cd repo && d=$(mktemp -d "${TMPDIR:-/tmp}/eval.XXXXXX"); for c in a b; do echo $c > "$d/$c"; done',
    'T=$(mktemp -d)\nset -e\nfor f in "$T"/*; do cp "$f" "$T/b"; done\ncd /\nrm -rf "$T"',
    'rm -rf "$TMPDIR/a" $TMPDIR/b',
    'd=$(mktemp -d); echo x > "$d/a.json"; rm "$d/a.json"; rmdir "$d"',
    'T=.check\nmkdir "$T"\ncp a.mjs "$T/"\ncd "$T"\necho x > b',
    'F=.check.json; echo {} > "$F"; rm "$F"',
    'npm test && T=$(mktemp -d) && node a.js 2>&1 | tee "$T/out"',
    'T=$TMPDIR/both.json; echo 1 > "$T"; node a.js "$T"; rm "$T"',
    'T="$TMPDIR/old.json"; U="$TMPDIR/new.json"; echo 1 > "$T"; cp "$T" "$U"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'T=${TMPDIR:-/tmp}/a; mkdir -p "$T"; echo 1 > "$T/b"; rm -rf "$T"',
    `D=${root}/repo/src; echo x > "$D/../a.txt"`,
    // The braces, quotes and here-documents before the step are only text.
    `printf '{"a":1}' > a.json; T=b.json; echo 1 > $T; rm $T`,
    `echo "it's (fine)"; T=b.json; echo 1 > "$T"`,
    `cat > a.js <<'EOF'\nif (a) { b(); }\n# it's\nEOF\nT=b.json; echo 1 > "$T"`,
    `# it's a check (of b)\nT=b.json; echo 1 > "$T"`,
    'npm test 2>&1 | tail -3\nT=b.json && node a.js > "$T" 2>&1 && cat "$T"',
    'node server.js &\nT=b.json; echo 1 > "$T"',
    '[[ -d src ]] || exit 1\nT=b.json; echo 1 > "$T"',
  ])('does not ask: %s', (command) => {
    expect(inScratch(command)).toEqual([]);
  });

  it.each([
    'echo x > /tmp/a.txt',
    'echo x > /tmp/kubic-abc1234/a.txt',
    'echo x > $TMPDIR/../a.txt',
    'cd $TMPDIR && echo x > ../a.txt',
    'TMPDIR=/etc; echo x > $TMPDIR/a.txt',
    'T=$(mktemp -d); T=/etc; echo x > $T/a.txt',
    'false && T=$(mktemp -d); echo x > $T/a.txt',
    'if false; then\nT=$(mktemp -d)\nfi\necho x > $T/a.txt',
    '(T=$(mktemp -d)); echo x > $T/a.txt',
    'echo x > $T/a.txt; T=a',
    'T=a echo x > $T/a.txt',
    'npm test && T=$(mktemp -d) && node a.js; echo x > "$T/out"',
    'npm test && T=$(mktemp -d) & echo x > "$T/out"',
    `D=${root}/repo/src; echo x > '$D/../../a.txt'`,
    'T=a; for T in /etc; do echo x > $T/a.txt; done',
    'T=a; eval "$MORE"; echo x > $T/a.txt',
    'T=a; . ./more.sh; echo x > $T/a.txt',
    'T=..; echo x > $T/a.txt',
    'T=/etc; echo x > $T/a.txt',
    'T=$(mktemp -d); read T < f; echo x > $T/a.txt',
    'T=$(mktemp -d /etc/x.XXX); echo x > $T/a.txt',
    'T=$(mktemp -d); echo x > $U/a.txt',
    'echo x > $T/a.txt',
    `T='$TMPDIR/a'; echo x > "$T/b"`,
    'T=$TMPDIR/..; echo x > "$T/b"',
    'T=$TMPDIR; echo x > "$T/../b"',
    'T=$TMPDIR/a; T=/etc; echo x > "$T/b"',
    'TMPDIR=/etc; T=$TMPDIR/a; echo x > "$T/b"',
    'T=$HOME/a; echo x > "$T/b"',
    // Text that reads like a step sets nothing.
    `echo 'a; T=a; b'; echo x > "$T/a.txt"`,
    `echo "a; T=a; b"; echo x > "$T/a.txt"`,
    `echo "$(echo "; T=a; ")"; echo x > "$T/a.txt"`,
    'echo `true; T=a; true`; echo x > "$T/a.txt"',
    `cat > a.sh <<E\nT=a\nE\necho x > "$T/a.txt"`,
    `cat > a.sh <<-'E'\n\tT=a\n\tE\necho x > "$T/a.txt"`,
    `cat <<E <<F\nE\nT=a\nF\necho x > "$T/a.txt"`,
    `cat > a.sh <<E\n\tE\nT=a\nE\necho x > "$T/a.txt"`,
    `cat > a.sh <<-E\n  E\nT=a\n\tE\necho x > "$T/a.txt"`,
    `cat > a.sh <<E\nE \nT=a\nE\necho x > "$T/a.txt"`,
    // The step is part of what stands before it, and may not run.
    'true ||\nT=a\necho x > "$T/a.txt"',
    'false && # why\n\nT=a\necho x > "$T/a.txt"',
    'true |\nT=a\necho x > "$T/a.txt"',
    'true |&\nT=a\necho x > "$T/a.txt"',
    'true || cat <<E ||\nE\nT=a\necho x > "$T/a.txt"',
    'echo x\\\nT=a\necho x > "$T/a.txt"',
    'echo x | \\\n# why\nT=a\necho x > "$T/a.txt"',
    '[[ a &&\nT=a && b ]]\necho x > "$T/a.txt"',
    '[[ a \nT=a || b ]]\necho x > "$T/a.txt"',
    'echo \\; T=a; echo x > "$T/a.txt"',
    'echo \\&& T=a; echo x > "$T/a.txt"',
    // The whole chain runs in a shell of its own.
    'T=a && sleep 1 & echo x > "$T/a.txt"',
    'T=a || true & echo x > "$T/a.txt"',
    'T=a && echo \\>& echo x > "$T/a.txt"',
    'T=a || echo \\&& echo x > "$T/a.txt"',
    `cat > a.sh <<E.x\nE\nT=a\nE.x\necho x > "$T/a.txt"`,
    `cat > a.sh <<E-1\nE\nT=a\nE-1\necho x > "$T/a.txt"`,
    `echo $((1<<a))\nif false; then\na\nT=a\nfi\necho x > "$T/a.txt"`,
    `echo $((1<<a\n))\nif false; then\na\nT=a\nfi\necho x > "$T/a.txt"`,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'echo ${#a}; if false; then\nT=a\nfi\necho x > "$T/a.txt"',
    `cat <<< "E"; echo '\n; T=a; '; echo x > "$T/a.txt"`,
    'ls # a; T=a; b\necho x > "$T/a.txt"',
    `ls # it's; T=a; it's\necho x > "$T/a.txt"`,
    `echo $'a\\'; T=a; \\'b'; echo x > "$T/a.txt"`,
    `echo "; for T in a b; do "; echo x > "$T/a.txt"; echo "; done"`,
    `cat <<E\nfor T in a b; do\nE\necho x > "$T/a.txt"\ncat <<E\ndone\nE`,
  ])('asks: %s', (command) => {
    expect(inScratch(command)).toEqual(['outside-write']);
  });

  it('reads a command full of variables quickly', () => {
    const many = Array.from({ length: 10_000 }, (_, at) => `v${at}=b;`);
    const started = performance.now();
    expect(inScratch(`${many.join('')} echo x > "$v1/a"`)).toEqual([
      'outside-write',
    ]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  // The variable is empty, or names another folder, by the time it is used.
  it.each([
    'unset TMPDIR; ',
    'export TMPDIR; TMPDIR=/etc; ',
    'read -r TMPDIR < f; ',
    'mapfile TMPDIR < f; ',
    'printf -v TMPDIR %s /etc; ',
    'declare -n r=TMPDIR; r=/etc; ',
    'env -u TMPDIR ',
    'env -i ',
    '. ./env; ',
    'for TMPDIR in /etc; do :; done; ',
  ])('trusts no $TMPDIR after: %s', (before) => {
    expect(inScratch(`${before}rm -rf "$TMPDIR/a"`)).toEqual([
      'destructive-shell',
    ]);
    expect(inScratch(`${before}echo x > "$TMPDIR/a"`)).toEqual([
      'outside-write',
    ]);
    expect(inScratch(`${before}t=$(mktemp -d); echo x > "$t/a"`)).toEqual([
      'outside-write',
    ]);
  });

  it.each([
    `docker exec c sh -c 'rm -rf "$TMPDIR/a"'`,
    `docker exec -i c sh <<'EOF'\nrm -rf "$TMPDIR/a"\nEOF`,
    `env -i bash -c 'rm -rf "$TMPDIR/a"'`,
    `bash -c 'rm -rf "$TMPDIR/a"'`,
    `echo 'it' ; sh -c 'rm -rf $TMPDIR/a'`,
  ])('trusts no $TMPDIR that another shell expands: %s', (command) => {
    expect(inScratch(command)).toEqual(['destructive-shell']);
  });

  it('trusts it between quoted words', () => {
    expect(inScratch(`echo 'a' > "$TMPDIR/a"; grep 'b' "$TMPDIR/a"`)).toEqual(
      [],
    );
    expect(inScratch(`t=$(mktemp); echo 'a' > "$t"; rm "$t"`)).toEqual([]);
  });

  it.each([
    'rm -rf "$TMPDIR/a" b',
    'rm -rf $TMPDIR/../a',
    'rm -rf "$T"',
    'T=.check; rm -rf "$T"',
    'T=..; rm "$T/a"',
    'find $TMPDIR -delete',
    // An empty variable would make these a delete from the root.
    'T=$(mktemp -d); rm -rf "$T"/*',
    'T=$(mktemp -d); rm -rf "$T/home"',
    'D=/etc; rm "$D/a"',
    'D=~/a; rm "$D/b"',
  ])('asks about the delete: %s', (command) => {
    expect(inScratch(command)).toEqual(['destructive-shell']);
  });
});

describe('a loop over files of the workspace', () => {
  const context = triggerContextFor(DEFAULT_PERMISSIONS, root, '/home/u');
  const raisedIn = (command: string) =>
    detectTriggers('bash', { command }, context);

  it.each([
    `for f in src/jobs/*.js; do sed -i 's/a/b/' "$f"; done`,
    `for f in a.js src/b.js ./c.js; do echo x >> $f; done`,
    `for f in src/*.js\ndo\n  cp "$f" "$f.bak"\n  perl -pi -e 's/a/b/' "$f"\ndone`,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'cd repo && for f in f0{1,2}.js; do sed -i s/a/b/ "${f}"; done',
    `for f in a b; do for g in c d; do cat "$g" >> "$f"; done; done`,
    `for f in a b; do for g in c d; do cat "$f" >> "$g"; done; done`,
    `for f in a.js b.js; do sed -i s/a/b/ "$f"; done\nfor f in c.js; do sed -i s/c/d/ "$f"; done\nnpm test`,
    `for f in a.js; do echo 1 >> "$f"; done; for f in a.js; do echo 2 >> "$f"; done`,
    `for f in a b; do for f in c; do echo x >> "$f"; done; echo x >> "$f"; done`,
  ])('raises nothing: %s', (command) => {
    expect(raisedIn(command)).toEqual([]);
  });

  it.each([
    `for f in /etc/*; do sed -i s/a/b/ "$f"; done`,
    `for f in a.js /etc/passwd; do echo x >> "$f"; done`,
    `for f in ../*.js; do echo x >> "$f"; done`,
    `for f in src/../../a; do echo x >> "$f"; done`,
    `for f in ~/a; do echo x >> "$f"; done`,
    `for f in $FILES; do echo x >> "$f"; done`,
    `for f in $(cat list); do echo x >> "$f"; done`,
    `for f in a.js; do f=/etc/a; echo x >> "$f"; done`,
    `for f in a.js; do read f < list; echo x >> "$f"; done`,
    // After or before the loop the name may stand for nothing.
    `for f in a.js; do :; done; echo x >> "$f/a"`,
    `echo x >> "$f/a"; for f in a.js; do :; done`,
    `for f in a.js; do :; done; for f in /etc/a; do echo x >> "$f"; done`,
    `for f in /etc/a; do :; done; for f in a.js; do :; done; echo x >> "$f"`,
    `for f in a.js; do for f in /etc/a; do :; done; echo x >> "$f"; done`,
    `for f in a.js; do :; done; echo x >> "$f/a"; for f in b.js; do :; done`,
    `for f in a.js; do sh -c 'echo x > "$f/a"'; done`,
  ])('still asks: %s', (command) => {
    expect(raisedIn(command)).toEqual(['outside-write']);
  });

  it.each([
    'a',
    'a ',
    'a.',
    '{a,',
    'for f in a; do ',
    'for f in a; do echo $f; done;',
    'for f in a a a ',
  ])('stays fast on a long run of %s', (unit) => {
    const started = performance.now();
    raisedIn(`for f in ${unit.repeat(12_000)} $f`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it.each([
    `for f in .kubic/*; do echo x >> "$f"; done`,
    `for f in a.js .git/config; do echo x >> "$f"; done`,
    `for f in .kub*/config.toml; do echo x >> "$f"; done`,
  ])('does not pass for a write of state: %s', (command) => {
    expect(raisedIn(command)).not.toEqual([]);
  });
});

describe('files a command finds below the workspace', () => {
  const context = triggerContextFor(DEFAULT_PERMISSIONS, root, '/home/u');
  const raisedIn = (command: string) =>
    detectTriggers('bash', { command }, context);

  it.each([
    `perl -pi -e 's/\\bold(?!:)/new/g' $(find src test docs -type f)`,
    `files=$(find src test -type f -name '*.js')\nperl -pi -e 's/a/b/' $files && npm test`,
    `sed -i 's/a/b/' $(grep -rl old src docs)`,
    `sed -i 's/a/b/' $(grep -rlw --include='*.ts' 'old name' src | grep -v bus.js | sort -u)`,
    `sed -i 's/a/b/' $(rg -l old src)`,
    `sed -i 's/a/b/' $(git ls-files src)`,
    `for f in $(grep -rl old src); do sed -i s/a/b/ "$f"; done`,
    `sed -i 's/a/b/' $(find src \\( -name '*.js' -o -name '*.ts' \\) -not -path 'src/vendor/*')`,
  ])('raises nothing: %s', (command) => {
    expect(raisedIn(command)).toEqual([]);
  });

  it.each([
    `sed -i s/a/b/ $(find /etc -type f)`,
    `sed -i s/a/b/ $(find ~/x -type f)`,
    `sed -i s/a/b/ $(find .. -type f)`,
    `sed -i s/a/b/ $(find src ../other -type f)`,
    `sed -i s/a/b/ $(find $DIR -type f)`,
    `sed -i s/a/b/ $(find "$HOME" -type f)`,
    // With no folder it starts in this one, \`.git\` and \`.kubic\` included.
    `sed -i s/a/b/ $(find . -type f)`,
    `sed -i s/a/b/ $(find -type f)`,
    `sed -i s/a/b/ $(grep -rl old)`,
    `sed -i s/a/b/ $(grep -rl old .)`,
    // Not a listing of files, or one that writes.
    `sed -i s/a/b/ $(grep -r old src)`,
    `sed -i s/a/b/ $(find src -printf '/etc/%f ')`,
    `sed -i s/a/b/ $(find src -fprint x)`,
    `sed -i s/a/b/ $(grep -rl old src | sed 's#^#/etc/#')`,
    `sed -i s/a/b/ $(cat list)`,
    `sed -i s/a/b/ $(find src -type f; echo /etc/a)`,
    `sed -i s/a/b/ $(find src -type f)/../../../a`,
    `cd /etc && sed -i s/a/b/ $(find src -type f)`,
  ])('still asks: %s', (command) => {
    expect(raisedIn(command)).toContain('outside-write');
  });

  // A folder whose name ends in a space can make one path read as two.
  it.each([
    `rm $(find src -name '*.tmp')`,
    `rm -rf $(find src -type d -name build)`,
    `mv $(find src -name '*.tmp') old`,
    `x=$(find src -name '*.tmp'); rm $x`,
  ])('changes nothing for a delete or a move: %s', (command) => {
    expect(raisedIn(command)).toEqual(
      raisedIn(command.replaceAll('$(find src', '$(unknown src')),
    );
  });

  it.each(['$(find ', '$(find a ', "'", 'a|', '$(grep -rl a a|', '\\('])(
    'stays fast on a long run of %s',
    (unit) => {
      const started = performance.now();
      raisedIn(`sed -i s/a/b/ $(find src ${unit.repeat(8_000)}`);
      raisedIn(`sed -i s/a/b/ $(find src ${unit.repeat(8_000)})`);
      expect(performance.now() - started).toBeLessThan(2_000);
    },
  );
});
