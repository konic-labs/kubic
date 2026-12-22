// Shared .gitignore-subset matcher.
//
// Extracted from the journal baseline walk so the agent's find/grep walk and
// the journal walk cannot drift into two different notions of "ignored": a
// path that is out of scope for `kubic diff`/`undo` must not be searched
// repo-wide either. The subset is deliberately small and documented in
// docs/packages/exec.md: `*`, `?`, `**` (a `**/` that starts a path segment
// matches zero or more directories), `dir/` prefixes, `!` negation, last match
// wins. Exotic forms (character classes beyond `?`) are not covered — anything
// missed only widens the set of walked paths, never narrows it.
//
// Every rule meets every walked path, so the common patterns are decided by
// comparing their literal ends (`node_modules`, `*.log`, `**/dist`). Any other
// is a linear DP over compiled tokens, never a backtracking regex: a hostile
// `*a*a*a*a*a*` line in a `.gitignore` must cost O(pattern x path) per entry,
// not exponential time on every walked path.

type GlobToken =
  | { kind: 'char'; value: string } // a literal character
  | { kind: 'any' } // ? — exactly one char, never '/'
  | { kind: 'star' } // * — zero+ chars, never '/'
  | { kind: 'globstar' } // ** — zero+ chars, '/' included
  | { kind: 'directories' }; // **/ — '' or any run ending in '/'

// Compile one glob to its matcher. A `**/` that starts a segment also matches
// zero directories, as git reads it: `**/foo` matches `foo`, and `a/**/b`
// matches `a/b`.
export function compileGlob(glob: string): (text: string) => boolean {
  const tokens: GlobToken[] = [];
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i] ?? '';
    if (glob.startsWith('**/', i) && (i === 0 || glob[i - 1] === '/')) {
      tokens.push({ kind: 'directories' });
      i += 2;
    } else if (c === '*') {
      if (glob[i + 1] === '*') {
        tokens.push({ kind: 'globstar' });
        i += 1;
      } else {
        tokens.push({ kind: 'star' });
      }
    } else if (c === '?') {
      tokens.push({ kind: 'any' });
    } else {
      tokens.push({ kind: 'char', value: c });
    }
  }
  const first = tokens.findIndex((token) => token.kind !== 'char');
  if (first === -1) return (text) => text === glob;
  let last = tokens.length - 1;
  while (tokens[last]?.kind === 'char') last -= 1;
  // The literal text before the first wildcard and after the last one.
  const head = literal(tokens.slice(0, first));
  const tail = literal(tokens.slice(last + 1));
  const middle = tokens.slice(first, last + 1);
  const matchesMiddle = wildcardMatcher(middle);
  return (text) =>
    text.length >= head.length + tail.length &&
    text.endsWith(tail) &&
    text.startsWith(head) &&
    matchesMiddle(text, head.length, text.length - tail.length);
}

function literal(tokens: readonly GlobToken[]): string {
  return tokens
    .map((token) => (token.kind === 'char' ? token.value : ''))
    .join('');
}

// Whether the tokens match text[from..to). One wildcard needs no table.
function wildcardMatcher(
  tokens: GlobToken[],
): (text: string, from: number, to: number) => boolean {
  const only = tokens.length === 1 ? tokens[0]?.kind : undefined;
  if (only === 'globstar') return () => true;
  if (only === 'star') {
    return (text, from, to) => {
      const slash = text.indexOf('/', from);
      return slash === -1 || slash >= to;
    };
  }
  if (only === 'directories') {
    return (text, from, to) => from === to || text[to - 1] === '/';
  }
  return (text, from, to) => globMatches(tokens, text.slice(from, to));
}

// Iterative row DP, O(tokens x text), no backtracking: row[i] means the
// token prefix so far matches text[0..i). Each token advances one row.
function globMatches(tokens: GlobToken[], text: string): boolean {
  const n = text.length;
  let row = new Uint8Array(n + 1);
  row[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(n + 1);
    if (token.kind === 'star' || token.kind === 'globstar') {
      const slashless = token.kind === 'star';
      let reachable = false;
      for (let i = 0; i <= n; i += 1) {
        if (row[i] === 1) reachable = true;
        if (reachable) next[i] = 1;
        // Consuming text[i] is what reaches i + 1, so a '/' blocks a
        // slashless star from there on.
        if (slashless && i < n && text[i] === '/') reachable = false;
      }
    } else if (token.kind === 'directories') {
      let seen = false;
      for (let i = 0; i <= n; i += 1) {
        if (row[i] === 1) seen = true;
        if (row[i] === 1 || (seen && i > 0 && text[i - 1] === '/')) {
          next[i] = 1;
        }
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        if (row[i] !== 1) continue;
        const ch = text[i] as string;
        if (token.kind === 'any' ? ch !== '/' : ch === token.value) {
          next[i + 1] = 1;
        }
      }
    }
    row = next;
  }
  return row[n] === 1;
}

export interface IgnoreRule {
  negate: boolean;
  dirOnly: boolean;
  anchored: boolean;
  match: (text: string) => boolean;
}

export function parseIgnoreFile(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    const body = negate ? line.slice(1) : line;
    const dirOnly = body.endsWith('/');
    const stripped = dirOnly ? body.slice(0, -1) : body;
    const anchored = stripped.includes('/');
    const pattern = anchored ? stripped.replace(/^\//, '') : stripped;
    rules.push({
      negate,
      dirOnly,
      anchored,
      match: compileGlob(
        anchored ? pattern : (pattern.split('/').pop() ?? pattern),
      ),
    });
  }
  return rules;
}

// Common-subset .gitignore matcher: *, ?, **, dir/ prefixes, ! negation
// (last match wins). Exotic forms (character classes beyond ?) are not
// covered — documented, and anything missed only widens the walked set,
// never narrows it.
//
// Nested files are appended to the parent's rules verbatim and
// matched against the walk-root-relative path, exactly as root rules are —
// they are NOT re-rooted at their own directory. The WALK is what scopes
// them: a nested file's rules are in force only inside its own subtree, so a
// rule can never match a sibling's path (git's per-directory scoping, held by
// the recursion rather than by this matcher). The limit that remains is the
// anchored form: a nested anchored pattern must be written root-relative
// (`packages/foo/build/`) to match — a git-style directory-relative one
// (`sub/build/` inside `packages/foo/.gitignore`, meaning
// `packages/foo/sub/build/` to git) matches nothing here and merely widens
// the walk. docs/packages/exec.md states the subset and its limits.
export function isIgnored(
  rules: IgnoreRule[],
  relPath: string,
  isDir: boolean,
): boolean {
  const names = relPath.split('/');
  const name = names.at(-1) ?? relPath;
  // git's trailing slash matches DIRECTORIES only: a file named like the
  // directory stays in scope, while anything under an ignored directory is
  // ignored by that ancestor — which is a directory by construction. So a
  // `dir/` rule meets every directory of relPath: the path itself when it is
  // one, its ancestors otherwise.
  const dirNames = isDir ? names : names.slice(0, -1);
  let dirPaths: string[] | undefined;
  // The last rule that matches decides, so look from the end.
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const rule = rules[i] as IgnoreRule;
    let hit: boolean;
    if (!rule.dirOnly) {
      hit = rule.match(rule.anchored ? relPath : name);
    } else if (rule.anchored) {
      dirPaths ??= dirNames.map((_, at) => names.slice(0, at + 1).join('/'));
      hit = dirPaths.some(rule.match);
    } else {
      hit = dirNames.some(rule.match);
    }
    if (hit) return !rule.negate;
  }
  return false;
}
