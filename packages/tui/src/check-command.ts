// Finds the test, lint or build in a shell command, and says whether the
// command's exit code is that check's own: `npm test | tail` ends with tail's.

interface CommandPart {
  readonly text: string;
  /** The operator after it; empty for the last one. */
  readonly next: string;
}

export interface CheckCommand {
  /** The check as typed, without what comes before and after it. */
  readonly label: string;
  /** Whether the whole command's exit code tells the check's result. */
  readonly decides: boolean;
}

const LABEL_MAX = 48;

// Words that only run the command after them.
const RUNNERS: ReadonlySet<string> = new Set([
  'npx',
  'bunx',
  'time',
  'nice',
  'env',
  'command',
]);
const RUNNER_PAIRS: ReadonlySet<string> = new Set([
  'npm exec',
  'pnpm exec',
  'yarn exec',
  'uv run',
  'poetry run',
  'pipenv run',
  'bundle exec',
  'python -m',
  'python3 -m',
]);
const TOOLS: ReadonlySet<string> = new Set([
  'vitest',
  'jest',
  'mocha',
  'ava',
  'pytest',
  'tox',
  'nox',
  'tsc',
  'eslint',
  'biome',
  'ruff',
  'mypy',
  'pyright',
  'rspec',
  'phpunit',
  'ctest',
  'shellcheck',
]);
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
]);
const BUILD_TOOLS: ReadonlySet<string> = new Set([
  'cargo',
  'go',
  'make',
  'just',
  'gradle',
  './gradlew',
  'mvn',
  'dotnet',
  'swift',
  'zig',
  'mix',
  'rake',
  'bazel',
  'node',
]);
const INTERPRETERS: ReadonlySet<string> = new Set([
  'node',
  'tsx',
  'bun',
  'deno',
  'python',
  'python3',
  'ruby',
  'php',
  'sh',
  'bash',
]);
// `test/slug.js`, `slug.test.js`, `test_slug.py`, `run-tests.sh`.
const TEST_FILE = /(?:^|[/._-])(?:tests?|spec)(?:[/._-]|$)/u;
const CHECK_WORD =
  /^(?:-{1,2})?(?:t|tests?|lint|build|check|typecheck|types|verify|vet|clippy|format:check)(?:[:_-][\w:.-]*)?$/u;

/** The parts between `&&`, `||`, `;`, `|`, `&` and line ends, quotes kept whole. */
function commandParts(command: string): CommandPart[] {
  const parts: CommandPart[] = [];
  let from = 0;
  let quote = '';
  const cut = (end: number, next: string): void => {
    const text = command.slice(from, end).trim();
    if (text !== '') parts.push({ text, next });
    from = end + next.length;
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] ?? '';
    if (quote !== '') {
      if (char === '\\' && quote === '"') at += 1;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '\\') at += 1;
    else if (char === "'" || char === '"') quote = char;
    else if (char === '&' || char === '|') {
      // `2>&1` and `&>file` are redirections.
      const before = command[at - 1];
      const after = command[at + 1];
      if (char === '&' && (before === '>' || after === '>')) continue;
      const next = after === char ? char + char : char;
      cut(at, next);
      at += next.length - 1;
    } else if (char === ';' || char === '\n') cut(at, char);
  }
  cut(command.length, '');
  return parts;
}

function isCheck(text: string): boolean {
  let words = text.split(/\s+/u);
  for (;;) {
    const [first = '', second = ''] = words;
    if (/^\w+=/u.test(first) || RUNNERS.has(first)) words = words.slice(1);
    else if (RUNNER_PAIRS.has(`${first} ${second}`)) words = words.slice(2);
    else if (first === 'timeout') words = words.slice(2);
    else break;
  }
  const [program = '', ...rest] = words;
  if (TOOLS.has(program.split('/').at(-1) ?? '')) return true;
  if (INTERPRETERS.has(program)) {
    const file = rest.find((word) => !word.startsWith('-'));
    if (file !== undefined && /\.\w+$/u.test(file) && TEST_FILE.test(file)) {
      return true;
    }
  }
  if (!PACKAGE_MANAGERS.has(program) && !BUILD_TOOLS.has(program)) return false;
  // The script or target is the first word that is not `run` or a path flag.
  const target = rest.find((word) => word !== 'run' && word !== 'task');
  return target !== undefined && CHECK_WORD.test(target);
}

// A check without the redirections at its end: where its output went is not
// what ran.
function withoutRedirects(text: string): string {
  if (/["']/u.test(text)) return text;
  const words = text.split(/\s+/u);
  for (;;) {
    if (/^(?:\d?|&)>>?[^>]+$/u.test(words.at(-1) ?? '')) words.pop();
    else if (/^(?:\d?|&)>>?$/u.test(words.at(-2) ?? '')) words.splice(-2);
    else return words.join(' ');
  }
}

/** The checks a command runs; undefined when it runs none. */
export function checkIn(command: string): CheckCommand | undefined {
  const parts = commandParts(command);
  const checks = parts.flatMap((part, at) => (isCheck(part.text) ? [at] : []));
  const [first] = checks;
  const last = checks.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const text = parts
    .slice(first, last + 1)
    .map((part, at, all) =>
      at === all.length - 1
        ? withoutRedirects(part.text)
        : `${withoutRedirects(part.text)} ${part.next} `,
    )
    .join('')
    .replace(/\s+/gu, ' ');
  return {
    label: text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text,
    decides: parts
      .slice(first)
      .every((part) => part.next === '&&' || part.next === ''),
  };
}
