// The text a git command carries is not a command: a message or a history
// search that names one raises nothing. Everything that runs still does.
import { describe, expect, it } from 'vitest';
import { expectLinear } from '../../../../../test/linear-time.js';
import { blankText, carriedText } from './carried-text.js';
import { defaultIsDestructive } from './detectors.js';

const destructive = (command: string) => defaultIsDestructive(command, '/work');

describe('the text of a git command', () => {
  it.each([
    'git commit -m "fix: restore the total over all elements"',
    "git commit -qam 'fix: restore the total'",
    'git -C repo commit -m "fix: restore the total"',
    'git -c user.name=a -c user.email=a@b commit -m "fix: restore it"',
    'cd repo && node cli.js && git add a.js && git commit -m "fix: restore it"',
    'GIT_AUTHOR_DATE=now git commit -m"docs: when git clean -f is safe"',
    'git commit --message="docs: git push --force; git restore ."',
    'git commit -m "first" -m "then\ngit reset --hard\nis gone"',
    'git commit \\\n  -m "fix: restore it"',
    "git commit -m 'it'\\''s a git restore'",
    'git commit -m "say \\"git restore .\\" once"',
    'git tag -a v1 -m "restore point"',
    'git stash push -m "restore this later"',
    'git log --oneline --grep restore',
    'git log --grep="git clean -f"',
    'git log -S "git reset --hard" -- docs',
    "git commit -m \"$(cat <<'EOF'\nfix: restore it\n\nIt's what git reset --hard did.\nEOF\n)\"",
    "git commit -q -F - <<'EOF'\nfix: restore it\n\nIt's no git clean -f.\nEOF",
    "cat > a.js <<'EOF'\nconst it = 'isn\\'t';\nEOF\ngit commit -am 'fix: restore it'",
  ])('raises nothing: %s', (command) => {
    expect(destructive(command)).toBe(false);
  });

  it.each([
    'git commit -m "x" && git restore .',
    'git commit -m "x"; git reset --hard',
    'git commit -m "x"\ngit clean -fd',
    'git commit -m "x" --amend',
    'git commit --amend -m "x"',
    'git commit -m "$(git restore .)"',
    'git commit -m "`git restore .`"',
    'git commit -m $(git restore .)',
    'git commit -m a$(git restore .)',
    'git restore . -m "x"',
    'git checkout -m -- src/a.js',
    'git branch -m old -D new',
    'git stash drop',
    // The quotes of other words, comments and documents do not hide a command.
    'echo "git commit -m " ; git restore . ; echo " done"',
    "git commit # -m '\ngit restore .\necho '",
    "cat <<EOF\ngit commit -m '\nEOF\ngit restore .\necho '",
    "cat <<-EOF\n\tgit commit -m '\n\tEOF\ngit restore .\necho '",
    "cat <<'E-1'\ngit commit -m '\nE-1\ngit restore .\necho '",
    "git commit -m $'a\\'' ; git restore . ; echo 'x'",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is shell text
    'git commit -m "${x:-"} ; git restore . ; echo "}"',
    'git commit -m "open ; git restore .',
    'git commit -F - <<EOF\n$(git restore .)\nEOF',
    "git commit -F - <<'EOF' && git restore .\nx\nEOF",
    "git commit -F - <<'EOF'\nx\nEOF\ngit restore .",
    'git commit -m "$(cat <<\'EOF\'\n)" ; git restore . ; echo "(\nEOF\n)"',
    'bash <<EOF\ngit restore .\nEOF',
    "sh -c 'git restore .'",
    // A git that is not git.
    'git() { eval "$3"; }; git commit -m "git restore ."',
    'alias git=eval\ngit commit -m "git restore ."',
    'echo git commit -m "git restore ." | sh',
  ])('still raises: %s', (command) => {
    expect(destructive(command)).toBe(true);
  });

  it('keeps every other character in its place', () => {
    const command =
      'cd a && git commit -m "fix: b" > out.txt && git log --grep c d';
    expect(blankText(command, carriedText(command).git)).toBe(
      'cd a && git commit -m xxxxxxxx > out.txt && git log --grep x d',
    );
  });

  it('stays linear on a long command', () => {
    for (const unit of [
      'git ',
      'git -x ',
      'git commit -m ',
      'git commit -m "x" ',
      '<<a\na\n',
      "-m \"$(cat <<'E'\n",
      "git commit -m \"$(cat <<'E'\nx\n",
    ]) {
      expectLinear((count) => {
        const command = `git commit ${unit.repeat(count)}`;
        blankText(command, carriedText(command).git);
      }, 20_000);
    }
  });
});
