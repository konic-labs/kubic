// The model lists `kubic update` fetched, laid over Pi's built-in ones. Pi
// publishes a list for each provider between its releases, while the built-in
// one is as old as the Pi release inside this Kubic.
//
// A list comes from a server, so an entry only describes a model. Where a
// request goes and which headers it carries stay what the built-in provider
// does already: an entry with an address or an API that provider does not use
// is left out.

import { join } from 'node:path';
import type { builtinProviders } from '@kubic/agent/pi-boundary';
import {
  getBuiltinModelDataGeneratedAt,
  PI_AI_VERSION,
} from '@kubic/agent/pi-boundary';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';

export type BuiltinProvider = ReturnType<typeof builtinProviders>[number];
type ListedModel = ReturnType<BuiltinProvider['getModels']>[number];
type Fields = Readonly<Record<string, unknown>>;

export interface ModelList {
  // When Pi published it (ISO).
  readonly publishedAt: string;
  readonly models: readonly unknown[];
}

// The file: the lists by provider, and the Pi they were fetched for.
export interface StoredLists {
  readonly pi: string;
  readonly providers: Readonly<Record<string, ModelList>>;
}

export function modelListsPath(home: string): string {
  return join(home, '.kubic', 'models', 'lists.json');
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Ids and names reach the terminal: no control or invisible characters.
const isLabel = (value: unknown): value is string =>
  typeof value === 'string' && /^[^\p{C}]{1,200}$/u.test(value);

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

// Every number in a price, its tiers included.
function isPrice(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0;
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every(isPrice)
  );
}

const PRICES = ['input', 'output', 'cacheRead', 'cacheWrite'];
const INPUTS: readonly unknown[] = ['text', 'image'];
// What an entry may leave out, each an object Pi's request code reads.
const DETAILS = [
  'compat',
  'thinkingLevelMap',
  'inputLimits',
  'promptCache',
] as const;

const endpointOf = (model: { api?: unknown; baseUrl?: unknown }): string =>
  `${model.api} ${model.baseUrl}`;

/** The entries of `models` this Kubic can use with `provider`. */
export function usableModels(
  provider: BuiltinProvider,
  models: readonly unknown[],
): ListedModel[] {
  const own = provider.getModels();
  const byId = new Map(own.map((model) => [model.id, model]));
  const byEndpoint = new Map(own.map((model) => [endpointOf(model), model]));
  const usable: ListedModel[] = [];
  for (const entry of models) {
    if (!isFields(entry)) continue;
    const { id, name, reasoning, input, cost, contextWindow, maxTokens } =
      entry;
    const peer = byEndpoint.get(endpointOf(entry));
    if (
      peer === undefined ||
      (entry.type !== undefined && entry.type !== 'chat') ||
      !isLabel(id) ||
      !isCount(contextWindow) ||
      !isCount(maxTokens) ||
      !Array.isArray(input) ||
      !input.every((kind) => INPUTS.includes(kind)) ||
      !isFields(cost) ||
      !PRICES.every((key) => typeof cost[key] === 'number') ||
      !isPrice(cost) ||
      DETAILS.some((key) => entry[key] !== undefined && !isFields(entry[key]))
    ) {
      continue;
    }
    const known: Record<string, unknown> = { ...byId.get(id) };
    for (const key of DETAILS) {
      delete known[key];
      if (entry[key] !== undefined) known[key] = entry[key];
    }
    usable.push({
      ...known,
      id,
      name: isLabel(name) ? name : id,
      provider: provider.id,
      api: peer.api,
      baseUrl: peer.baseUrl,
      ...(peer.headers === undefined ? {} : { headers: peer.headers }),
      reasoning: reasoning === true,
      input,
      cost,
      contextWindow,
      maxTokens,
    } as unknown as ListedModel);
  }
  return usable;
}

// The built-in order stays and new models come last, so the model a run
// takes without a choice does not change.
function laidOver<T extends { id: string; type?: string }>(
  own: readonly T[],
  fetched: readonly T[],
): T[] {
  const merged = new Map<string, T>();
  for (const model of [...own, ...fetched]) {
    merged.set(`${model.type ?? 'chat'} ${model.id}`, model);
  }
  return [...merged.values()];
}

/** `provider` with the fetched list over its own. */
export function withModelList(
  provider: BuiltinProvider,
  list: ModelList,
): BuiltinProvider {
  const fetched = usableModels(provider, list.models);
  const all = provider.getAllModels?.bind(provider);
  return {
    ...provider,
    getModels: () => laidOver(provider.getModels(), fetched),
    ...(all === undefined
      ? {}
      : { getAllModels: () => laidOver(all(), fetched) }),
  };
}

/** Whether a list says more than the one built into this Kubic. */
export function isNewerList(publishedAt: string): boolean {
  const builtAt = getBuiltinModelDataGeneratedAt();
  return Date.parse(publishedAt) > (builtAt ?? 0);
}

/** The stored lists this Kubic can use, by provider. */
export function parseModelLists(text: string): Record<string, ModelList> {
  const stored: unknown = JSON.parse(text);
  if (!isFields(stored) || !isFields(stored.providers)) {
    throw new Error('not a file of model lists');
  }
  // Written for another Pi: an entry may ask for what this one cannot do.
  if (stored.pi !== PI_AI_VERSION) return {};
  const lists: Record<string, ModelList> = {};
  for (const [provider, list] of Object.entries(stored.providers)) {
    if (
      isFields(list) &&
      typeof list.publishedAt === 'string' &&
      Array.isArray(list.models) &&
      isNewerList(list.publishedAt)
    ) {
      lists[provider] = { publishedAt: list.publishedAt, models: list.models };
    }
  }
  return lists;
}

/** The lists stored under `home`, and what to say about them. */
export function readModelLists(home: string): {
  readonly lists: Readonly<Record<string, ModelList>>;
  readonly note?: string;
} {
  const path = modelListsPath(home);
  const bridge = createNodeFileBridge('/');
  if (!bridge.exists(path)) return { lists: {} };
  try {
    const lists = parseModelLists(bridge.readTextFile(path));
    const names = Object.keys(lists);
    return names.length === 0
      ? { lists }
      : { lists, note: `loaded model lists: ${path}: ${names.join(', ')}` };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { lists: {}, note: `model lists ignored: ${path}: ${why}` };
  }
}
