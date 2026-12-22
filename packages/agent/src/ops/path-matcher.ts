// The path filter of find (`nameContains`) and grep (`include`). Text with a
// glob character (`*`, `?`, `{a,b}`) is a glob; any other text is a substring.
// Models write `*.ts` whatever a schema says, and a glob read as a substring
// matches nothing without a word.
//
// Brackets are literal, never a character class: `app/[id]/page.tsx` is a
// common file name, and a class would miss it.

import { compileGlob } from '@kubic/exec/ignore';
import { OpError } from './types.js';

const MAX_ALTERNATIVES = 256;

// `a.{b,c{d,e}}` → `a.b`, `a.cd`, `a.ce`. A brace with no partner, or with no
// comma inside, is literal.
function expandBraces(glob: string): string[] {
  const done: string[] = [];
  const open = [glob];
  while (open.length > 0) {
    if (done.length + open.length > MAX_ALTERNATIVES) {
      throw new OpError(
        'invalid_args',
        `the filter expands to more than ${MAX_ALTERNATIVES} patterns`,
      );
    }
    const text = open.pop() as string;
    const group = firstGroup(text);
    if (group === undefined) {
      done.push(text);
      continue;
    }
    for (const choice of group.choices) {
      open.push(text.slice(0, group.start) + choice + text.slice(group.end));
    }
  }
  return done;
}

function firstGroup(
  text: string,
): { start: number; end: number; choices: string[] } | undefined {
  for (let start = text.indexOf('{'); start !== -1; ) {
    const choices: string[] = [];
    let depth = 0;
    let from = start + 1;
    for (let i = start; i < text.length; i += 1) {
      const c = text[i];
      if (c === '{') depth += 1;
      if (c === '}') depth -= 1;
      if ((c === ',' && depth === 1) || (c === '}' && depth === 0)) {
        choices.push(text.slice(from, i));
        from = i + 1;
      }
      if (depth === 0) {
        if (choices.length > 1) return { start, end: i + 1, choices };
        break;
      }
    }
    start = text.indexOf('{', start + 1);
  }
  return undefined;
}

/**
 * Whether a path passes the filter. `subject` is what a filter without a
 * slash is held against: the whole path, or its last name. A glob with a
 * slash matches at any depth, so it means the same from any search root.
 */
export function pathMatcher(
  filter: string,
  subject: 'path' | 'name',
): (path: string) => boolean {
  const nameOf = (path: string): string => path.split('/').pop() ?? path;
  const text = filter.replace(/^(?:\.\/)+/u, '');
  const deep = text.includes('/');
  if (!/[*?{]/u.test(text)) {
    return (path) =>
      (deep || subject === 'path' ? path : nameOf(path)).includes(text);
  }
  const globs = expandBraces(text).map((glob) => {
    const matches = compileGlob(
      glob.includes('/') ? `**/${glob.replace(/^\/+/u, '')}` : glob,
    );
    return (path: string) =>
      matches(
        glob.includes('/') ? path.replace(/^(?:\.\/)+/u, '') : nameOf(path),
      );
  });
  return (path) => globs.some((matches) => matches(path));
}
