// The flags of the commands that open live sessions (`kubic tui`,
// `kubic acp`), and the parts `kubic run` shares with them.
import type { Command, OptionValues } from '@commander-js/extra-typings';
import { InvalidArgumentError } from '@commander-js/extra-typings';
import type { ModelSelection } from '@kubic/agent/model-select';
import { parseModelFlag, parseThinkingFlag } from '@kubic/agent/model-select';
import { CliUsageError } from '@kubic/core/cli/exit-codes';
import { collect, rule } from '../cli/argv.js';
import type { LiveCommandOptions } from '../session/live-options.js';

// The `--model` help: one sentence per behaviour the
// flag actually has, no promise the cli layer does not keep.
export const MODEL_FLAG_HELP =
  'override the model for this invocation (provider/id; beats env and file, never a frozen enterprise key)';
// The `--thinking` help: one sentence per behaviour the
// flag actually has, no promise the cli layer does not keep.
export const THINKING_FLAG_HELP =
  'override the thinking level for this invocation (beats env and file, never a frozen enterprise key)';

// `--tools read,ls` — one comma-separated
// value, repeatable. An empty list is a usage error (use `--no-tools` for
// the empty set); unknown names and class conflicts are refused by the
// runner/boot with the reason.
function toolList(value: string): string[] {
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) {
    throw new InvalidArgumentError('needs at least one tool name');
  }
  return names;
}

// commander's negated `--no-tools` can leave `false` as the previous value
// (the order `--no-tools --tools x`), which the shared collector would try
// to spread. Tolerating it lets the parse finish so the action's raw-argv
// mutual-exclusion check can refuse both forms cleanly.
export function collectTools(): (
  value: string,
  previous: string[][],
) => string[][] {
  const one = rule(toolList);
  return (value, previous) => [
    ...(Array.isArray(previous) ? previous : []),
    one(value),
  ];
}

// commander's `--no-tools` negates the `tools` option (its value becomes
// false), so both selection forms arrive on one key. Normalize to
// (names, noTools) and refuse both-given from the raw argv — order decides
// which value commander keeps, and a silent last-wins would be the
// dishonest half.
export function toolSelectionOf(
  parsed: false | string[][] | undefined,
  rest: readonly string[],
): { tools: string[]; noTools: boolean } {
  const rawTools = rest.some(
    (token) => token === '--tools' || token.startsWith('--tools='),
  );
  const rawNoTools = rest.includes('--no-tools');
  if (rawTools && rawNoTools) {
    throw new CliUsageError(
      '--tools and --no-tools are mutually exclusive — pass one',
    );
  }
  return {
    tools: Array.isArray(parsed) ? parsed.flat() : [],
    noTools: parsed === false,
  };
}

/** Adds the live session flags to `command`. */
export function withLiveFlags<
  Args extends unknown[],
  Opts extends OptionValues,
  Global extends OptionValues,
>(command: Command<Args, Opts, Global>) {
  return command
    .option('--model <provider/id>', MODEL_FLAG_HELP, rule(parseModelFlag))
    .option('--thinking <level>', THINKING_FLAG_HELP, rule(parseThinkingFlag))
    .option('--role <name>', 'boot as the role in .kubic/roles/<name>.md')
    .option(
      '--skill <path>',
      'add one skill explicitly (repeatable)',
      collect((value: string) => value),
      [] as string[],
    )
    .option('--no-skills', 'disable layered skill discovery')
    .option(
      '--dangerously-skip-approvals',
      'enable full access (no approval asks) for THIS session only — recorded in posture.json and the audit ledger, never in config',
    )
    .option(
      '--tools <a,b,...>',
      'narrow the tool set to these tools (comma-separated, repeatable; intersected with the permission classes and any --role set)',
      collectTools(),
      [] as string[][],
    )
    .option('--no-tools', 'run with no tools at all (chat only)');
}

// Those flags as commander parsed them.
interface ParsedLiveFlags {
  readonly role?: string | undefined;
  readonly skill: string[];
  readonly skills?: boolean | undefined;
  readonly model?: ModelSelection | undefined;
  readonly dangerouslySkipApprovals?: true | undefined;
  readonly tools?: false | string[][] | undefined;
}

/**
 * The runner's options. Both tool selection forms at once is a usage error
 * naming both (the boot re-validates names and agreement).
 */
export function liveCommandOptions(
  opts: ParsedLiveFlags,
  rest: readonly string[],
): LiveCommandOptions {
  const selection = toolSelectionOf(opts.tools, rest);
  return {
    ...(opts.role === undefined ? {} : { role: opts.role }),
    ...(opts.skill.length === 0 ? {} : { skills: opts.skill }),
    ...(opts.skills === false ? { noSkills: true } : {}),
    ...(opts.model === undefined ? {} : { model: opts.model }),
    ...(opts.dangerouslySkipApprovals === true
      ? { dangerouslySkipApprovals: true }
      : {}),
    ...(selection.tools.length === 0 ? {} : { tools: selection.tools }),
    ...(selection.noTools ? { noTools: true } : {}),
  };
}
