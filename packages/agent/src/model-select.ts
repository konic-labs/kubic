// Model selection, one-way escalation, thinking clamp.
//
// Selection chain: explicit CLI selection (--model provider/id) beats the
// recorded config default, which beats the implicit pick: the first usable
// provider's default model (`defaultModelOf`). Escalation climbs
// a caller-supplied ladder only (one-way: never down, never sideways off
// the ladder), every step recorded with reason, total steps bounded.
// Thinking levels clamp to what the model supports (Pi owns the map);
// the level itself persists as durable agent state through `configure()`
// + `pi.agent`, never a sidecar — attach restores it from
// the storage.

import { suggest } from '@kubic/core/suggest';
import { isThinkingLevel, THINKING_LEVELS } from './models-config/index.js';
import {
  builtinProviders,
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Model,
  type ModelThinkingLevel,
  type MutableModels,
} from './pi-boundary.js';

export class ModelSelectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelSelectError';
  }
}

// No model at all — no provider has a key and no explicit or
// configured model was named. The TUI answers it with the first screen's
// no-key block instead of a bare error line.
export class NoModelAvailableError extends ModelSelectError {
  constructor(message: string) {
    super(message);
    this.name = 'NoModelAvailableError';
  }
}

export interface ModelSelection {
  provider: string;
  id: string;
}

export type AnyModel = Model<string>;

// The coding default of each widely used built-in provider, best first: the
// first id the catalogue still lists wins. Pi's catalogue order is not a
// preference (it starts with gpt-4 for openai and a deep-research preview for
// google), so the implicit pick and `kubic setup` take these instead.
/** @internal */
export const CURATED_DEFAULTS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6'],
  openai: ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.5', 'gpt-5.3-codex', 'gpt-5'],
  azure: ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.5', 'gpt-5.3-codex', 'gpt-5'],
  'openai-codex': ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.5'],
  google: ['gemini-3.1-pro-preview', 'gemini-2.5-pro'],
  'google-vertex': ['gemini-3.1-pro-preview', 'gemini-2.5-pro'],
  openrouter: [
    '~anthropic/claude-sonnet-latest',
    'anthropic/claude-sonnet-5.5',
    'anthropic/claude-sonnet-4.6',
  ],
  'amazon-bedrock': [
    'global.anthropic.claude-sonnet-5-5',
    'global.anthropic.claude-sonnet-5',
    'global.anthropic.claude-sonnet-4-6',
    'anthropic.claude-sonnet-5-5',
    'anthropic.claude-sonnet-4-6',
  ],
  'github-copilot': ['claude-sonnet-5.5', 'claude-sonnet-4.6', 'gpt-5.5'],
  xai: ['grok-4.7', 'grok-4.6'],
  mistral: ['devstral-latest', 'mistral-medium-latest'],
  deepseek: ['deepseek-v4-pro', 'deepseek-flash'],
  groq: ['openai/gpt-oss-120b'],
};

// Built-in providers that had another name in an earlier Kubic.
const RENAMED_PROVIDERS: Readonly<Record<string, string>> = {
  'azure-openai-responses': 'azure',
};

// What the fallback for a curated provider skips when none of its curated
// ids is listed: previews, research, realtime, media and small variants.
const NOT_A_DEFAULT =
  /(preview|deep-research|realtime|audio|tts|transcribe|image|embed|moderation|computer-use|live|nano|lite|micro|mini|instant|:batch|:free)/iu;

// The model the implicit pick takes from a provider: its curated default, else
// (for a curated provider whose ids have all gone) the first model of at least
// 128k tokens that is not a preview or small variant. Any other provider —
// models.json providers included — keeps its own first model.
export function defaultModelOf(
  models: MutableModels,
  provider: string,
): AnyModel | undefined {
  const all = models.getModels(provider);
  const curated = CURATED_DEFAULTS[provider];
  if (curated === undefined) return all[0] as AnyModel | undefined;
  // A fetched model list adds models, and none of them becomes the default
  // before a Kubic is released with it.
  const released = builtinProviders()
    .find(({ id }) => id === provider)
    ?.getModels();
  const own = all.filter(({ id }) =>
    released?.some((model) => model.id === id),
  );
  const choices = own.length > 0 ? own : all;
  for (const id of curated) {
    const hit = choices.find((model) => model.id === id);
    if (hit !== undefined) return hit as AnyModel;
  }
  const capable = choices.find(
    (model) =>
      !NOT_A_DEFAULT.test(model.id) && (model.contextWindow ?? 0) >= 128_000,
  );
  return (capable ?? choices[0]) as AnyModel | undefined;
}

// The id may be newer than this Kubic, or gone from Pi's list since its maker
// retired it: name the list and the command that renews it. Not for a
// models.json provider, whose models the user lists.
function modelListHint(provider: string): string {
  return builtinProviders().some(({ id }) => id === provider)
    ? `kubic models ${provider} lists its models, kubic update --models fetches newer ones`
    : '';
}

export function selectModel(
  models: MutableModels,
  explicit?: ModelSelection,
  configDefault?: ModelSelection,
  // The providers the implicit first-available pick may use,
  // in preference order. The assembly lists models.json customs first and
  // leaves out every built-in whose auth is not configured, so a keyless
  // built-in is never selected silently. Omitted: every registered
  // provider, in registration order.
  fallbackProviders?: readonly string[],
): AnyModel {
  const pick = (sel: ModelSelection, origin: string): AnyModel => {
    const provider = models.getProvider(sel.provider);
    if (provider === undefined) {
      // Name the closest registered provider, if any.
      const [close] =
        sel.provider in RENAMED_PROVIDERS
          ? [RENAMED_PROVIDERS[sel.provider]]
          : suggest(
              sel.provider,
              models.getProviders().map((candidate) => candidate.id),
            );
      throw new ModelSelectError(
        `unknown provider '${sel.provider}' (${origin})${close === undefined ? '' : `; did you mean '${close}'?`}`,
      );
    }
    const model = models.getModel(sel.provider, sel.id);
    if (model === undefined) {
      const [close] = suggest(
        sel.id,
        models.getModels(sel.provider).map((candidate) => candidate.id),
      );
      const hints = [
        close === undefined ? '' : `did you mean '${close}'?`,
        modelListHint(sel.provider),
      ].filter((hint) => hint !== '');
      throw new ModelSelectError(
        `unknown model '${sel.id}' on provider '${sel.provider}' (${origin})${hints.length === 0 ? '' : `; ${hints.join(' ')}`}`,
      );
    }
    return model as AnyModel;
  };
  if (explicit !== undefined) return pick(explicit, '--model');
  if (configDefault !== undefined) return pick(configDefault, 'config default');
  const candidates =
    fallbackProviders ?? models.getProviders().map((provider) => provider.id);
  for (const providerId of candidates) {
    const chosen = defaultModelOf(models, providerId);
    if (chosen !== undefined) return chosen;
  }
  throw new NoModelAvailableError(
    fallbackProviders === undefined
      ? 'no models available: register a provider first'
      : "no models available: register a provider first (set a built-in provider's env key, e.g. ANTHROPIC_API_KEY, or add models.json)",
  );
}

// The `--thinking <level>` value rule: the level vocabulary is
// the shared one, so `--thinking banana` is refused by name with the levels
// that exist — the same wording `/thinking` uses (apps/kubic/src/tui/commands/parse.ts).
export function parseThinkingFlag(flag: string): ModelThinkingLevel {
  if (!isThinkingLevel(flag)) {
    throw new ModelSelectError(
      `unknown thinking level '${flag}' (levels: ${THINKING_LEVELS.join(', ')})`,
    );
  }
  return flag;
}

export function parseModelFlag(flag: string): ModelSelection {
  const slash = flag.indexOf('/');
  if (slash <= 0 || slash === flag.length - 1) {
    throw new ModelSelectError(
      `--model must be 'provider/id' (got ${JSON.stringify(flag)})`,
    );
  }
  return { provider: flag.slice(0, slash), id: flag.slice(slash + 1) };
}

interface EscalationRecord {
  from: string;
  to: string;
  reason: string;
  at: number;
}

export interface EscalationLadder {
  steps: string[];
  maxEscalations: number;
  record: EscalationRecord[];
}

class EscalationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EscalationError';
  }
}

export function escalateModel(
  ladder: EscalationLadder,
  from: string,
  to: string,
  reason: string,
): { to: string } {
  validateEscalation(ladder, from, to);
  ladder.record.push({ from, to, reason, at: Date.now() });
  return { to };
}

// Side-effect-free pre-check for escalateModel: throws the same errors
// without consuming escalation budget. The lane validates with this
// BEFORE touching the live lane, applies the model switch, and only then
// records via escalateModel — so a refused or failed switch never burns
// budget. (No-op from==to steps pass here; the lane rejects those
// explicitly so a redundant event is never recorded.)
export function validateEscalation(
  ladder: EscalationLadder,
  from: string,
  to: string,
): void {
  if (ladder.record.length >= ladder.maxEscalations) {
    throw new EscalationError(
      `escalation bounded: ${ladder.record.length} steps already (max ${ladder.maxEscalations})`,
    );
  }
  const fromAt = ladder.steps.indexOf(from);
  const toAt = ladder.steps.indexOf(to);
  if (fromAt === -1 || toAt === -1) {
    throw new EscalationError(
      `escalation off-ladder refused: '${from}' -> '${to}'`,
    );
  }
  if (toAt < fromAt) {
    throw new EscalationError(
      `escalation is one-way: refusing down-step '${from}' -> '${to}'`,
    );
  }
}

export function supportedThinking(
  _models: MutableModels,
  model: AnyModel,
): ModelThinkingLevel[] {
  return getSupportedThinkingLevels(model);
}

export function clampThinking(
  _models: MutableModels,
  model: AnyModel,
  level: ModelThinkingLevel,
): ModelThinkingLevel {
  return clampThinkingLevel(model, level);
}

// A requested level with the name of whoever requested it: 'cli'/'env'/
// 'enterprise' for a per-run override, a config layer name otherwise.
interface ThinkingRequest {
  level: string;
  source: string;
}

export interface ThinkingInputs {
  // A per-run override (--thinking, KUBIC_MODEL_THINKING, or an enterprise
  // freeze): beats everything, including the session's persisted level.
  override?: ThinkingRequest;
  // The level the session recorded at its last boot (restored on attach).
  persisted?: ModelThinkingLevel | null;
  // The role's `thinking` default (`[roles.<name>] thinking`).
  role?: string;
  // `[model] thinking` from the config file layers.
  config?: ThinkingRequest;
}

export interface ResolvedThinking {
  // What the lane boots with — always one of the model's supported levels.
  level: ModelThinkingLevel;
  // cli | env | enterprise | session | role | <config layer> | default
  source: string;
  // Present when the requested level was clamped: names the model, the
  // request and the level applied instead.
  notice?: string;
}

// Pick the requested level by precedence
// override > session > role > config, then clamp it to what the model
// supports. Pi owns the support map; an unsupported request is never
// silently rewritten — the notice says what happened.
export function resolveThinkingLevel(
  model: AnyModel,
  inputs: ThinkingInputs,
): ResolvedThinking {
  const request: ThinkingRequest | undefined =
    inputs.override ??
    (inputs.persisted === undefined || inputs.persisted === null
      ? undefined
      : { level: inputs.persisted, source: 'session' }) ??
    (inputs.role === undefined
      ? undefined
      : { level: inputs.role, source: 'role' }) ??
    inputs.config;
  if (request === undefined) return { level: 'off', source: 'default' };
  if (!isThinkingLevel(request.level)) {
    throw new ModelSelectError(
      `thinking level ${JSON.stringify(request.level)} (${request.source}) is not one of the known levels`,
    );
  }
  const level = clampThinkingLevel(model, request.level);
  if (level === request.level) return { level, source: request.source };
  return {
    level,
    source: request.source,
    notice: `thinking '${request.level}' (${request.source}) is not supported by ${model.provider}/${model.id}; clamped to '${level}' (supported: ${getSupportedThinkingLevels(model).join(', ')})`,
  };
}
