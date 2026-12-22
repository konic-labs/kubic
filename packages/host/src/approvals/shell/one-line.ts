// `2>&1`, `>&2`, `2>&-`: copies or closes a descriptor and names no file.
const COPIED_DESCRIPTOR = /(?<!\d)\d*[<>]&(?:\d+|-)(?![\w./-])/g;

/**
 * The command with the lines a backslash joins as one, and with spaces for
 * each copied descriptor, whose `&` looks like the end of a command.
 *
 * In a comment or a quoted here-document a backslash joins nothing, so what
 * this returns may hide a command: judge the typed text as well.
 */
export function onOneLine(command: string): string {
  return command
    .replace(/\\([\s\S])/g, (run, next: string) => (next === '\n' ? '' : run))
    .replace(COPIED_DESCRIPTOR, (run) => ' '.repeat(run.length));
}
