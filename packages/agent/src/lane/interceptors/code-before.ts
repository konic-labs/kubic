// Whether a place in a command is code of this shell, or only text: inside
// quotes, a comment or a here-document. `echo '; t=a; '` sets nothing.

// What holds text, from the left: an escaped character, a quoted run, a
// comment, a here-document with nothing but plain words after its opening.
const TEXT = new RegExp(
  [
    String.raw`\\[\s\S]`,
    String.raw`"(?:[^"\\]|\\[\s\S])*"`,
    "'[^']*'",
    String.raw`(?<![^\s;|&(){}])#[^\n]*`,
    String.raw`(?<!<)<<-?[ \t]*(["']?)(\w+)\1([^\n"'\`\\<#]*)\n(?:[^\n]*\n)*?\t*\2(?=\n|$)`,
  ].join('|'),
  'g',
);
// More here-documents than anybody writes.
const MAX_DOCUMENTS = 50;
// Left over, these mean that a run of text is still open, or that it is of a
// kind the pattern above does not read (`$'…'`, `<<<`, a command in backticks).
const UNREAD = /["'`]|<<|(?<![^\s;|&(){}])#/;

/**
 * The code before `index`, its text blanked; undefined when `index` is inside
 * text itself, or when that is not certain.
 */
export function codeBefore(command: string, index: number): string | undefined {
  const before = command.slice(0, index);
  // Each opening that never ends is looked for up to the end.
  if (before.split('<<').length > MAX_DOCUMENTS) return undefined;
  // A comment up to the index has no line end: the place is in the comment.
  const code = before.replace(TEXT, (run, _quote, _word, rest, at: number) => {
    const open = run.startsWith('#') && at + run.length === before.length;
    const runs = run.startsWith('"') && /\$\(|`/.test(run);
    const escapes = run.startsWith("'") && before[at - 1] === '$';
    return open || runs || escapes ? '"' : `_${rest ?? ''}`;
  });
  return UNREAD.test(code) ? undefined : code;
}
