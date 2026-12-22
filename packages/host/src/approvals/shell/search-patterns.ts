// The quoted arguments of a search. `grep '=> .*' a.js` writes nothing, though
// its pattern reads like a redirect. A guard that scans quoted text on purpose
// (`bash -c '…'` runs it) scans the masked command instead.

const SEARCH_COMMANDS: ReadonlySet<string> = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
]);

// Words a command may follow.
const BEFORE_COMMAND: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  '!',
  '{',
]);

// What can run a quoted text now or later, give `grep` another meaning, or
// hide where a quote starts. With any of it in the command nothing is masked.
const CAN_RUN_TEXT =
  /\$[(_]|\$\{_|\bBASH_|`|<<|\(\s*\)|--pre\b|--hostname-bin\b|\b(?:eval|exec|source|function|alias|trap|fc|(?:ba|z|da|k|fi)?sh)\b/;

const SEPARATOR = /[|;&()\n\r]/;
// `>|`, `>&`, `<&` and `&>`: the second character of a redirect, or the first.
const isRedirect = (before: string, char: string, after: string): boolean =>
  char === '>' ||
  char === '<' ||
  (char === '|' && before === '>') ||
  (char === '&' && (before === '>' || before === '<' || after === '>'));

/**
 * The command with the text inside the quoted arguments of a `grep`, `egrep`,
 * `fgrep` or `rg` replaced, up to its first redirect, every index kept. The command as it is when
 * something in it could run such a text, or when its quotes do not balance.
 */
export function maskSearchPatterns(command: string): string {
  if (!/['"]/.test(command) || CAN_RUN_TEXT.test(command)) return command;
  let masked = '';
  let quote: string | undefined;
  // The command word of the segment so far, and whether it is complete.
  let word = '';
  let complete = false;
  // From a redirect on, a quoted word can be its target.
  let redirected = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string;
    const searching = complete && !redirected && SEARCH_COMMANDS.has(word);
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
        masked += char;
      } else if (char === '\\' && quote === '"') {
        masked += searching ? 'xx' : command.slice(index, index + 2);
        index += 1;
      } else {
        masked += searching ? 'x' : char;
      }
      continue;
    }
    // A comment may hold a lone quote, and `$'…'` ends at another one.
    if (char === '#' && /^$|[\s|;&()]/.test(command[index - 1] ?? '')) {
      return command;
    }
    if (char === '$' && command[index + 1] === "'") return command;
    masked += char;
    if (char === "'" || char === '"') {
      quote = char;
      if (!complete) word += char;
    } else if (char === '\\') {
      const next = command[index + 1] ?? '';
      masked += next;
      if (!complete) word += char + next;
      index += 1;
    } else if (
      isRedirect(command[index - 1] ?? '', char, command[index + 1] ?? '')
    ) {
      redirected = true;
      if (!complete) word += char;
    } else if (SEPARATOR.test(char)) {
      word = '';
      complete = false;
      redirected = false;
    } else if (!/\s/.test(char)) {
      if (!complete) word += char;
    } else if (word !== '' && !complete) {
      complete = !BEFORE_COMMAND.has(word);
      if (!complete) word = '';
    }
  }
  return quote === undefined ? masked : command;
}
