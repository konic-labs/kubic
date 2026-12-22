// A quoted pattern given to grep or rg is text to look for. The guard on
// Kubic's own state reads quoted text everywhere else, since `bash -c '…'`
// runs it.
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: bash syntax under test
import { describe, expect, it } from 'vitest';
import { expectLinear } from '../../../../test/linear-time.js';
import { controlPlaneRefusal } from './control-plane.js';

const refusal = (command: string): string | undefined =>
  controlPlaneRefusal('bash', { command }, '/work', { home: '/home/u' });

describe('a search pattern is not a write into Kubic state', () => {
  it.each([
    "grep -v 'export default (id) => .* + ' src/a.js",
    "grep -rnE 'a|b' src | grep -v 'emit\\|(id) => .* + ' | head -100",
    'grep -rn "(x) => .*" src',
    'cd src && rg "=> .*;" .',
    'for f in a.js b.js; do cat "$f"; done\ngrep -c \'=> .*\' a.js',
    "grep -rn 'rm .kubic/journal' docs",
    "grep -n '=> .*$' src/a.js",
    "grep -v '=> .*' src/a.js > out.txt",
    "grep -v '=> .*' src/a.js 2>/dev/null",
    "egrep '> .kubic/audit' docs/a.md; fgrep '> .kubic/audit' docs/a.md",
  ])('%s', (command) => {
    expect(refusal(command)).toBeUndefined();
  });

  it.each([
    // The search itself writes there.
    "grep 'x' a.js > .kubic/journal/index.jsonl",
    "grep '=> .*' a.js | tee .kubic/audit/a",
    "grep '=> .*' a.js; echo x > .kubic/sessions/a",
    // Its target can be quoted like any other word.
    "grep x a.js > '.kubic/journal/a'",
    'grep x a.js >> ".kubic/audit/a"',
    "rg -q x a.js 2> '.kubic/sessions/a'",
    'grep x a.js > .kubic/"journal"/a',
    "grep > '.kubic/journal/a' x a.js",
    "grep x a.js >| '.kubic/journal/a'",
    "grep x a.js &> '.kubic/journal/a'",
    "grep x a.js >& '.kubic/journal/a'",
    "grep x < a.js > '.kubic/journal/a'",
    // `>|` and `>&` are redirects, not the start of another command.
    'echo x >| grep x=1 cp f .kubic/"journal"/k',
    'echo x >& grep x=1 cp f .kubic/"journal"/k',
    'echo x &> grep x=1 cp f .kubic/"journal"/k',
    "grep '=> .*' a.js | tee '.kubic/audit/a'",
    "if grep -q '=> .*' a.js; then echo x > '.kubic/audit/a'; fi",
    // A line that goes on is one line.
    'echo x > \\\n.kubic/journal/a',
    'echo x > .kub\\\nic/journal/a',
    'echo \\\\\nrm .kubic/journal/a',
    // A copied descriptor does not end the command.
    'echo x | tee 2>&1 ".kubic/journal/a"',
    'cp 2>&1 f .kubic/journal/a',
    'rm 2>&- .kubic/journal/a',
    // Quoted text that runs, or that can run later.
    "bash -c 'echo x > .kubic/journal/a'",
    'bash -c "grep \'a\' f > .kubic/journal/a"',
    "grep -q x a.js && sh -c 'echo x > .kubic/journal/a'",
    'eval "echo x > .kubic/journal/a"',
    'grep x \'echo a > .kubic/journal/a\'; eval "$_"',
    "grep 'echo a > .kubic/journal/a' f; $_",
    'grep "$(echo x > .kubic/journal/a)" f',
    'grep "`echo x > .kubic/journal/a`" f',
    'grep() { eval "$1"; }; grep \'echo x > .kubic/journal/a\'',
    "alias grep=eval; grep 'echo x > .kubic/journal/a'",
    "rg --pre 'x > .kubic/journal/a' y",
    "trap 'echo x > .kubic/journal/a' EXIT; grep a b",
    // grep is not the command, or not what it seems.
    "echo grep 'x > .kubic/journal/a' | cat",
    "./grep 'x > .kubic/journal/a'",
    "xargs -I{} {} 'x > .kubic/journal/a' grep",
    // Quotes that do not balance, and a here-document.
    'grep \'a b" f; echo x > .kubic/journal/a',
    "cat <<E\ngrep '\nE\necho x > .kubic/journal/a\ngrep '",
    "grep a\\'b f; echo x > .kubic/journal/a; grep c\\'d f",
    "grep $'a\\'b' f; echo x > .kubic/journal/a; grep $'c\\'d' f",
    "# it's\necho x > .kubic/journal/a\n# it's",
  ])('still refuses %s', (command) => {
    expect(refusal(command)).toMatch(/control-plane state/);
  });

  it('reads a long command in one pass', () => {
    expectLinear(
      (count) => refusal(`grep '=> .*' ${'a#b"c" '.repeat(count)}`),
      20_000,
    );
  });
});
