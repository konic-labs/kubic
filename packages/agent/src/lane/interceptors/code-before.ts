// Whether a place in a command is code of this shell, or only text: inside
// quotes, a comment or a here-document. `echo '; t=a; '` sets nothing.

// A here-document whose opening holds nothing but plain words after it. The
// closing word stands alone on its line; only `<<-` takes tabs before it.
const document = (dash: string, tabs: string, id: string) =>
  String.raw`(?<!<)<<${dash}[ \t]*(?<quote${id}>["']?)(?<word${id}>\w+)\k<quote${id}>(?<rest${id}>(?:[ \t;&|>][^\n"'\`\\<#()]*)?)\n(?:[^\n]*\n)*?${tabs}\k<word${id}>(?=\n|$)`;
// What holds text, from the left: an escaped character, a quoted run, a
// comment, a here-document.
const TEXT = new RegExp(
  [
    String.raw`\\[\s\S]`,
    String.raw`"(?:[^"\\]|\\[\s\S])*"`,
    "'[^']*'",
    String.raw`(?<![^\s;|&()])#[^\n]*`,
    document('(?!-)', '', 'A'),
    document('-', '\\t*', 'B'),
  ].join('|'),
  'g',
);
// More here-documents than anybody writes.
const MAX_DOCUMENTS = 50;
// Left over, these mean that a run of text is still open, or that it is of a
// kind the pattern above does not read (`$'…'`, `<<<`, a command in backticks,
// arithmetic, whose `<<` is a shift).
const UNREAD = /["'`]|<<|\(\(|(?<![^\s;|&()])#/;

/**
 * The code before `index`, its text blanked, its comments and joined lines left out; undefined when `index` is inside
 * text itself, or when that is not certain.
 */
export function codeBefore(command: string, index: number): string | undefined {
  const before = command.slice(0, index);
  // Each opening that never ends is looked for up to the end.
  if (before.split('<<').length > MAX_DOCUMENTS) return undefined;
  // A comment up to the index has no line end: the place is in the comment.
  const code = before.replace(TEXT, (run, ...match) => {
    const { restA, restB } = match.at(-1) as Record<string, string | undefined>;
    const at = match.at(-3) as number;
    const open = run.startsWith('#') && at + run.length === before.length;
    const runs = run.startsWith('"') && /\$\(|`/.test(run);
    const escapes = run.startsWith("'") && before[at - 1] === '$';
    if (open || runs || escapes) return '"';
    return run.startsWith('#') || run === '\\\n'
      ? ''
      : `_${restA ?? restB ?? ''}`;
  });
  return UNREAD.test(code) ? undefined : code;
}
