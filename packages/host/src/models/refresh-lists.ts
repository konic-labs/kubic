// Fetches the newest model lists of the providers that are set up, for
// `kubic update`. Pi publishes them at pi.dev; the request names the provider
// and this Pi's version, and carries no key.

import { builtinProviders, PI_AI_VERSION } from '@kubic/agent/pi-boundary';
import { updateFileLocked } from '@kubic/exec/file-bridge';
import type { AssembledModels } from './catalogue.js';
import {
  isNewerList,
  type ModelList,
  modelListsPath,
  parseModelLists,
  type StoredLists,
  usableModels,
} from './model-lists.js';

const SOURCE = 'https://pi.dev/api/models/providers/';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 8 * 1024 * 1024;

export type RefreshedList =
  // `added`: the models Kubic did not know before.
  | { readonly provider: string; readonly added: readonly string[] }
  | { readonly provider: string; readonly failed: string };

interface RefreshDeps {
  readonly home: string;
  // Tests answer the requests.
  readonly fetch?: typeof fetch;
}

// `fetch failed` says nothing; its cause does.
function whyNot(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return 'pi.dev did not answer in time';
  const { cause } = error;
  return cause instanceof Error && cause.message !== ''
    ? `pi.dev could not be reached: ${cause.message}`
    : error.message;
}

async function readBody(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('pi.dev sent too long a list');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The published list of a provider; undefined when there is none, or none
// newer than the built-in one.
async function fetchList(
  provider: string,
  request: typeof fetch,
): Promise<ModelList | undefined> {
  const response = await request(
    `${SOURCE}${encodeURIComponent(provider)}?types=chat`,
    {
      headers: {
        accept: 'application/json',
        // pi.dev picks a list that this Pi can use.
        'user-agent': `pi/${PI_AI_VERSION} (kubic)`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (response.status === 404 || response.status === 501) return undefined;
  if (!response.ok) throw new Error(`pi.dev answered ${response.status}`);
  const published = Date.parse(response.headers.get('last-modified') ?? '');
  if (Number.isNaN(published)) throw new Error('pi.dev sent an undated list');
  let body: unknown;
  try {
    body = JSON.parse(await readBody(response));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!Array.isArray(body)) throw new Error('pi.dev sent no model list');
  const publishedAt = new Date(published).toISOString();
  return isNewerList(publishedAt) ? { publishedAt, models: body } : undefined;
}

function stored(current: string | undefined): Record<string, ModelList> {
  try {
    return current === undefined ? {} : parseModelLists(current);
  } catch {
    return {};
  }
}

/**
 * Fetches and stores the list of every built-in provider that is ready to
 * use. A list that cannot be fetched keeps the one Kubic has.
 */
export async function refreshModelLists(
  assembled: Pick<AssembledModels, 'models' | 'providers'>,
  deps: RefreshDeps,
): Promise<RefreshedList[]> {
  const fetched = new Map<string, ModelList | undefined>();
  const ready = builtinProviders().filter((provider) => {
    const info = assembled.providers.get(provider.id);
    return info?.origin === 'built-in' && info.usable;
  });
  const results = await Promise.all(
    ready.map(async (provider): Promise<RefreshedList> => {
      const { id } = provider;
      try {
        const list = await fetchList(id, deps.fetch ?? fetch);
        const models = usableModels(provider, list?.models ?? []);
        // Only what can be used is stored.
        fetched.set(id, list === undefined ? undefined : { ...list, models });
        const known = new Set(
          assembled.models.getModels(id).map((model) => model.id),
        );
        return {
          provider: id,
          added: models.map((model) => model.id).filter((m) => !known.has(m)),
        };
      } catch (error) {
        return { provider: id, failed: whyNot(error) };
      }
    }),
  );
  if (fetched.size > 0) {
    updateFileLocked(
      modelListsPath(deps.home),
      (current) => {
        const providers = stored(current);
        for (const [id, list] of fetched) {
          if (list === undefined) delete providers[id];
          else providers[id] = list;
        }
        const next: StoredLists = { pi: PI_AI_VERSION, providers };
        return `${JSON.stringify(next)}\n`;
      },
      { mode: 0o600 },
    );
  }
  return results;
}
