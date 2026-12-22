// Why an edit's oldText was refused, in words the next call can act on. The
// edit itself stays exact: a near match is named and quoted, never applied.

/** The most file text a refusal quotes. */
const QUOTE_MAX_CHARS = 2000;
const SHOWN_LINES = 10;

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (
    let at = text.indexOf('\n');
    at !== -1 && at < offset;
    at = text.indexOf('\n', at + 1)
  ) {
    line += 1;
  }
  return line;
}

function range(first: number, count: number): string {
  return count === 1 ? `line ${first}` : `lines ${first}-${first + count - 1}`;
}

function quote(lines: readonly string[]): string {
  const text = lines.join('\n');
  if (text.length <= QUOTE_MAX_CHARS) return text;
  const cut = text.lastIndexOf('\n', QUOTE_MAX_CHARS);
  return `${text.slice(0, cut === -1 ? QUOTE_MAX_CHARS : cut)}\n… read the file for the rest`;
}

// A line that says something: a lone brace or a blank one is in every file.
function telling(line: string): boolean {
  return /[\p{L}\p{N}].*[\p{L}\p{N}]/su.test(line);
}

// The place in the file that shares the most lines with oldText, whitespace
// aside: each shared line votes for the start it implies.
function closest(
  file: readonly string[],
  wanted: readonly string[],
): { start: number; shared: number } | undefined {
  const places = new Map<string, number[]>();
  wanted.forEach((line, index) => {
    if (!telling(line)) return;
    const known = places.get(line);
    if (known === undefined) places.set(line, [index]);
    else if (known.length < SHOWN_LINES) known.push(index);
  });
  const votes = new Map<number, number>();
  let best: { start: number; shared: number } | undefined;
  file.forEach((line, index) => {
    for (const place of places.get(line) ?? []) {
      const start = index - place;
      if (start < 0) continue;
      const shared = (votes.get(start) ?? 0) + 1;
      votes.set(start, shared);
      if (best === undefined || shared > best.shared) best = { start, shared };
    }
  });
  return best;
}

/** What to say when `oldText` is nowhere in `text` (both LF-normalized). */
export function missHint(
  text: string,
  oldText: string,
  newText: string,
): string {
  const lines = text.split('\n');
  const file = lines.map((line) => line.trim().replace(/\s+/gu, ' '));
  const wanted = oldText
    .replace(/^\n+|\n+$/gu, '')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/gu, ' '));
  const near = closest(file, wanted);
  const shown =
    near === undefined
      ? []
      : lines.slice(near.start, near.start + wanted.length);
  const differs =
    near === undefined
      ? -1
      : wanted.findIndex((line, index) => file[near.start + index] !== line);
  if (near !== undefined && differs === -1) {
    const where = range(near.start + 1, shown.length);
    return `${where[0]?.toUpperCase()}${where.slice(1)} ${shown.length === 1 ? 'matches' : 'match'} except for whitespace; the file has:\n${quote(shown)}`;
  }
  // Before the closest text: a change that is in place looks like its old text.
  const applied = telling(newText) ? text.indexOf(newText) : -1;
  if (applied !== -1) {
    return `newText is already there, at line ${lineAt(text, applied + 1)}`;
  }
  if (near !== undefined && near.shared * 2 >= wanted.filter(telling).length) {
    return `The closest text is ${range(near.start + 1, shown.length)}, which first differs at line ${near.start + differs + 1}; the file has:\n${quote(shown)}`;
  }
  return 'Nothing in the file is close to it; read the file again';
}

/** Where each match of `oldText` starts, and how to say which was meant. */
export function ambiguityHint(
  text: string,
  oldText: string,
  found: number,
  expected: number,
): string {
  const at: number[] = [];
  let line = 1;
  let from = 0;
  for (
    let match = text.indexOf(oldText);
    match !== -1 && at.length < SHOWN_LINES;
    match = text.indexOf(oldText, match + oldText.length)
  ) {
    line += lineAt(text.slice(from, match), match - from) - 1;
    from = match;
    at.push(line);
  }
  const more = found > at.length ? ', …' : '';
  const many =
    found > expected
      ? `add surrounding lines to oldText, or set expectCount to ${found} to replace them all`
      : `set expectCount to ${found} to replace what is there`;
  return `(line${found === 1 ? '' : 's'} ${at.join(', ')}${more}), expected ${expected}; ${many}`;
}
