# Tools the model calls

> The tools the model calls: their arguments, what they return, and the
> limits they keep.

Every session (`kubic run`, `kubic tui`, `kubic acp`) registers the same eighteen tools,
narrowed only by permission classes and `--role`. Kubic has no
isolation: these tools act on the real workspace.

## Argument contract

- **Every tool publishes its real parameter schema** — argument names,
  types, which are required, and a one-line description per argument. The
  model never has to guess `file_path` versus `path`.
- **Objects are closed.** An argument a tool does not declare is refused by
  name (`<tool>: unknown argument "<key>" (strict sampling)`), never silently
  ignored. Pi validates each call against the schema before it runs; a
  schema failure comes back to the model as a `Validation failed for tool
  …` message listing each problem.
- **Constrained sampling is requested, not required:** every tool declares
  `constrainedSampling: { type: "json_schema", strict: "prefer" }`, so a
  provider that can enforce the schema at the API level does, and one that
  cannot still gets the call. Kubic's own validators stay authoritative:
  they also check what a schema cannot express (a compilable regex, a ref or
  range that does not start with `-`, a path that stays in the workspace).
- **Units:** `bash.timeout` is in **seconds**; `read.offset` is **1-indexed**.
- **The file tools write only inside the workspace.** A `write` or `edit`
  path outside it is refused by name before any ask, with approvals off too
  (`not approved: refused: write cannot change <path>: it is outside the
  workspace …`), and nothing is written or journaled. A change outside the
  workspace goes through `bash`, which asks for `outside-write`.

| Tool | Arguments (`?` = optional) | Notes |
| --- | --- | --- |
| `read` | `path`, `offset?` (≥ 1, default 1), `limit?` (≥ 1, default and cap 2000) | At most 8 MiB scanned; at most 51200 bytes returned. A path a link leads outside the workspace is refused (see [Symlinks](#symlinks)). |
| `ls` | `path?` (default `.`) | One directory, not recursive. Entries sorted by name, at most 500 (`truncated` + a `notice` naming the total when the cap stopped the listing). |
| `find` | `root?`, `nameContains?`, `type?` (`"file"` \| `"dir"`), `maxResults?` (default 100) | Recursive; `nameContains` is a [substring or a glob](#path-filters); see [Search walk](#search-walk-find-and-grep). |
| `grep` | `pattern` (JavaScript regex), `root?`, `include?`, `maxMatches?` (default 100), `context?` (0–10, default 0), `ignoreCase?` | `include` is a [glob or a substring](#path-filters) of the path; `context` shows the [lines around each match](#context-lines); same [walk](#search-walk-find-and-grep) as `find`; see also [Grep bounds](#grep-bounds). |
| `write` | `path`, `content` | Whole-file, atomic (tmp + rename); a symlinked `path` is written through to its target, so the link survives (see [Symlinked writes](#symlinked-writes)); an existing file above 8 MiB is journaled hash-only, so `undo` reports that step non-reversible. |
| `edit` | `path`, `oldText`, `newText`, `expectCount?` (default 1) | Replaces `oldText` exactly; see [`edit`](#edit-matching). |
| `bash` | `command`, `timeout?` (seconds, > 0) | A POSIX bash on every platform; see [`bash`](#bash-shells-and-output). |
| `git_status` | — | Branch (or detached HEAD), ahead/behind, staged/unstaged/untracked/conflicts, renames, the repo root, and one record per submodule. |
| `git_diff` | `staged?`, `range?`, `path?` | Diff keeps the last 64 KiB / 2000 lines (`truncated`, spilled in full when the session provides a sink); a clipped diff also carries a capped `--stat` summary (at most 40 lines, summary kept) saying what was cut. |
| `git_log` | `max?` (default 20, cap 100), `path?` | Raw log is clipped from the end to keep the newest history within 64 Ki characters and 2000 lines (`truncated`, spilled in full when the session provides a sink); a subject the clip cuts short ends in `…`, and a clipped log also carries a capped `--stat` summary. |
| `git_show` | `ref` | Patch keeps the last 64 KiB / 2000 lines (`truncated`, spilled in full when the session provides a sink); a clipped patch also carries a capped `--stat` summary. |
| `git_stage` | `paths` (non-empty array) | Explicit paths only, never `-A`. |
| `git_commit` | `message`, `amend?` | Killed after 120 s (a hanging hook fails the call instead of hanging it); an abort mid-flight kills the child and fails the call. With `amend: true` it rewrites the last commit and raises `destructive-shell`, as `git commit --amend` does in bash. |
| `git_branch` | `create?` | Omit to list; no checkout. |
| `git_checkpoint` | `message` | `git stash create`; the tree is untouched. |
| `git_merge` | `branch` | Local refs only; see [`git_merge`](#git_merge-conflicts). |
| `git_conflict_status` | — | Lists paths with unresolved merge conflicts. |
| `git_worktree_list` | — | Attached worktrees as `{path, head, branch, bare, detached}` rows. |

### `edit` matching

`oldText` must occur exactly `expectCount` times, else `no_match` / `ambiguous_match`; over 8 MiB is refused; writes through a symlink like `write`; matching happens on LF-normalized text with the BOM stripped; every line the edit does not touch keeps its own line ending, and the file keeps its BOM (see [Line endings and BOM](#line-endings-and-bom)).

A near match is never applied, but the refusal says what the next call needs:

- `no_match` quotes the lines that match except for whitespace; else says
  `newText is already there, at line N`; else quotes the closest lines and names
  the first one that differs; else says nothing in the file is close. A quote
  holds at most 2,000 characters.
- `ambiguous_match` names the line of each match (the first ten) and the
  `expectCount` that would replace them all.

### `bash` shells and output

bash, else sh, on Linux and macOS; on Windows a POSIX bash — Git Bash, else WSL, or the bash `KUBIC_BASH` names — because the approval detectors read POSIX shell only, and the tool refuses to run without one; each stream keeps its last 64 KiB / 2000 lines, and a clipped stream is spilled in full to a session file whose path the header and `spillPath` name. Default timeout 120 s, at most 600 s; see [Bash limits](#bash-limits).

### Temporary files

Each session has its own folder for temporary files, in the system's
temporary folder and open to this user only. The `bash` tool gets it as
`$TMPDIR`, so `mktemp` and the programs a command runs use it by themselves,
and the system prompt says so. Writing there needs no approval, while `/tmp`
itself does ([`outside-write`](approvals.md#outside-write)). The change
journal does not cover it, and it is deleted when the session closes: a file
to keep belongs in the workspace. On Windows commands keep the `TMPDIR` they
had.

### `git_merge` conflicts

Local refs only, never fetches; a conflict returns `{merged: false, conflicts}` and leaves the merge state for the resolver. No remote mutation — `git_push` stays approval-gated through bash. Raises no capability: it changes files in the workspace, which the journal records and `kubic undo` restores, and rewrites no history, like `git merge` in bash.

## Result shapes

`read`, `grep` and `bash` answer in **plain text under a one-line header**,
so file content arrives as raw lines (no `\n` or `\"` escapes to undo before
an exact-match `edit`):

```text
[read src/app.ts: lines 1-120 of 480; more: offset=121]
<raw lines 1-120>

[read min.js: line 1 is 3145728B — above the 51200B output cap; read it with bash: sed -n '1p' < 'min.js' | head -c 51200]

[read logo.png: binary file (4096B, invalid UTF-8) — read serves text only; use bash for byte-level inspection]

[grep /TODO/: 2 matches]
src/a.ts:14: // TODO tighten
src/b.ts:3: // TODO remove

[bash exit 1 (bash)]
--- stdout ---
<raw stdout>
--- stderr ---
<raw stderr>
```

- `read` says `of at least N` when the scan stopped early (N is then a
  lower bound), `more: offset=K` whenever lines remain past the window,
  `empty (0 lines)` for an empty file, and `no lines at offset K` when the
  8 MiB scan budget stopped before the offset.
- `read` caps the returned content at **51200 bytes**. A window past the
  cap keeps the lines that fit and says `output clipped at 51200B`; a line
  that alone exceeds the cap is left out whole (never a partial line that
  an exact-match `edit` could half-copy) with a `line K is NB — above the
  51200B output cap; read it with bash: …` notice (the path single-quoted
  in the suggested command, and `; more: offset=K+1` when further lines
  exist); an offset past the last line is named `offset K is past the last
  line (N lines total)`; and a binary file — NUL byte or invalid UTF-8 in
  the first chunk — is refused with `binary file (NB, <reason>) — …` and
  empty content.
- `grep` adds `, truncated (narrow pattern, root or include)` when a cap
  stopped it, followed by `: <notice>` naming the cap — for example
  `walk entry cap 100000 reached while listing src/gen; results may be
  incomplete`, `walk depth cap 100 reached at <dir>; results may be
  incomplete`, `result cap 100 reached (maxMatches); results may be
  incomplete`, or `output cap 51200B reached; results may be incomplete`.
  `find` returns its structured result as JSON with the same
  `truncated` and `notice` fields. `bash` adds `, timed out`, `, aborted` or
  `, output truncated`, and `(no output)` when both streams are empty.
- An empty `grep` says what it covers: `0 matches in 214 files`, and `no file
  matches include "*.py"` when the filter left nothing to search. `find` does
  the same with `nothing under src matches nameContains "*.py"`.
- `grep`'s header also names the two things a model must not misread: the
  `lines clipped at 500 chars` flag when match text was cut, and
  `N binary file(s) skipped` / `N oversized file(s) skipped` when files were
  not searched at all (see [Grep bounds](#grep-bounds)).
- Every other tool returns its structured result as JSON.
- Every `git_*` call is abortable and time-bounded: an aborted turn kills
  the in-flight child and the call fails as `aborted`; a child (commit
  hooks included) that runs past 120 s is killed and the call fails as
  `timed out`. The kill is also registered in the session's kill registry
  for the call's operation id, and unregistered when the child settles.
- A refused `git_commit` carries git's own reason: stderr when git wrote
  one, else stdout (an empty index prints `nothing to commit` on stdout).
  `git_branch` (list) reads `refs/heads`, so it names only real branches —
  never the `(HEAD detached at …)` line `git branch` prints — and a branch
  that shares its name with a tag is listed by its plain name.
- A refused call is one line: `error <code>: <message>` — the codes are
  `invalid_args`, `not_found`, `is_directory`, `permission_denied`,
  `no_match`, `ambiguous_match`, `file_too_large`, `journal_failed`,
  `not_a_repo`, `symlink_escape`, `tool_failed` (and `unknown_tool` /
  `internal`).

## Paths outside the workspace

The file tools work inside the workspace. A path written as if the workspace
were the root (`/src/a.ts`) is read as `src/a.ts` when that exists. For any
other outside path, `read`, `ls`, `grep` and `find` answer `error
invalid_args: read: /etc/hosts is outside the workspace, where the file tools
do not reach; bash can read it`, so the model does not go looking for a file
it believes is missing.

## Symlinks

Reads follow a link only while it stays in the workspace: `read`, `ls`, and
the `root` of `grep` and `find` resolve the path through its links first,
and a path inside the workspace that a link leads outside it is refused with
`error symlink_escape: read refused: '<path>' resolves to '<target>', outside
the workspace` before anything is opened. A link that stays inside reads as
its target, a dangling link fails as `not_found`, and a link loop fails
without hanging. The walk of `grep` and `find` never follows a link below
its root.

### Symlinked writes

`write` and `edit` follow symlinks instead of replacing them: the atomic tmp is
written beside the **resolved** file and renamed onto it, so writing to a
link updates its target and the link stays a link — the workspace never
gains a surprise regular file and the target never keeps the old content.
The journal records that resolved path (workspace-relative), so `diff` and
`status` name the file whose content changed, the end-of-run sweep keys it
exactly like the walk does — no phantom `write` of the target and no phantom
`delete` of the link — and `kubic undo` restores the target with the link
left in place. A link (or a symlinked directory above the path) whose target
resolves **outside the workspace** is refused with
`error symlink_escape: …` before anything is journaled or written; the tool
never writes through it, however the workspace root is spelled (the physical
`realpath` counts as inside). A failed write or rename removes its tmp
(`<target>.kubic-tmp-<pid>-<n>`) instead of leaking it into the workspace,
and residue a crashed run left at that name is collected before the next
write. A dangling link has no target to resolve, so the write replaces the
link itself.

## Search walk (`find` and `grep`)

`find` and `grep` share one recursive walk, started at `root`
(default `.`). A `root` that is a file is searched on its own, and one that does
not exist is refused (`error not_found: grep: no such file or directory:
sorc`), so an empty result always means nothing matched. Results come in path
order, each directory before the ones below it.

- **Skipped:** `.git` (always, whatever a `.gitignore` says), `node_modules`,
  and every path a `.gitignore` on the way down excludes (each file's rules
  scope to its own subtree; a nested `!` can re-include a broader ignore). A
  `root` below the workspace keeps the rules of the directories above it, up to
  the workspace; a `root` those rules ignore is searched all the same, because
  the call named it.
- **Symlinks are never followed** and never listed — file or directory,
  dangling or not — so a link loop cannot return the same file under many
  paths. The `root` you name is read as given, even if it is itself a link.
- **Caps:** at most **100,000** entries and **100** directory levels, plus the
  op's own `maxResults` / `maxMatches` (default 100). A result a cap cut is
  marked `truncated` and names the cap and where it hit, as shown above.
- **Responsive:** the walk hands the thread back every 8 ms, so the terminal
  keeps drawing during a large search, and an aborted turn stops it there.

### Path filters

`grep`'s `include` and `find`'s `nameContains` read the same two forms:

- **A glob**, when the text holds `*`, `?` or `{a,b}`: `*` and `?` stop at a
  `/`, `**/` stands for any number of directories, none included. Without a
  slash it is held against the file name (`*.test.ts`); with one, against the
  end of the path at any depth (`src/**/*.{ts,tsx}`), so it means the same from
  every `root`.
- **A substring** otherwise: `include` looks for it in the path (`src/ui`),
  `nameContains` in the name, or in the path when it holds a slash.

Brackets are literal, not a character class, so `app/[id]/page.tsx` finds the
route file of that name.

## Line endings and BOM

`edit` normalizes what it matches against, then changes only what it matched:

- **Line endings:** the file body, `oldText` and `newText` are normalized to
  LF for matching, and the replacement is made in the file's own text at the
  matched spans, so every line the edit does not touch keeps its own ending,
  byte for byte. The replacement takes the ending of the lines it replaces
  (their majority; a tie goes to the file's dominant ending); a match within
  one line takes the ending of that line, or of the line before on a last
  line with no newline. A CRLF file with an LF multi-line `oldText` still
  edits (no `no_match`) and stays CRLF, an LF file stays LF, and a file with
  mixed endings changes only where it was edited, so `kubic diff` shows only
  the edited lines.
- **BOM:** a leading UTF-8 BOM is stripped from the file body and from both
  model texts before matching, and re-added on write only when the file had
  one — so a first-line edit in a BOM file succeeds, the BOM survives, and a
  replacement can never introduce a second one. An `oldText` that is nothing
  but a BOM (empty after normalization) is refused with `invalid_args`.

`expectCount` counts on the normalized text, and the journal records the
real pre- and post-images (BOM and endings included), so `kubic undo`
restores the CRLF/BOM file exactly as it was.

## Context lines

`grep` with `context: 2` shows up to two lines before and after each match, so
a hit can often be understood without a `read`:

```
[grep /retry/i: 3 matches]
src/client.ts-40-   const response = await send(request);
src/client.ts-41-   if (response.ok) return response;
src/client.ts:42:   return retry(request);
src/client.ts-43- }
--
src/retry.ts:1: export function retry(request: Request) {
src/retry.ts:2:   // retry once
src/retry.ts-3-   return send(request);
src/retry.ts-4- }
```

A match reads `path:line: text` and a context line `path-line- text`. A line
is printed once however many matches it is near, a line that matches always
reads as a match, and `--` stands between groups that do not touch. Context
lines do not count against `maxMatches`; they are clipped like matches and do
count against the 51200-byte result cap. `ignoreCase: true` matches upper and
lower case alike, and the header then shows the pattern as `/retry/i`.

## Grep bounds

`grep` bounds what it reads and what it returns:

- **Lines are clipped at 500 characters** (`GREP_MAX_LINE_LENGTH`, / Pi's own constant) and the result carries `linesTruncated: true`
  — a minified bundle's 5 MB line cannot flood the context. The line
  *number* stays exact; only the text is partial, and the header says
  `lines clipped at 500 chars`.
- **Binary files are skipped and counted** (`skippedBinary`): a file whose
  content contains a NUL byte is never matched, and the header says
  `N binary file(s) skipped`. This is a NUL test over the whole content —
  narrower than `read`'s sniff, which also refuses a first chunk that is not
  valid UTF-8 — so a NUL-free invalid-UTF-8 file is still searched. Skipping
  binaries is the tool's contract, so it does not mark the search
  `truncated`.
- **Entries that are not regular files** (a FIFO, socket or device — the walk
  lists them) are skipped without a count: reading a FIFO could block the
  run, and such an entry is not a text-search candidate. A file that
  vanished between the walk and the read is skipped the same way.
- **Files over 8 MiB are skipped and counted** (`skippedOversized`): the
  file costs one `stat` and is never opened, so memory is bounded by the
  text bound rather than by the largest file in the tree. Because an
  unsearched text candidate can hide matches, this one *does* mark the
  result `truncated`, with a notice naming the bound.
- **A pattern that backtracks cannot hang the session**: `(a+)+$` on a long
  line of a's would hold Kubic for hours. A file the pattern does not finish
  within half a second is left where it is stuck, the matches found so far are
  kept, and the notice names the file. After three such files the search ends.
- **The whole result stays within 51200 bytes** (`GREP_RESULT_MAX_BYTES`,
  read's output cap): matches are added while they fit, the search stops at
  the last whole line, and the header names `output cap 51200B reached`.
- **A line ends before its line break**, CRLF included, so `foo$` matches in a
  Windows file.

## Bash limits

- **Timeout:** `timeout` is in seconds. Without one the command gets **120
  s**; a model-supplied value is clamped to **600 s**. A command still
  running at the limit is killed and the header says `timed out`. Operators
  change the two limits with `KUBIC_BASH_TIMEOUT` and
  `KUBIC_BASH_MAX_TIMEOUT` (see
  [configuration](configuration.md)); a malformed value fails the call
  naming the variable rather than falling back.
- **Background jobs:** processes the command backgrounds (`cmd &`) are killed
  when the command ends **unless the operator sets
  `KUBIC_BASH_KEEP_BACKGROUND=1`** (or `true`). When they are killed, the
  stderr stream ends with `[kubic: background processes started by this
  command were killed after it exited (KUBIC_BASH_KEEP_BACKGROUND=1 keeps
  them)]`; when kept, they are left running, detached, outlive Kubic, and the
  stream says so instead.
- **Scope of the overrides:** the three `KUBIC_BASH_*` variables are read by
  the bash tool from its own process environment, so they apply to
  `kubic run`, `kubic tui` and `kubic acp`.
- **Output:** each stream keeps its last **64 KiB** and its last **2000
  lines**, whichever is smaller — the tail is where a failure usually ends,
  and the head is one command away: a clipped stream is written
  in full to a spill file inside the session directory and the header names
  it —
  `[kubic: N leading chars dropped — full output: <path>]` — with the same
  path on `BashResult.spillPath` (`stdout`'s spill when both streams were
  clipped; each stream's own header names its own file). `read` opens it with
  `offset` and `limit`, and `grep` searches it with the path as `root`: the
  session's own spill files are the one place outside the workspace, besides
  its skills, that the file tools reach. The file holds the
  stream up to the seam's 10 MiB per-stream cap and is removed with the
  session (`kubic sessions prune`); it is created `0600`, because a command's
  output can carry secrets. A run that injected no sink (tests, a
  journal-free context) keeps the `[kubic: N leading chars dropped]` header
  with no path, and a spill that cannot be written does not fail the call —
  the header simply names no file. The result also carries
  `, output truncated`.

## See also

- [Approvals](approvals.md): which calls ask before they run.
- [For teams](enterprise.md#mcp-servers): MCP servers' tools, offered beside these.

The schemas are `OPERATION_PARAMETERS` in `packages/agent/src/ops/registry.ts`,
and each operation's `validateArgs` is the authoritative check.
