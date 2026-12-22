// Text a command carries that no shell reads: a commit message, a search in
// the history, the program handed to `node -e` or written with `cat <<EOF`.
// `git commit -m "fix: restore the total"` changes no file and `x => /a/` in a
// script writes none, but the detectors read words wherever they stand. This
// scan finds such text, so that they can leave it out.
//
// Only what is certainly text counts. The scan follows the shell's quoting from
// the start of the command and stops at the first thing it does not model (a
// comment, `$'…'`, `${…}`, a backtick, a substitution inside double quotes, a
// quote that nothing closes); from there on the command is judged as written.
// A redefined `git` is judged as written altogether, and so is program text in
// a command that may hand it to a shell after all.

// Whatever could run a program's text as shell commands: a pipe into something
// that runs its input, `eval`, a process substitution.
const MAY_FEED_A_SHELL =
  /(?<!\|)\|(?!\||&?\s*(?:head|tail|grep|sort|uniq|wc|cat|tee|jq|sed|cut|less)\b)|\beval\b|[<>]\(/;
const REDEFINES_GIT = /\bgit\s*\(\s*\)|\bfunction\s+git\b|\balias\b/;
const ASSIGNMENT = /^\w+=/;
// The programs that take their own text as an argument, with the option.
const CODE_OPTIONS: ReadonlyArray<readonly [program: RegExp, option: RegExp]> =
  [
    [/^(node|bun|deno)$/, /^(-e|-p|-pe|--eval|--print)$/],
    [/^python[\d.]*$/, /^-[a-zA-Z]*c$/],
    [/^(perl|ruby)$/, /^-[a-zA-Z0-9]*e$/],
  ];
// The programs whose here-document is text, not shell commands.
const READS_TEXT = /^(cat|tee|node|bun|deno|python[\d.]*|perl|ruby)$/;
// Options of `git` itself that take the next word.
const GIT_VALUE = /^(-C|-c|--git-dir|--work-tree|--namespace)$/;
const MESSAGE_COMMANDS = new Set(['commit', 'tag', 'merge', 'stash', 'notes']);
const SEARCH_COMMANDS = new Set(['log', 'show', 'shortlog', 'rev-list']);
const MESSAGE = /^(-[aefnpqsv]*m|--message)$/;
const MESSAGE_JOINED = /^(-m|--message=)(?=.)/;
const SEARCH = /^(--grep|--author|--committer|-S|-G)$/;
const SEARCH_JOINED = /^(--grep=|--author=|--committer=|-S|-G)(?=.)/;
// `"$(cat <<'EOF'` … `EOF` `)"`: a whole message as a here-document. One with a
// `"` in it is left alone: bash 3.2 can read that as the end of the quote.
const MESSAGE_DOCUMENT =
  /"\$\(cat <<[ \t]*(['"])(\w+)\1\n((?:(?!\2\n)[^\n"]*\n)*)\2\n[ \t]*\)"/y;
const DOCUMENT = /<<[ \t]*(['"]?)(\w+)\1(?=[\s;&|>)])[^\n<'"`$\\()]*\n/y;

type Span = readonly [start: number, end: number];

/** The text a command carries, as spans in the order they stand. */
export interface CarriedText {
  /** The messages and searches of git commands. */
  readonly git: readonly Span[];
  /** Program text for an interpreter, or for the file `cat` writes. */
  readonly code: readonly Span[];
}

export function carriedText(command: string): CarriedText {
  const scan = new TextScan(command);
  scan.run();
  return {
    git: REDEFINES_GIT.test(command) ? [] : scan.git,
    code: MAY_FEED_A_SHELL.test(blankText(command, scan.code)) ? [] : scan.code,
  };
}

/** The command with every character of `spans` replaced by `x`. */
export function blankText(command: string, spans: readonly Span[]): string {
  return mapText(command, spans, (text) => 'x'.repeat(text.length));
}

/**
 * The command with the escapes in `spans` blanked: in a program's `'a\\nc'` no
 * word begins at the `n`.
 */
export function blankEscapes(command: string, spans: readonly Span[]): string {
  return mapText(command, spans, (text) => text.replace(/\\[nrt]/g, '  '));
}

function mapText(
  command: string,
  spans: readonly Span[],
  change: (text: string) => string,
): string {
  let out = '';
  let at = 0;
  for (const [start, end] of spans) {
    out += command.slice(at, start) + change(command.slice(start, end));
    at = end;
  }
  return out + command.slice(at);
}

class TextScan {
  private readonly command: string;
  // Closed by a line break, so a here-document may end with the command.
  private readonly lines: string;
  readonly git: Span[] = [];
  readonly code: Span[] = [];
  private at = 0;
  // Where the simple command being read stands: before its first word, among
  // git's own options (or at the value of one), past the subcommand, or in a
  // command that is not git.
  private place: 'lead' | 'options' | 'value' | 'arguments' | 'other' = 'lead';
  private subcommand = '';
  // The command's first word, and how many parentheses are open around it.
  private program = '';
  private depth = 0;
  private previous = '';
  private readsInput = false;

  constructor(command: string) {
    this.command = command;
    this.lines = `${command}\n`;
  }

  run(): void {
    while (this.at < this.command.length && this.step());
  }

  // Reads one word, separator or here-document; false where the scan stops.
  private step(): boolean {
    const char = this.command[this.at] ?? '';
    if (char === ' ' || char === '\t') {
      this.at += 1;
      return true;
    }
    // A line that goes on in the next one.
    if (this.command.startsWith('\\\n', this.at)) {
      this.at += 2;
      return true;
    }
    if (char === '#') return false;
    if (this.command.startsWith('<<', this.at)) return this.document();
    // After a redirection the next word is a path, not an argument.
    if (/[\n\r;&|()<>]/.test(char)) {
      this.at += 1;
      if (char === '(') this.depth += 1;
      if (char === ')') this.depth -= 1;
      const { program } = this;
      this.newCommand();
      if (/[<>]/.test(char)) {
        this.place = 'other';
        this.program = program;
      }
      return true;
    }
    return this.word();
  }

  private newCommand(): void {
    this.place = 'lead';
    this.subcommand = '';
    this.program = '';
    this.previous = '';
    this.readsInput = false;
  }

  private word(): boolean {
    const start = this.at;
    const text = this.isText();
    if (text) {
      MESSAGE_DOCUMENT.lastIndex = start;
      const message = MESSAGE_DOCUMENT.exec(this.command);
      if (message !== null) {
        const body = this.command.indexOf('\n', start) + 1;
        this.git.push([body, body + (message[3]?.length ?? 0)]);
        this.at = start + message[0].length;
        this.previous = '';
        return true;
      }
    }
    const end = wordEnd(this.command, start);
    if (end === undefined) return false;
    const raw = this.command.slice(start, end);
    this.at = end;
    // `$x` is a value the command does not show, `a$(…)` a command in it.
    const plain = !raw.startsWith('$') && this.command[end] !== '(';
    if (plain && this.isCode()) this.code.push([start, end]);
    if (plain) {
      const from = text ? start : start + this.joinedText(raw);
      if (text || from > start) this.git.push([from, end]);
    }
    this.read(raw);
    this.previous = text ? '' : raw;
    return true;
  }

  // Moves on past one word.
  private read(raw: string): void {
    if (this.place === 'lead') {
      if (!ASSIGNMENT.test(raw)) this.program = raw;
      if (raw === 'git') this.place = 'options';
      else if (!ASSIGNMENT.test(raw)) this.place = 'other';
    } else if (this.place === 'value') {
      this.place = 'options';
    } else if (this.place === 'options') {
      if (GIT_VALUE.test(raw)) this.place = 'value';
      else if (!raw.startsWith('-')) {
        this.place = 'arguments';
        this.subcommand = raw;
      }
    } else if (/^(-F|--file=?)-?$/.test(raw)) this.readsInput = true;
  }

  // Whether the word that starts here is the text of the option before it.
  private isText(): boolean {
    if (MESSAGE_COMMANDS.has(this.subcommand))
      return MESSAGE.test(this.previous);
    return SEARCH_COMMANDS.has(this.subcommand) && SEARCH.test(this.previous);
  }

  // Whether the word that starts here is a program for the one before it.
  private isCode(): boolean {
    return (
      this.depth === 0 &&
      CODE_OPTIONS.some(
        ([program, option]) =>
          program.test(this.program) && option.test(this.previous),
      )
    );
  }

  // How much of `raw` is the option its text is joined to; 0 for none.
  private joinedText(raw: string): number {
    if (MESSAGE_COMMANDS.has(this.subcommand))
      return MESSAGE_JOINED.exec(raw)?.[0].length ?? 0;
    if (SEARCH_COMMANDS.has(this.subcommand))
      return SEARCH_JOINED.exec(raw)?.[0].length ?? 0;
    return 0;
  }

  // A here-document is read to its last line, so that the quotes in it do
  // not shift the reading of what follows. The one `git commit -F -` reads is
  // a message; any other is left as written, and so is the rest of the line
  // that opens it.
  private document(): boolean {
    DOCUMENT.lastIndex = this.at;
    const opener = DOCUMENT.exec(this.command);
    if (opener === null) return false;
    const [, quote, name] = opener;
    const body = this.at + opener[0].length;
    const close = this.lines.indexOf(`\n${name}\n`, body - 1);
    if (close < 0) return false;
    const end = close + 1;
    if (quote === '' && /[\\`]|\$\(/.test(this.command.slice(body, end))) {
      return false;
    }
    if (this.readsInput && MESSAGE_COMMANDS.has(this.subcommand)) {
      this.git.push([body, end]);
    } else if (this.depth === 0 && READS_TEXT.test(this.program)) {
      this.code.push([body, end]);
    }
    this.at = end + (name?.length ?? 0);
    this.newCommand();
    return true;
  }
}

// Where the word that starts at `from` ends, or undefined for one the scan
// does not model.
function wordEnd(command: string, from: number): number | undefined {
  let at = from;
  while (at < command.length) {
    const char = command[at] ?? '';
    if (/[\s;&|()<>]/.test(char)) return at;
    if (char === '`') return undefined;
    if (char === '$' && /^['"{]/.test(command[at + 1] ?? '')) return undefined;
    if (char === '\\') at += 2;
    else if (char === "'") {
      const close = command.indexOf("'", at + 1);
      if (close < 0) return undefined;
      at = close + 1;
    } else if (char === '"') {
      const close = afterDoubleQuotes(command, at + 1);
      if (close === undefined) return undefined;
      at = close;
    } else at += 1;
  }
  return command.length;
}

function afterDoubleQuotes(command: string, from: number): number | undefined {
  for (let at = from; at < command.length; at += 1) {
    const char = command[at];
    if (char === '"') return at + 1;
    if (char === '`') return undefined;
    if (char === '$' && /^[({]/.test(command[at + 1] ?? '')) return undefined;
    if (char === '\\') at += 1;
  }
  return undefined;
}
