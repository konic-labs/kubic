// `kubic update`: installs the latest published Kubic over the running one,
// then fetches the newest model lists.
// npm does the work, both the question what the latest version is and the
// install, so a registry mirror, a proxy and npm's own integrity checks apply
// as they did when Kubic was installed.

import {
  type CommandResult,
  EXIT_FAILED,
  EXIT_OK,
} from '@kubic/core/cli/exit-codes';
import { nextActions, statusMark } from '@kubic/core/cli/kit';
import type { NpmResult, NpmRun } from '@kubic/exec/npm';
import { type CliIo, diagnosticsOf, themeOf } from '../cli/index.js';
import type { RefreshedList } from '../models/index.js';
import type { Install } from './install.js';
import { reportModelLists } from './model-lists.js';

export interface UpdateCommandOptions {
  // Say what is available, change nothing.
  readonly check?: boolean;
  // Fetch the model lists and leave Kubic as it is.
  readonly models?: boolean;
}

export interface UpdateDeps extends CliIo {
  // The version that is running.
  readonly version: string;
  readonly install: Install;
  // A directory outside any project, so that no project's .npmrc is read.
  readonly cwd: string;
  readonly npm: NpmRun;
  // The version on disk at the running install's place.
  readonly installedVersion: () => string;
  // Fetches the model lists of the providers that are set up.
  readonly refreshLists: () => Promise<readonly RefreshedList[]>;
  // Has the Kubic that was just installed fetch them.
  readonly refreshWithInstalled: () => Promise<void>;
  // Shown while npm or a request works, on a terminal.
  readonly progress?: {
    start(text: string): void;
    stop(): void;
  };
}

const LOOKUP_MS = 30_000;
const INSTALL_MS = 10 * 60_000;
const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/u;
const RELEASES = 'https://github.com/konic-labs/kubic/releases/tag/';

/**
 * Below 0 when `a` is older than `b`. A pre-release is older than its release.
 * @internal
 */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => {
    const [release = '', ...pre] = version.split('-');
    return [...release.split('.').map(Number), pre.length > 0 ? 0 : 1];
  };
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < 4; index += 1) {
    const step = (left[index] ?? 0) - (right[index] ?? 0);
    if (step !== 0) return step;
  }
  return 0;
}

// Lines npm prints for its own developers: the stack, the error object as
// code, and where the log is.
const NPM_NOISE =
  /^(\s+at |\s+\w+: .*,?$|\s*[{}]$|(errno|syscall|path|dest) |A complete log of this run)/u;

// npm's own words about a failure, without the lines that explain nothing.
function npmSays(result: NpmResult): string[] {
  if (result.problem === 'missing') {
    return ['npm was not found: it comes with Node.js'];
  }
  if (result.problem === 'timeout')
    return ['npm took too long and was stopped'];
  return result.stderr
    .split('\n')
    .map((line) => line.trimEnd().replace(/^npm (error|ERR!) ?/u, ''))
    .filter((line) => line !== '' && !NPM_NOISE.test(line))
    .slice(0, 12)
    .map((line) => `npm: ${line}`);
}

async function latestVersion(
  deps: UpdateDeps,
): Promise<string | { readonly said: readonly string[] }> {
  const result = await deps.npm(
    ['view', 'kubic', 'dist-tags.latest', '--prefer-online'],
    { cwd: deps.cwd, timeoutMs: LOOKUP_MS },
  );
  const version = result.stdout.trim();
  if (result.status === 0 && RELEASE.test(version)) return version;
  const said = npmSays(result);
  return {
    said: said.length > 0 ? said : ['the registry names no latest version'],
  };
}

export async function runUpdateCommand(
  options: UpdateCommandOptions,
  deps: UpdateDeps,
): Promise<CommandResult> {
  const log = diagnosticsOf(deps);
  const theme = themeOf(deps);
  const { version, install } = deps;
  const refuse = (
    message: string,
    details: readonly string[],
  ): CommandResult => {
    log.error(message);
    for (const line of details) log.info(line);
    return { exitCode: EXIT_FAILED };
  };

  const updateLists = async (): Promise<boolean> => {
    deps.progress?.start('fetching the model lists');
    const lists = await deps.refreshLists();
    deps.progress?.stop();
    return reportModelLists(lists, { out: deps.out, warn: log.warn, theme });
  };
  if (options.models === true) {
    return { exitCode: (await updateLists()) ? EXIT_OK : EXIT_FAILED };
  }

  deps.progress?.start('asking npm for the latest version');
  const latest = await latestVersion(deps);
  deps.progress?.stop();
  if (typeof latest !== 'string') {
    return refuse('could not ask npm for the latest version', latest.said);
  }
  const step = compareVersions(version, latest);
  if (step >= 0) {
    deps.out(
      step === 0
        ? `kubic ${version} is the latest version`
        : `kubic ${version} is newer than the latest release, ${latest}`,
    );
    // Kubic itself is up to date: a list that is missing does not undo that.
    if (options.check !== true) await updateLists();
    return { exitCode: EXIT_OK };
  }
  const command = install.kind === 'npm' ? 'kubic update' : install.command;
  if (options.check === true) {
    deps.out(`kubic ${latest} is available, this is ${version}`);
    deps.out(nextActions(theme, [['update', command]]));
    return { exitCode: EXIT_OK };
  }
  if (install.kind !== 'npm') {
    return refuse(
      `kubic ${latest} is available, but Kubic cannot update this install: ${install.reason}`,
      [
        `update it with: ${command}`,
        'only the model lists: kubic update --models',
      ],
    );
  }

  deps.progress?.start(`installing kubic ${latest}`);
  const result = await deps.npm(
    [
      'install',
      '--global',
      ...['--prefix', install.prefix],
      // A release this Node is too old for is refused, not half installed.
      '--engine-strict',
      ...['--no-fund', '--no-audit', '--loglevel=error'],
      `kubic@${latest}`,
    ],
    { cwd: deps.cwd, timeoutMs: INSTALL_MS },
  );
  deps.progress?.stop();
  const now = deps.installedVersion();
  if (result.status !== 0 || now !== latest) {
    return refuse(
      now === version
        ? `kubic was not updated: ${version} is still installed`
        : `the update to kubic ${latest} did not finish`,
      npmSays(result),
    );
  }
  deps.out(
    `${deps.fancy === true ? `${statusMark(theme, 'ok')} ` : ''}updated kubic ${version} to ${latest}`,
  );
  deps.out(nextActions(theme, [['what changed', `${RELEASES}v${latest}`]]));
  await deps.refreshWithInstalled();
  return { exitCode: EXIT_OK };
}
