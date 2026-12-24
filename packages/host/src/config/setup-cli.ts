// `kubic setup`: from "installed" to
// "ready" in under a minute — pick a provider whose key is detected (or type
// a key, when there is none), a default model and its thinking level, answer
// the project trust question when there is one, and save the key to the
// keychain and `[model]` to the global config.toml (every other line of that
// file preserved). Interactive only; a cancelled step writes nothing.

import {
  type CommandResult,
  EXIT_CANCELLED,
  EXIT_FAILED,
  EXIT_OK,
  EXIT_PROVIDER,
  EXIT_USAGE,
  type ExitCode,
} from '@kubic/core/cli/exit-codes';
import type { SelectChoice } from '@kubic/core/cli/prompt';
import { type CliIo, diagnosticsOf } from '../cli/index.js';
import { formatContext } from '../models/index.js';
import { upsertModelTable } from './toml-model.js';

interface SetupModelChoice {
  readonly id: string;
  readonly contextWindow?: number;
  readonly thinking: readonly string[];
}

export interface SetupProviderChoice {
  readonly id: string;
  /** Where its key comes from (`ANTHROPIC_API_KEY`, `AWS_PROFILE`, a path). */
  readonly auth?: string;
  readonly models: readonly SetupModelChoice[];
  /** The model preselected for this provider: its curated default. */
  readonly suggested?: string;
}

export interface SetupUi {
  intro(title: string): void;
  step(message: string): void;
  select<T extends string>(
    message: string,
    choices: readonly SelectChoice<T>[],
    initial?: T,
  ): Promise<T | null>;
  confirm(message: string, initial: boolean): Promise<boolean | null>;
  /** A line typed without echo; null when cancelled. */
  secret(message: string): Promise<string | null>;
  outro(message: string): void;
  cancel(message: string): void;
}

/** Where a typed key goes, and which providers one key is enough for. */
export interface SetupKeys {
  /** The keychain, for the messages (`the macOS keychain`). */
  readonly place: string;
  /** Why no key can be kept on this machine. */
  readonly unavailable?: string;
  /** The providers, `auth` the variable their key stands for. */
  readonly providers: () => Promise<
    readonly (SetupProviderChoice & { readonly auth: string })[]
  >;
  /** Throws with the reason when the keychain refuses the key. */
  readonly store: (variable: string, key: string) => void;
}

export interface SetupDeps extends CliIo {
  /** stdin AND stdout are a TTY. */
  readonly interactive: boolean;
  /** The prompt frame; built lazily so a refusal never loads it. */
  readonly ui: () => Promise<SetupUi>;
  /** Usable providers (a key is configured), testing provider excluded. */
  readonly providers: readonly SetupProviderChoice[];
  /** For a machine where no provider has a key yet. */
  readonly keys: SetupKeys;
  /** The model a run would use now (`provider/id`), preselected. */
  readonly current?: string;
  /** A frozen enterprise `[model]` (`provider/id`): no model question. */
  readonly enterpriseModel?: string;
  /**
   * The project trust question when this directory has a project layer
   * and no recorded decision; `undefined` when there is nothing to ask.
   */
  readonly trust?: (
    confirm: (message: string) => Promise<boolean | null>,
  ) => Promise<boolean | undefined>;
  /** The global config.toml to update. */
  readonly configPath: string;
  readonly readConfig: () => string | undefined;
  readonly writeConfig: (text: string) => void;
}

export interface SetupCommandOptions {
  /** An editor opened this terminal (`kubic acp --setup`). */
  readonly fromEditor?: boolean;
}

const NO_KEY_LINES = [
  'set a key, then run kubic setup again:',
  '  export ANTHROPIC_API_KEY=…     anthropic',
  '  export OPENAI_API_KEY=…        openai',
  '  export OPENROUTER_API_KEY=…    many models through one key',
  '  export AWS_PROFILE=… AWS_REGION=…                          amazon-bedrock',
  '  export GOOGLE_CLOUD_PROJECT=… GOOGLE_CLOUD_LOCATION=…      google-vertex (after gcloud auth application-default login)',
  '  export AZURE_OPENAI_API_KEY=… AZURE_OPENAI_RESOURCE_NAME=…  azure',
  '  or add a local model in ~/.kubic/models/models.json',
];

// An editor's agent never sees what a terminal exports.
function otherWays(fromEditor: boolean): string[] {
  if (!fromEditor) return NO_KEY_LINES;
  return [
    "set one as `env` in the editor's settings for Kubic:",
    ...NO_KEY_LINES.slice(1).map((line) => line.replace('export ', '')),
  ];
}

function modelHint(model: SetupModelChoice): string {
  const thinks = model.thinking.some((level) => level !== 'off');
  return `${formatContext(model.contextWindow)} ctx · ${thinks ? 'thinking' : 'no thinking'}`;
}

function defaultThinking(levels: readonly string[]): string {
  for (const preferred of ['medium', 'high', 'low']) {
    if (levels.includes(preferred)) return preferred;
  }
  return levels.find((level) => level !== 'off') ?? 'off';
}

interface ChosenModel {
  readonly provider: string;
  readonly id: string;
  readonly thinking?: string;
}

// A key typed in this run, kept once every question is answered.
interface TypedKey {
  readonly variable: string;
  readonly key: string;
}

// A question that ended the setup: nothing was written, and the reason is on
// the screen.
class SetupEnd extends Error {
  readonly exitCode: ExitCode;

  constructor(exitCode: ExitCode) {
    super('setup ended');
    this.exitCode = exitCode;
  }
}

function answered<T>(ui: SetupUi, answer: T | null): T {
  if (answer !== null) return answer;
  ui.cancel('setup cancelled — nothing was written');
  throw new SetupEnd(EXIT_CANCELLED);
}

const OTHER = 'other';

// No provider has a key: one is typed here. `pinned` is the provider the
// organization's model needs, so there is nothing to choose.
async function askForKey(
  deps: SetupDeps,
  ui: SetupUi,
  pinned: string | undefined,
  fromEditor: boolean,
): Promise<{ provider: SetupProviderChoice; typed: TypedKey }> {
  const { keys } = deps;
  const withoutKey = (reason: string): SetupEnd => {
    ui.cancel([reason, ...otherWays(fromEditor)].join('\n'));
    return new SetupEnd(EXIT_PROVIDER);
  };
  const none = 'no model provider has a key';
  if (keys.unavailable !== undefined) {
    throw withoutKey(`${none}, and none can be kept here: ${keys.unavailable}`);
  }
  const all = await keys.providers();
  const offered =
    pinned === undefined ? all : all.filter(({ id }) => id === pinned);
  if (offered.length === 0) throw withoutKey(none);
  ui.step(`No model provider has a key yet. It is kept in ${keys.place}`);
  const current = deps.current?.split('/')[0];
  const id =
    pinned ??
    answered(
      ui,
      await ui.select(
        'Provider',
        [
          ...offered.map((choice) => ({
            value: choice.id,
            label: choice.id,
            hint: choice.auth,
          })),
          {
            value: OTHER,
            label: 'something else',
            hint: 'a cloud account, a local model',
          },
        ],
        offered.some((choice) => choice.id === current) ? current : undefined,
      ),
    );
  const provider = offered.find((choice) => choice.id === id);
  if (provider === undefined) throw withoutKey(none);
  const key = answered(
    ui,
    await ui.secret(`Key for ${provider.id} (${provider.auth})`),
  ).trim();
  if (key === '') throw withoutKey(`no key was given for ${provider.id}`);
  return { provider, typed: { variable: provider.auth, key } };
}

async function pickProvider(
  deps: SetupDeps,
  ui: SetupUi,
): Promise<SetupProviderChoice> {
  const [first, ...others] = deps.providers as [
    SetupProviderChoice,
    ...SetupProviderChoice[],
  ];
  if (others.length === 0) {
    ui.step(
      `Provider  ${first.id}${first.auth === undefined ? '' : ` — key from ${first.auth}`}`,
    );
    return first;
  }
  const current = deps.current?.split('/')[0];
  const picked = answered(
    ui,
    await ui.select(
      'Provider',
      deps.providers.map((choice) => ({
        value: choice.id,
        label: choice.id,
        ...(choice.auth === undefined
          ? {}
          : { hint: `key from ${choice.auth}` }),
      })),
      deps.providers.some((choice) => choice.id === current)
        ? current
        : undefined,
    ),
  );
  return deps.providers.find((choice) => choice.id === picked) ?? first;
}

async function pickModel(
  deps: SetupDeps,
  ui: SetupUi,
  provider: SetupProviderChoice,
): Promise<ChosenModel> {
  if (provider.models.length === 0) {
    diagnosticsOf(deps).error(`provider '${provider.id}' lists no chat models`);
    throw new SetupEnd(EXIT_PROVIDER);
  }
  const currentId = deps.current?.startsWith(`${provider.id}/`)
    ? deps.current.slice(provider.id.length + 1)
    : undefined;
  const id = answered(
    ui,
    await ui.select(
      'Default model',
      provider.models.map((choice) => ({
        value: choice.id,
        label: choice.id,
        hint: modelHint(choice),
      })),
      provider.models.some((choice) => choice.id === currentId)
        ? currentId
        : provider.suggested,
    ),
  );
  const levels =
    provider.models.find((choice) => choice.id === id)?.thinking ?? [];
  if (levels.every((level) => level === 'off')) {
    return { provider: provider.id, id };
  }
  const thinking = answered(
    ui,
    await ui.select(
      'Thinking level',
      levels.map((level) => ({ value: level, label: level })),
      defaultThinking(levels),
    ),
  );
  return { provider: provider.id, id, thinking };
}

async function askTrust(deps: SetupDeps, ui: SetupUi): Promise<void> {
  if (deps.trust === undefined) return;
  let cancelled = false;
  const decision = await deps.trust(async (message) => {
    const answer = await ui.confirm(message, false);
    if (answer === null) cancelled = true;
    return answer;
  });
  if (cancelled) answered(ui, null);
  if (decision === undefined) return;
  ui.step(
    decision ? 'Project trusted' : 'Project not trusted — kubic trust later',
  );
}

// The key first: a default model without it would only fail later.
function save(
  deps: SetupDeps,
  ui: SetupUi,
  typed: TypedKey | undefined,
  model: ChosenModel | undefined,
): void {
  const log = diagnosticsOf(deps);
  const reasonOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
  if (typed !== undefined) {
    try {
      deps.keys.store(typed.variable, typed.key);
    } catch (error) {
      log.error(reasonOf(error));
      throw new SetupEnd(EXIT_FAILED);
    }
    ui.step(`${typed.variable} is in ${deps.keys.place}`);
  }
  if (model === undefined) return;
  try {
    deps.writeConfig(upsertModelTable(deps.readConfig() ?? '', model));
  } catch (error) {
    log.error(`could not write ${deps.configPath}: ${reasonOf(error)}`);
    throw new SetupEnd(EXIT_FAILED);
  }
}

export async function runSetupCommand(
  options: SetupCommandOptions,
  deps: SetupDeps,
): Promise<CommandResult> {
  if (!deps.interactive) {
    diagnosticsOf(deps).error(
      'kubic setup is interactive: run it in a terminal, or set [model] provider/id in ~/.kubic/config.toml (or KUBIC_MODEL=<provider/id>)',
    );
    return { exitCode: EXIT_USAGE };
  }
  const ui = await deps.ui();
  ui.intro('kubic setup');
  const pinned = deps.enterpriseModel;
  const fromEditor = options.fromEditor === true;
  try {
    if (pinned !== undefined) {
      ui.step(`Model  ${pinned} — pinned by enterprise policy`);
    }
    const asked =
      deps.providers.length === 0
        ? await askForKey(deps, ui, pinned?.split('/')[0], fromEditor)
        : undefined;
    const model =
      pinned === undefined
        ? await pickModel(
            deps,
            ui,
            asked?.provider ?? (await pickProvider(deps, ui)),
          )
        : undefined;
    await askTrust(deps, ui);
    save(deps, ui, asked?.typed, model);
    const next = fromEditor ? 'go back to the editor' : 'run kubic to start';
    ui.outro(
      model === undefined
        ? `${asked === undefined ? 'nothing to save' : 'done'} — ${next}`
        : `saved to ${deps.configPath} — ${next}`,
    );
    return { exitCode: EXIT_OK };
  } catch (error) {
    if (error instanceof SetupEnd) return { exitCode: error.exitCode };
    throw error;
  }
}
