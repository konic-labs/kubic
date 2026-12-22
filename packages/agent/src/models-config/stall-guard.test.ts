// A response that goes silent is given up as a timeout, which the harness
// retries; one that keeps talking, however slowly, is left alone.
import { describe, expect, it, vi } from 'vitest';
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';
import { guardStalls } from './stall-guard.js';

const MODEL = { id: 'm', provider: 'p', api: 'openai-completions' } as never;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: text === '' ? [] : [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'p',
    model: 'm',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: 1,
  };
}

type Events = ReturnType<typeof createAssistantMessageEventStream>;

// A models object whose responses `script` writes.
function guarded(
  script: (
    out: Events,
    options: Parameters<MutableModels['streamSimple']>[2],
  ) => unknown,
) {
  const seen: { signal?: AbortSignal } = {};
  const models = {
    streamSimple: (_model: unknown, _context: unknown, options: never) => {
      const out = createAssistantMessageEventStream();
      Object.assign(seen, options);
      void script(out, options);
      return out;
    },
  } as unknown as MutableModels;
  guardStalls(models, { quietMs: 240, pauseMs: 120, endMs: 40 });
  return { models, seen };
}

const delta = (text: string) =>
  ({
    type: 'text_delta',
    contentIndex: 0,
    delta: text,
    partial: message(text),
  }) as const;

describe('a response that goes silent', () => {
  it('ends as a timeout that names the provider, and cancels the request', async () => {
    const { models, seen } = guarded((out) => {
      out.push({ type: 'start', partial: message('') });
      out.push(delta('Let me'));
    });
    const events = models.streamSimple(MODEL, { messages: [] });
    const types: string[] = [];
    for await (const event of events) types.push(event.type);
    expect(types).toEqual(['start', 'text_delta', 'error']);
    const result = await events.result();
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toBe(
      'timeout: p stopped sending in the middle of a response (0.12 s without data)',
    );
    // What had arrived is kept, for the record of the attempt.
    expect(result.content).toEqual([{ type: 'text', text: 'Let me' }]);
    expect(seen.signal?.aborted).toBe(true);
  });

  it('waits longer for the first word than between words', async () => {
    const slow = guarded(async (out) => {
      out.push({ type: 'start', partial: message('') });
      await sleep(180);
      out.push(delta('ok'));
      out.push({ type: 'done', reason: 'stop', message: message('ok') });
    });
    const fine = await slow.models
      .streamSimple(MODEL, { messages: [] })
      .result();
    expect(fine.stopReason).toBe('stop');
    const never = guarded(() => undefined);
    const lost = await never.models
      .streamSimple(MODEL, { messages: [] })
      .result();
    expect(lost.errorMessage).toBe(
      'timeout: p did not start a response (0.24 s without data)',
    );
    expect(lost.content).toEqual([]);
  });

  // The pieces of one call to `write`, the last ones left out.
  const call = (pieces: number, sent = pieces) => {
    const text = '{"path":"a.txt","content":"abcdefghijklmnopqrstuvwxyz"}';
    const size = Math.ceil(text.length / pieces);
    const partial = message('');
    return [
      { type: 'toolcall_start', contentIndex: 0, partial } as const,
      ...Array.from(
        { length: sent },
        (_, i) =>
          ({
            type: 'toolcall_delta',
            contentIndex: 0,
            delta: text.slice(i * size, (i + 1) * size),
            partial,
          }) as const,
      ),
    ];
  };
  const thinking = {
    type: 'thinking_delta',
    contentIndex: 0,
    delta: 'Let me',
    partial: message(''),
  } as const;

  it.each([
    ['a complete call that came in pieces', call(8), 0.04],
    ['a complete call that came at once', call(1), 0.12],
    ['a call that is not complete', call(8, 7), 0.24],
    ['thinking', [thinking], 0.24],
    ['a call, then thinking', [...call(8), thinking], 0.24],
    ['a call, then text', [...call(8), delta('so')], 0.12],
  ])('gives %s its own limit', async (_what, events, seconds) => {
    const { models } = guarded((out) => {
      for (const event of events) out.push(event);
    });
    const result = await models.streamSimple(MODEL, { messages: [] }).result();
    expect(result.errorMessage).toContain(`(${seconds} s without data)`);
  });

  it('counts anything the provider sends as a sign of life', async () => {
    const { models } = guarded(async (out, options) => {
      out.push(delta('a'));
      for (let i = 0; i < 6; i += 1) {
        await sleep(50);
        await options?.onProviderStreamEvent?.({ type: 'ping' }, MODEL);
      }
      out.push({ type: 'done', reason: 'stop', message: message('a') });
    });
    const own = vi.fn();
    const result = await models
      .streamSimple(MODEL, { messages: [] }, { onProviderStreamEvent: own })
      .result();
    expect(result.stopReason).toBe('stop');
    expect(own).toHaveBeenCalledTimes(6);
  });

  it('takes every limit from the request’s own timeout', async () => {
    const { models } = guarded(async (out) => {
      out.push(delta('a'));
      await sleep(180);
      out.push({ type: 'done', reason: 'stop', message: message('a') });
    });
    const ask = (timeoutMs: number) =>
      models.streamSimple(MODEL, { messages: [] }, { timeoutMs }).result();
    expect((await ask(400)).stopReason).toBe('stop');
    expect((await ask(20)).errorMessage).toBe(
      'timeout: p stopped sending in the middle of a response (0.02 s without data)',
    );
  });

  it('ends a response whose stream breaks with the error it broke with', async () => {
    const broken = {
      streamSimple: () => ({
        // biome-ignore lint/correctness/useYield: it breaks before its first event
        async *[Symbol.asyncIterator]() {
          throw new Error('socket hang up');
        },
      }),
    } as unknown as MutableModels;
    guardStalls(broken);
    const result = await broken.streamSimple(MODEL, { messages: [] }).result();
    expect(result.errorMessage).toBe('socket hang up');
  });

  it('passes the end of a response and the caller’s abort through', async () => {
    const { models, seen } = guarded((out, options) => {
      out.push(delta('a'));
      options?.signal?.addEventListener('abort', () =>
        out.push({
          type: 'error',
          reason: 'aborted',
          error: { ...message('a'), stopReason: 'aborted' },
        }),
      );
    });
    const stop = new AbortController();
    const events = models.streamSimple(
      MODEL,
      { messages: [] },
      { signal: stop.signal },
    );
    stop.abort();
    expect((await events.result()).stopReason).toBe('aborted');
    expect(seen.signal?.aborted).toBe(true);
  });
});
