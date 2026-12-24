# Analysis commands

> `kubic cost`, `eval`, `benchmark`, `replay`, `export`, `policy` and `audit`:
> reading what runs did. Back to the [command index](commands.md).

## Analysis commands: shared rules

`eval`, `benchmark`, `replay`, `export`, `cost`, `policy` and `audit` are
parsed by commander
(`apps/kubic/src/commands/analysis.ts`, see
[contributing-cli.md](../contributing-cli.md)). They share these rules:

- **Help.** `kubic <command> --help` (or `-h`) prints generated help on
  stdout and exits 0. The help lists every option with its argument and
  meaning, followed by an `Examples:` block.
- **Argv syntax.** Both `--flag value` and `--flag=value` work, and `--`
  ends the options. An unknown option, an option missing its value, a
  missing required option, or an extra operand prints one
  `error: …` line on **stderr** (for example
  `error: unknown option '--bogus'` or
  `error: required option '--tool <name>' not specified`) and exits
  **2**. The command itself never runs.
- **stdout is data, stderr is diagnostics.** Reports, tables and JSON go
  to stdout. Refusals and warnings go to stderr, one `<level>: <message>`
  line each. A refusal is `error: <message>`, or
  `error: [<code>] <message>` when it has a code.
- **Tables.** `cost`, `audit` and `benchmark` print their rows as
  a table. On a colour terminal the table is the kit table (muted header, faint rule) with coloured
  headers. On a pipe, in CI, or with `NO_COLOR`, it is plain
  space-aligned columns.
- **`--json`.** stdout carries exactly one JSON document and nothing
  else, with no colour and no tables. Every document is indented with
  two spaces (the eval, benchmark, replay and export envelopes were
  single-line before the commander migration). `eval`, `benchmark`, `replay` and
  `export` put runtime failures inside their envelope. A bad invocation,
  which is a usage error, leaves stdout empty and prints its `error:`
  line on stderr.

## `kubic eval --suite <id> (--task <prompt> | --trajectory <file>) [--worktree <path>] [--size <size>] [--model <id>] [--workspace inline|worktree] [--thinking <level>] [--json]`

Scores one suite against a task prompt or an existing trajectory
export. Every record needs its provenance (`model`, `thinking`,
`worktree`) and a `--size`; a record missing any of them is refused with
exit 2 and is never stored. A suite is one case: a record's `caseId` is the
suite name.

- With `--task`, the provenance comes from the flags: `--worktree` is
  mandatory and `--model` defaults to `faux/echo`
  (the shipped testing provider's registered model).
- With `--trajectory`, the provenance comes from the export itself:
  `model` from `provenance.model`, `thinking` from `model.thinking`, and
  `worktree` from `provenance`. These flags become
  optional cross-checks. A flag that disagrees with the export is
  refused with exit 2 and `[provenance-mismatch]`, and no record is
  printed. The size is not part of an export, so `--size` stays
  mandatory; the determinism tier is derived from the path.

Exports at schema 1.0 through 1.3 parse, for `replay`, `eval` and `export`
alike. Keys the 1.0 contract does not define are carried through unread, and an escalation recorded without its model
endpoints reads them as `null`.

Every record carries `suite`, `caseId`, `success`, `costUsd`, `tokens`,
`latencyMs`, `toolCalls`, `model`, `thinking`, `worktree`, `size` and
`determinism`. `determinism` is the tier,
derived from the path: `--trajectory` scores a recorded export without
re-executing anything → `recorded`; `--task` executes a model-backed
suite → `live`. Benchmark rows publish the same field (`live` — including
a skipped stub, which names the tier it would run at).

| Flag | Meaning |
| --- | --- |
| `--suite <id>` | **Required.** A built-in suite id (`swe-bench-mini`, `repo-mod-rename`, `bugfix-repro`, `refactor-extract`, `testgen-cover`, `review-diff` or `agentic-live`) or a category alias (`swe`, `repo-mod`, `bugfix`, `refactor`, `testgen`, `review`, `agentic`). |
| `--task <prompt>` | Run `<prompt>` against the suite's fixture files and score the trajectory it writes. Needs `--worktree` and a reachable model (`--model`, default `faux/echo`). |
| `--trajectory <file>` | Score an existing trajectory export without running anything again; `-` reads it from stdin. |
| `--worktree <path>` | The worktree the run executes in (`--workspace worktree` needs it clean). With `--task`, a record without it is refused with exit 2. With `--trajectory` it is read from `provenance.worktree`; a different value exits 2 (`provenance-mismatch`). |
| `--size <smoke\|standard\|extended>` | The record's size class (how much was run) — an implementation-side label, not a tier. Published on every record; a missing or unknown size exits 2 on both paths. |
| `--model <id>` | `provider/id` of the run. With `--task` it defaults to `faux/echo`. With `--trajectory` it is read from `provenance.model`, and a different value exits 2 (`provenance-mismatch`). |
| `--workspace inline\|worktree` | `inline` (default) uses a temp directory; `worktree` runs each suite in a fresh detached checkout of `--worktree` at its HEAD. Any other value exits 2. |
| `--thinking <level>` | With `--task`, recorded on the record verbatim (default none). With `--trajectory` it is read from `model.thinking`, and a different value exits 2 (`provenance-mismatch`). |
| `--json` | Prints one JSON envelope (`ok`, `exitCode`, and either `record` or `error`) instead of the text line. The exit code is the same either way. |

- **Suites.** `kubic eval` scores one record, so a category with more than one
  suite exits 2 (`ambiguous-suite`). `terminal-live` is a stub and refuses with
  exit 2, and an unknown selector exits 2.
- **`--task`.** The prompt runs through the real agent against the suite's
  fixture, and the suite's gate commands decide the verdict; the record
  carries the eval fields. Each suite also carries its own task, in plain
  language for a real model and scripted for the faux provider, which cannot
  read prose: that is what `kubic benchmark` runs. The fixture is set up in a
  temp directory, or in a fresh checkout with `--workspace worktree`.
- **`--trajectory`.** It takes the same file `replay` and `export` take; a
  value starting with `{` or `[` is the inline-JSON form and still works. The
  result is live: exit 0 with the record, or 1 when the gates fail it. An
  unreadable file exits 2 (`trajectory-unreadable`), and a file that is not
  JSON or not a valid export exits 2 (`trajectory-malformed`).
- **`--workspace worktree`.** It refuses with exit 2 unless `git status
  --porcelain` in `--worktree` is clean, then runs each suite in a fresh
  detached checkout (`git worktree add --detach`), removed and pruned
  afterwards.

Text mode prints one `eval ok: suite …` line on stdout. A refusal prints
`error: [<code>] <message>` on stderr.

## `kubic benchmark [--suite <id>] [--suite-file <path>]... [--models <a,b>] [--repeat <n>] [--worktree <path>] [--size <size>] [--model <id>] [--workspace inline|worktree] [--thinking <level>] [--json]`

Runs the reproducible matrix: every suite, or a single one with
`--suite`. The output is a `SUITE / CATEGORY / STATUS` table followed by
the verdict line: `benchmark ok|FAILED: <passed>/<executed> suites passed,
<n> stub(s) skipped`.

Stub suites show as `skipped (stub)` with `success:false`, so they are
never reported as passing work, and they never count toward the verdict.
Provenance (`--size`, `--worktree`) is validated once
before the matrix, so even a stub-only selection cannot skip it. A matrix
with **no executable suite** (only stubs selected) refuses with
`error: [no-executable-suites] benchmark: no executable suites selected`
and exit 2 — it never reports `benchmark ok` over zero evidence. The exit
code is:

- 0 if every executed suite succeeded
- 1 if any executed suite failed
- 2 on usage errors: an unknown suite, missing provenance, a dirty
  `--workspace worktree`, a stub-only selection
  (`no-executable-suites`), or a stub suite (the live-PTY
  `terminal-live`, `stub-suite`)

The flags are the same as `kubic eval` without `--task` and
`--trajectory`. Each matrix row runs its suite's own task: the
plain-language task for a real `--model`, so the matrix scores the model,
and the scripted task for the faux provider (the default, which needs
`KUBIC_PROVIDER=faux` in the environment), so it stays
deterministic in CI. `--json` prints `{ok, exitCode, results}`.

### Your own suites: `--suite-file`

```toml
# .kubic/evals/health.toml
title = "Add a health endpoint"
task = """
Add a GET /health route to src/server.ts that answers {"ok": true}, with a test.
"""
fixture = "fixtures/server"   # a directory beside this file, copied into the workspace
timeoutMs = 600000

[files]                       # more starting files, inline
"notes.md" = "the service listens on PORT"

[gates]
tests = "npm test"
typecheck = "npx tsc --noEmit"
```

A text can go over several lines, between `"""` (with escapes) or `'''` (as
typed). A file name with a dot stands in quotes.

`kubic benchmark --suite-file <path>` runs a team's own suites instead of the
built-in matrix, to judge models on the team's work before adding them to
`allowed_models`. A path is a suite file or a directory of `*.toml` suites,
and the flag repeats. Each suite names its `task`, its starting files (a
`fixture` directory beside the file and inline `[files]`) and at least one
gate command (`tests`, `build`, `lint`, `typecheck`); `id` defaults to the
file name, and `fauxTask` is the scripted task the testing provider runs
instead of prose. `timeoutMs` bounds each gate command; the run itself takes
the config like `kubic run` does: the limits (five minutes when
[`run.timeoutMs`](configuration.md#runtimeoutms) is unset), the prompt file,
the request tuning, compaction and the spend caps. An unknown key, a suite
with no gate or a binary fixture file is refused by name (exit 2).

Every suite runs on every model of `--models a,b` (else `--model`),
`--repeat` times each (1 to 20, default 1), each run in a fresh temporary
workspace through the real agent and scored from its trajectory by the gates.
The report puts the models side by side — runs, passes, pass rate, cost per
run, median latency and tokens per run — followed by each suite's passes per
model and, when runs did not pass, by why: the gates that failed, or how the
run ended and what its gates say all the same (`refused: outside-write (gates
pass)` did the work, but was refused a command); `--json` prints `{ok, exitCode, models, suites, runs}`. The command
exits 0 when every run could be scored and 1 when one could not (an unknown
model, a provider that never answered), named on stderr.

A suite file inside a project's `.kubic/` is project configuration: its gates
are commands the repository chose, so an untrusted project's suite file is
refused before anything runs, like its config, models.json and skills.

## `kubic replay ([--] <trajectory.json> | --session <id>) [--tier recorded|deterministic|live] [--model <provider/id>] [--lockfile <path>] [--role-config <path>] [--worktree <path>] [--diff-against <other.json>] [--json]`

Replays a versioned trajectory at a declared determinism tier. The tier
is printed, and it is present in `--json` for every result. A tier never
silently downgrades: a tier that needs pins refuses with exit 2 when
they are missing.

`--session <id>` replays that session's own trajectory
(`<sessions-root>/<id>/trajectory.json`, written when a `kubic run` or
TUI turn settles). Giving both a file and `--session`, or a path-unsafe
id, exits 2 with one `error:` line.

| Invocation | Meaning |
| --- | --- |
| `kubic replay traj.json` | Recorded exact: log-only, never re-executes. Exits 0 and prints the tier. |
| `... --tier deterministic --model <provider/id> --lockfile <file>` | Re-executes the recorded objective through the agent at the pinned model. Refuses with exit 2 unless both pins are given. A pin that is not registered exits 6 (`provider_probe_failed`); a model the lockfile does not pin refuses with `lockfile-mismatch` (exit 2). |
| `... --tier live --role-config <file>` | Re-executes at the recorded model under the pinned role config, a JSON file `{"role": "<name>"}`; refuses with exit 2 without it. |
| `... --diff-against other.json` | Recorded compare: names the variables that changed (`model`, `worktree`, `diff`). Any difference exits 1 as the regression signal; identical trajectories exit 0. |

Under `--tier live` the role document `.kubic/roles/<name>.md` is loaded from
the pinned worktree, so its tools and prompt apply, and `--model` and
`--lockfile` are refused.

- **Worktree pin.** The re-execution is rooted at the pinned
  worktree — the `--worktree` override, or the trajectory's recorded
  `worktree.path` when that path exists on this machine — so its
  tools, journal, role document and project `models.json` resolve there.
  A recorded worktree absent on this machine falls back to the working
  directory; `--worktree` is existence-checked before the run, so an
  explicit override never falls back silently.
- **Lockfile pins.** `--lockfile <file>` is JSON:

  ```json
  {
    "models": { "provider/id": { "digest": "sha256:…" } },
    "prompt": { "digest": "sha256:<hex>" },
    "tools":  { "digest": "sha256:<hex>" }
  }
  ```

  `models` may also key a provider to its pinned ids
  (`{ "provider": ["id", …] }`). The requested `--model` must be pinned
  there, or the run refuses with `lockfile-mismatch` (exit 2) — an
  unpinned model is never silently re-executed. The optional `prompt` and
  `tools` digests are verified against the trajectory being replayed (its
  objective text, and the sorted distinct tools its actions used); a
  mismatch is the same named refusal, and a malformed pin is
  `lockfile-invalid` (exit 2).
- **Experimental worktree.** `--worktree <path>` is an experimental
  override for the re-execution tiers. In text mode it prints
  `warn: --worktree is experimental` on stderr; in `--json` it adds
  `experimental:["worktree"]`.
- **Recorded takes the trajectory alone.** Recorded with any of
  `--model`, `--lockfile`, `--role-config` or `--worktree` exits 2.
- **Errors.** A missing trajectory or an unknown `--tier` is a refusal:
  - with `--json`, a tiered envelope (`missing-trajectory` or
    `invalid-tier`)
  - without it, an `error: [<code>] …` line on stderr
- **Exit codes** are the subset 0/1/2/5/6 (see
  [exit codes](exit-codes.md)).

The re-execution tiers read the effective config the same way
`kubic run` does: the configured permission classes and journal
retention govern the re-executed run, and so does the enterprise
`[policy]` — a re-execution model outside `allowed_models`/
`allowed_providers` exits 6 with the named policy refusal before any
provider call, and the re-executed run's tools are the same allow/deny
intersection. A refused config exits 1 with the config's named reason
instead of running on defaults.

The refusal check applies to the whole command, not to individual tiers.
A refused config also blocks the log-only tiers (`recorded` and
`compare`): the command exits 1 before any tier runs, so the config has
to be fixed first.

## `kubic export (--trajectory <file> | --session <id> | --dataset <dir|glob>) [--type sft|dpo|grpo|preference|tooluse|coding] [--against <other.json>] [--out <file.jsonl>] [--json]`

Inspects trajectory export files and exports RL dataset records from
them. `--session <id>` stands for `--trajectory
<sessions-root>/<id>/trajectory.json`, the file a settled `kubic run` or
TUI turn writes. Giving both, or a path-unsafe id, exits 2 with one
`error:` line.

- **Without `--type`**, the file is validated and described: schema,
  task, model, provenance, result and usage.
- **With `--type`**, a dataset record is built and validated:
  - `sft`, `tooluse` and `coding` read `--trajectory` alone
  - `dpo` and `preference` (chosen plus rejected) and `grpo` (a
    two-candidate group) also need `--against`

These invocations exit 2 with an `error:` line on stderr, and no file is
read:

- a missing `--trajectory` (and no `--session`)
- an unknown `--type`
- a pair or group type without `--against`
- `--against` on any other type

A pair ranks two answers to one prompt. A pair is excluded when:

- the two files answer a different prompt text or task id
  (`prompt-mismatch-excluded`, checked first)
- either side is an env failure (`env-failure-excluded`)
- the verifier does not prefer chosen over rejected
  (`no-preference-signal-excluded`)
- the runs cross a worktree or task-role boundary (`cross-boundary-excluded`)

An excluded pair prints `excluded: <tag> — <reason>` and exits 0; it
never produces a training record. A DPO record carries both sides'
`taskRef` and `roleRef`, and a hand-built record whose task refs differ fails
validation. `grpo` refuses with exit 2 when its candidates answer
different prompts or tasks. Stripped provenance or failure labels also
refuse with exit 2.

Every record is redacted before it is written, in single-file and batch
mode alike: provider key shapes, PEM blocks, URL userinfo
(`postgres://[REDACTED]@db:5432`), authorization values and the values of
secret-named assignments (`password: [REDACTED]`) — a dataset leaves the
machine, so the redaction over-redacts on purpose (a code sample's
`password: string` field is redacted too).

Text mode prints the canonical record JSON. `--json` wraps it in
`{ok, exitCode, type, record}`, or `{…, excluded}` for an excluded pair.
Failures are envelopes under `--json` and `error: [<code>] …` lines
otherwise. The exit code is:

- 0 when the record was exported or the file described
- 1 when the record failed to build or validate
- 2 on a usage error or refusal

### Batch mode: `--dataset <dir|glob> --type <t> --out <file.jsonl>`

One directory (every `.json` it holds) or a basename glob (`traj/*.json`)
of trajectory exports in, one JSONL of dataset records out, plus a
manifest beside it (`<out>.manifest.json`). `--dataset` needs both
`--type` and `--out`, and refuses `--trajectory`/`--against` (those
belong to single-file mode).

Pairing and grouping are automatic, and the same eligibility policy the
single-file builders enforce applies:

- `dpo` and `preference`: every pass×fail combination within one task id
  *and* prompt — env failures, cross-boundary runs, missing preference
  signals and prompt/task mismatches are excluded, never emitted.
- `grpo`: one group per task id + prompt holding **every** candidate
  (not capped at two).
- `sft`, `tooluse`, `coding`: one record per trajectory.

Files are read one at a time and each record is appended as it is built,
so memory is bounded by one task group, not the dataset size. The output
order is deterministic (sorted files, sorted groups).

The manifest carries the schema version (`dataset/1`), the input count,
the record count, exclusions **by tag** (`env-failure-excluded`,
`cross-boundary-excluded`, `no-preference-signal-excluded`,
`prompt-mismatch-excluded`, `no-counterpart-excluded`,
`singleton-excluded`) with a file/tag/reason row each, and a provenance
summary (distinct sessions, worktrees and models). Text mode
prints one `dataset: …` summary line; `--json` wraps the manifest in
`{ok, exitCode, type, dataset, out, manifest}`.

Exit codes: 0 exported; 1 a matched trajectory failed to parse or build
(`dataset-invalid`, the file is named), or the JSONL/manifest could not be
written (`export-failed`); 2 a usage error or an empty match
(`dataset-empty`). The JSONL is truncated before the first record and the
manifest is written last, so a failed batch leaves a partial JSONL and no
`<out>.manifest.json` — the missing manifest is the completeness marker.

## `kubic cost [--session <id>] [--all] [--by <level>] [--format <f>] [--json]`

Reads real usage out of the durable session store, scoped to the current
project by default: only sessions touching the invoking workspace are
reported, with `--all` for the machine-global total the command prints. The unit is the session: rows aggregate to the `--by` level
(`request | session | project | user | team | model | day`, default
`session`), one `GROUP / MODEL / IN / OUT / CACHE-R / CACHE-W / COST` row each — a session that ran more than one
model reads as one row per model, with input, output and prefix-cache
counters split out — followed by
`task total $<sum> (<n> <level>)`. The total is exactly the sum of the
rows. Costs below $1 print at 4 decimals (`$0.0023`), $1 and above at 2.

The numbers are the sessions' `pi.usage` documents, so they match what
`Harness.usage()` reports for the same run. Reading is read-only and never
starts a session. `--by request` lists one row per assistant entry that
carries its response's usage (the model spend of that request — tools that
report their own spend aggregate at the higher levels); `--by project`
rolls each workspace to a single row. `--by user` and `--by team` group on
the OS user who ran each session and the team it is billed to
(`[cost] team`, recorded when the session is created; older sessions read
`(unknown)`), `--by model` sums each model across sessions, and `--by day`
sums each request on the UTC day its response arrived. Both include
requests before a context reset or compaction. `--format csv` prints
the same rows for a spreadsheet — the level, `model`, `input`, `output`,
`cacheRead`, `cacheWrite` and `costUsd` (six decimals) — with a value a
spreadsheet would run as a formula defused by a leading `'`; `--format json`
is `--json`, and an unknown format exits 2. A session whose storage a live run
owns is skipped, never opened (pi-durable: one process per storage), and
reported as a zero row with `MODEL` `(locked)`; a session that cannot be
read at all (a half-written directory) is `(unreadable)` the same way. A session that goes live *during* the read —
after the lock probe said it was dead — is read as far as it can be (a
partial trailing record is the writer's uncommitted tail and is skipped,
never a parse error) and gets a zero `(live)` row beside its rows: the
sibling rows may be partial. A session the operator NAMED with `--session`
is never skipped that way: an unknown id and a live lock each print their
refusal and exit 1. The read path is lock-free: `kubic cost` never
creates or removes `lock.json`, so session dir mtimes (the prune age
signal) are untouched and a concurrent attach is never blocked.

When the sessions carry prefix-cache counters, the readout adds the
cache line and the transparent-caching note. With no sessions stored it
prints `no cost rows` and exits 0.

| Flag | Meaning |
| --- | --- |
| `--session <id>` | Reads only this session. Ids follow the same `[A-Za-z0-9_-]` rule as `run`: anything else exits 2 before the store is touched, and an unknown session exits 1 (`error: unknown session: <id>`). An explicitly named session ignores the project scope. |
| `--all` | Lifts the default project scope: report sessions from every project on the machine. |
| `--by <level>` | Group rows at `request`, `session` (the default) or `project`. Anything else exits 2. |
| `--json` | Prints the in-code `toCostJson` shape (`rows`, `taskTotal`) field-for-field — rows carry the same `session`/`project`/`request` identity the table groups on. Exits 0. Kubic has no published JSON contract yet. |

## `kubic policy --tool <name> [--json]`

Answers a policy query as a routing offer, never as enforcement. It
prints `allow <tool>` or `deny <tool>` for the tool policy that a run
from this directory actually installs: the same permission classes, from
the same config load, that `kubic run` enforces and that `kubic doctor`
reports on its `policy:installed` line.

Policy is deny-by-default: a tool outside the installed allowlist is
denied. Tool names match regardless of case and surrounding whitespace.

Unsupported levels are named, never silent: for each
installed permission level the tool set cannot express (network or
credentials `allowlist`, filesystem or git `full`) the command writes one
`warn: <class> '<level>' is unsupported — enforced as '<level>': <reason>`
line to stderr. `kubic doctor` names the same set on its
`policy:installed` line, which is then `WARN (unsupported-level)`.

| Flag | Meaning |
| --- | --- |
| `--tool <name>` | **Required.** The tool to query. A missing or whitespace-only name exits 2. |
| `--json` | Prints `{"tool", "decision"}` instead of the text line, plus `unsupported` (`[{class, level, enforcedAs, reason}]`) when any installed level is unsupported. Exits 0. |

The managed policy has three subcommands, described on the
[enterprise page](enterprise.md#managed-configuration):

| Subcommand | Meaning |
| --- | --- |
| `kubic policy explain [--json]` | The effective policy with the layer behind each value, and where the managed config came from. A refused config exits 1 with its reason. |
| `kubic policy pull` | Fetch the organization's signed remote policy (`[managed] url`) now, verify it and cache it. Runs even while the config is refused (that is the case it repairs); exit 1 when the managed config names no remote policy, the server cannot be reached or the signature does not verify. |
| `kubic policy sign --key <private.pem> <file>` | Write `<file>.sig`, the Ed25519 signature a managed file needs when its directory holds a `policy.pub`, and say whether that key accepts it. |

## `kubic audit [--posture <p>] [--result <r>] [--session <id>] [--since <t>] [--until <t>] [--format <f>] [--json]`

Queries the audit trail, matching each supplied filter exactly. `--session`
reads one session's rows (`agent.session` is the session). `--since` and
`--until` keep the records at or after, and before, a time: a complete
ISO 8601 calendar date or date-time (`2026-10-01`, `2026-10-21T09:00:00Z`),
or an age (`30m`, `24h`, `7d`, `2w`). Impossible dates and ages outside
the supported time range exit 2.
`--format` picks the output: `table` (the default), `json` (as `--json`),
`jsonl` (one record per line) or `csv` (a header and one row per record:
`when`, `who`, `what`, `session`, `role`, `provider`, `model`, `posture`,
`permission`, `approval`, `result`, `reason`, `workspace`; a value that a
spreadsheet would run as a formula gets a leading `'`). An unknown time or
format, or `--json` with another `--format`, exits 2.

| Subcommand | Meaning |
| --- | --- |
| `kubic audit verify [--file <path>] [--json]` | Walk the ledger's hash chain and name the first line that does not hold: an edited line, a removed one, records removed from the end. Exit 0 intact, 1 broken or unreadable. `--file` checks a chained `[[audit]] file` target. See [A tamper-evident ledger](enterprise.md#a-tamper-evident-ledger). |
| `kubic audit flush` | Deliver what the collector sinks hold in their spools now. Prints `<sink>: delivered <n>, <m> waiting` per collector; exit 1 while records still wait. |

**Output.** Text mode prints a table with the columns `WHEN`, `POSTURE`,
`RESULT`, `WHAT`, `PERMISSION`, `APPROVAL` and `REASON`. With no matching
records it prints `no audit records` and exits 0. `--json` prints the full
records: the 13 fields plus `version`, which is `1`. A ledger that exists but
cannot be read (permission denied, I/O error) is not an empty trail: the
command prints `error: cannot read the audit ledger <path>: …` on stderr and
exits 1. Only a missing ledger reads as empty. A ledger line that is a record
of another version, or has no `version`, makes the whole ledger unreadable
with the same error (`line <n> is not a version 1 audit record`); the ledger
is not converted or rewritten, so move it aside to start a new trail. A run
whose ledger is unreadable still writes its `trajectory.json`, with no
approvals in it, after naming the ledger on its warning channel.

**Redaction.** Every record is redacted before it is printed:
secret-shaped values and listed-secret inventory values become
`[redacted-secret]`, so credentials only ever appear as sentinels.

**Where records come from.** There is one ledger per repository,
`<repo>/.kubic/audit/audit.jsonl`, one record per line. `<repo>` is the
main checkout: from a subdirectory or from a linked worktree, every writer
and `kubic audit` resolve the same file (the parent of git's common dir;
outside git, the current directory). The shipped runtime ignore rules cover
this file. Each record is appended and fsynced, with a link to the record
before it (`chain`, which `kubic audit` itself leaves out of what it
prints); a new ledger is created `0600` in a `0700` directory, and
`kubic doctor`'s `state:permissions` check names a looser one.

- `kubic run`, `kubic tui` and `kubic acp` append one record per resolved
  approval ask, approved or denied, with `posture` `approvals` or
  `full-access`. An untriggered call raises no ask and writes nothing; a call that runs
  unasked because approvals are off is recorded once per capability it raised
  (`trigger:<capability>`, posture `full-access`), so the trail names what
  ran unapproved instead of one opaque `trigger:full-access` row per tool
  call. A run from `<repo>/sub` writes the repo ledger, never
  `<repo>/sub/.kubic/`.
- The model on every record is the model the session runs: `kubic run` reads
  it after the stored-model rule (`--session` without a pin keeps the
  session's own model, and both the record and `trajectory.json` say so).
  `model.thinking` is the thinking level the session runs, read from the
  conversation's agent document (a `/thinking` change mid-session is read
  at record time, so later rows name the new level).
- `process.pid` names the process that made the decision.
- `workspace.base` is the base revision the run started from: `HEAD` at
  run start, `none` outside git. A row that genuinely knows no better keeps
  the honest `unknown` instead of inventing a value.
- Turning approvals off (`--dangerously-skip-approvals` on `kubic`, `tui`,
  `run` or `sessions create`, or the in-session `Alt+A` / `/approvals off`)
  appends one `posture:full-access` row naming the session and the
  command; turning approvals back on (`Alt+A` again, or `/approvals on`) appends
  one `posture:approvals` row, so the ledger carries the posture history in
  order. A flip that would change nothing (the direction is already in
  force) is reported on the footer and writes no row. A `posture.json`
  change made during a session by anything else is refused and recorded
  once as `posture:changed-mid-session`.
- A failed ledger write never changes the decision.

| Flag | Meaning |
| --- | --- |
| `--posture <name>` | Filters on posture. |
| `--result <ok\|deny\|error>` | Filters on result. Any other value exits 2. |
| `--session <id>` | Filters on one session's rows. A whitespace-only value exits 2. |
| `--json` | Prints the matching records as a JSON array, with the same redaction. Exits 0. |

Back to the [docs index](../README.md). See also
[exit codes](exit-codes.md), [configuration](configuration.md), and
[doctor and debug](doctor-and-debug.md).
