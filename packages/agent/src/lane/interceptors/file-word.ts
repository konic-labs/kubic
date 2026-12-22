// Words that name files below the folder they are read in: no `..`, no hidden
// part (`.git`, `.kubic`), nothing expanded but globs and braces of plain
// names.
export const FILE_WORD = String.raw`(?:\./)?[\w@%+*?{][\w@%+*?{},-]*(?:[./](?![./])[\w@%+*?{},-]*)*`;
