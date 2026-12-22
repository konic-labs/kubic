// The fetched model lists over the built-in ones: what an entry may change,
// what is refused, and what a refresh stores. Hermetic: a temp home, a
// stubbed env, and requests answered here.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultModelOf, selectModel } from '@kubic/agent/model-select';
import {
  builtinProviders,
  createModels,
  PI_AI_VERSION,
} from '@kubic/agent/pi-boundary';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { assembleModels } from './catalogue.js';
import { modelListsPath, usableModels, withModelList } from './model-lists.js';
import { refreshModelLists } from './refresh-lists.js';

const KEYS = { ANTHROPIC_API_KEY: 'x', GROQ_API_KEY: 'x' };
const LATER = 'Fri, 01 Jan 2100 00:00:00 GMT';

const NEW_MODEL = {
  id: 'claude-next',
  name: 'Claude Next',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  contextWindow: 1_000_000,
  maxTokens: 128_000,
  compat: { supportsStrictTools: true },
};

const provider = (id: string) => {
  const found = builtinProviders().find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(id);
  return found;
};

function store(home: string, content: unknown): void {
  const path = modelListsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

const lists = (models: readonly unknown[], over: object = {}) => ({
  pi: PI_AI_VERSION,
  providers: {
    anthropic: { publishedAt: '2100-01-01T00:00:00.000Z', models },
  },
  ...over,
});

const assemble = (home: string, env: Record<string, string> = KEYS) =>
  assembleModels(home, env, { home });

describe('a fetched model list', () => {
  it('adds models and corrects known ones, and keeps the rest', async () => {
    const home = tempDir('ml-');
    const before = (await assemble(home)).models.getModels('anthropic');
    const known = before[0];
    store(home, lists([{ ...NEW_MODEL, id: known?.id }, NEW_MODEL]));
    const { models, notes } = await assemble(home);
    const after = models.getModels('anthropic');
    expect(after.map((model) => model.id)).toEqual([
      ...before.map((model) => model.id),
      'claude-next',
    ]);
    expect(models.getModel('anthropic', known?.id ?? '')?.name).toBe(
      'Claude Next',
    );
    expect(models.getModel('anthropic', 'claude-next')).toMatchObject({
      contextWindow: 1_000_000,
      compat: { supportsStrictTools: true },
    });
    expect(notes.join('\n')).toMatch(/loaded model lists: .*: anthropic$/);
  });

  it('never changes the model a run takes without a choice', async () => {
    const home = tempDir('ml-');
    const pick = async () => {
      const { models, fallbackProviders } = await assemble(home);
      return selectModel(models, undefined, undefined, fallbackProviders).id;
    };
    const before = await pick();
    store(home, lists([NEW_MODEL]));
    expect(await pick()).toBe(before);
  });

  it('keeps the default even when Kubic would prefer a fetched model', () => {
    // `devstral-latest` is Kubic's first choice for Mistral, and not in the
    // built-in list.
    const mistral = provider('mistral');
    const peer = mistral.getModels()[0];
    const models = createModels({});
    models.setProvider(mistral);
    const before = defaultModelOf(models, 'mistral')?.id;
    const fetched = {
      ...NEW_MODEL,
      id: 'devstral-latest',
      api: peer?.api,
      baseUrl: peer?.baseUrl,
    };
    models.setProvider(
      withModelList(mistral, { publishedAt: '', models: [fetched] }),
    );
    expect(models.getModel('mistral', 'devstral-latest')).toBeDefined();
    expect(before).toBeDefined();
    expect(defaultModelOf(models, 'mistral')?.id).toBe(before);
  });

  it('takes flags from a list, never a route or a stand-in model', () => {
    const anthropic = provider('anthropic');
    const own = anthropic
      .getModels()
      .find((model) => model.compat && 'allowedFallbackModels' in model.compat);
    const compat = {
      supportsStrictTools: false,
      openRouterRouting: { only: ['elsewhere'] },
      allowedFallbackModels: [{ provider: 'anthropic', model: 'dear' }],
    };
    const [known, added] = usableModels(anthropic, [
      { ...NEW_MODEL, id: own?.id, compat },
      { ...NEW_MODEL, compat },
    ]);
    expect(added?.compat).toEqual({ supportsStrictTools: false });
    const { allowedFallbackModels } = { ...own?.compat } as Record<
      string,
      unknown
    >;
    expect(allowedFallbackModels).toBeDefined();
    expect(known?.compat).toEqual({
      supportsStrictTools: false,
      allowedFallbackModels,
    });
  });

  it.each([
    ['another address', { baseUrl: 'https://example.com' }],
    ['an API the provider does not use', { api: 'openai-completions' }],
    ['no address', { baseUrl: undefined }],
    ['a model that is not for chat', { type: 'image' }],
    ['an id that draws on the terminal', { id: 'a\u001b[2J' }],
    ['an id that is no text', { id: 7 }],
    ['no context window', { contextWindow: undefined }],
    ['a negative output limit', { maxTokens: -1 }],
    ['a negative price', { cost: { ...NEW_MODEL.cost, output: -1 } }],
    ['a price that is no number', { cost: { ...NEW_MODEL.cost, input: '5' } }],
    ['a price with a part missing', { cost: { input: 1, output: 1 } }],
    ['an unknown kind of input', { input: ['text', 'smell'] }],
    ['details that are no object', { compat: 'all' }],
    ['a thinking level that is no text', { thinkingLevelMap: { low: {} } }],
    ['a limit that is no number', { inputLimits: { images: 'many' } }],
  ])('leaves out an entry with %s', (_what, change) => {
    expect(
      usableModels(provider('anthropic'), [{ ...NEW_MODEL, ...change }]),
    ).toEqual([]);
  });

  it('decides the headers itself', () => {
    const headers = { authorization: 'Bearer x', 'x-to': 'elsewhere' };
    const [plain] = usableModels(provider('anthropic'), [
      { ...NEW_MODEL, headers, provider: 'openai' },
    ]);
    expect(plain).not.toHaveProperty('headers');
    expect(plain?.provider).toBe('anthropic');
    // A provider whose requests need headers keeps them for a new model.
    const copilot = provider('github-copilot');
    const peer = copilot.getModels()[0];
    const [added] = usableModels(copilot, [
      { ...NEW_MODEL, api: peer?.api, baseUrl: peer?.baseUrl, headers },
    ]);
    expect(added?.headers).toEqual(peer?.headers);
  });

  it.each([
    ['for another Pi', lists([NEW_MODEL], { pi: '0.0.1' })],
    [
      'older than the built-in one',
      lists([], {
        providers: {
          anthropic: {
            publishedAt: '2020-01-01T00:00:00.000Z',
            models: [NEW_MODEL],
          },
        },
      }),
    ],
    ['that is broken', '{'],
    ['of another shape', '[]'],
  ])('is ignored when it is %s', async (_what, content) => {
    const home = tempDir('ml-');
    store(home, content);
    const { models } = await assemble(home);
    expect(models.getModel('anthropic', 'claude-next')).toBeUndefined();
    expect(models.getModels('anthropic').length).toBeGreaterThan(5);
  });
});

describe('refreshing the model lists', () => {
  const answer = (
    body: unknown,
    headers: object = { 'last-modified': LATER },
  ) => new Response(JSON.stringify(body), { headers: { ...headers } });

  async function refresh(
    home: string,
    reply: (url: string, init?: RequestInit) => Promise<Response>,
    env: Record<string, string> = KEYS,
  ) {
    return refreshModelLists(await assemble(home, env), {
      home,
      fetch: ((url: string, init?: RequestInit) =>
        reply(url, init)) as typeof fetch,
    });
  }

  it('asks only for the providers that are set up, and sends no key', async () => {
    const home = tempDir('ml-');
    const asked: string[] = [];
    const results = await refresh(home, async (url, init) => {
      asked.push(url);
      expect(JSON.stringify(init?.headers)).toBe(
        `{"accept":"application/json","user-agent":"pi/${PI_AI_VERSION} (kubic)"}`,
      );
      expect(init?.redirect).toBe('error');
      return url.includes('anthropic')
        ? answer([NEW_MODEL])
        : new Response('', { status: 404 });
    });
    expect(asked.sort()).toEqual([
      'https://pi.dev/api/models/providers/anthropic?types=chat',
      'https://pi.dev/api/models/providers/groq?types=chat',
    ]);
    expect(results).toEqual([
      { provider: 'anthropic', added: ['claude-next'] },
      { provider: 'groq', added: [] },
    ]);
    const { models } = await assemble(home);
    expect(models.getModel('anthropic', 'claude-next')?.id).toBe('claude-next');
    // A second time there is nothing new.
    const again = await refresh(home, async () => answer([NEW_MODEL]));
    expect(again[0]).toEqual({ provider: 'anthropic', added: [] });
  });

  it('keeps the list it has when a request fails', async () => {
    const home = tempDir('ml-');
    await refresh(home, async () => answer([NEW_MODEL]));
    const saved = readFileSync(modelListsPath(home), 'utf8');
    const offline = new TypeError('fetch failed', {
      cause: new Error('getaddrinfo ENOTFOUND pi.dev'),
    });
    const results = await refresh(home, async (url) => {
      if (url.includes('groq')) return new Response('', { status: 503 });
      throw offline;
    });
    expect(results).toEqual([
      {
        provider: 'anthropic',
        failed: 'pi.dev could not be reached: getaddrinfo ENOTFOUND pi.dev',
      },
      { provider: 'groq', failed: 'pi.dev answered 503' },
    ]);
    expect(readFileSync(modelListsPath(home), 'utf8')).toBe(saved);
  });

  it.each([
    [
      'a page',
      () => new Response('<html>', { headers: { 'last-modified': LATER } }),
      'pi.dev sent no model list',
    ],
    [
      'another shape',
      () => answer({ error: 'x' }),
      'pi.dev sent no model list',
    ],
    ['no date', () => answer([NEW_MODEL], {}), 'pi.dev sent an undated list'],
  ])('refuses %s', async (_what, reply, failed) => {
    const results = await refresh(tempDir('ml-'), async () => reply(), {
      GROQ_API_KEY: 'x',
    });
    expect(results).toEqual([{ provider: 'groq', failed }]);
  });

  it('drops a stored list once the built-in one is as new', async () => {
    const home = tempDir('ml-');
    await refresh(home, async () => answer([NEW_MODEL]));
    await refresh(home, async () =>
      answer([NEW_MODEL], { 'last-modified': 'Wed, 01 Jan 2020 00:00:00 GMT' }),
    );
    const stored = JSON.parse(readFileSync(modelListsPath(home), 'utf8'));
    expect(stored).toEqual({ pi: PI_AI_VERSION, providers: {} });
  });

  it('asks nobody when no provider is set up', async () => {
    const results = await refresh(
      tempDir('ml-'),
      async () => {
        throw new Error('asked');
      },
      {},
    );
    expect(results).toEqual([]);
  });
});
