// Words that name files below the folder they are read in: no `..`, no hidden
// part (`.git`, `.kubic`), nothing expanded but globs and braces of plain
// names; what a brace holds begins no path of its own (`{a,/etc}`, `{a,.git}`).
export const FILE_WORD = String.raw`(?:\./)?[\w@%+*?{][\w@%+*?{},-]*(?:(?<![{,])[./](?![./])[\w@%+*?{},-]*)*`;
