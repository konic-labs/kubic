// A response that goes silent is given up as a timeout, which the harness
// retries; one that keeps talking, however slowly, is left alone.
import { describe, expect, it, vi } from 'vitest';
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';
import { guardStalls, responseState } from './stall-guard.js';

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
  guardStalls(models, { silenceMs: 120, secondMs: 1_000 });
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

  it('waits as long after a complete tool call as anywhere else', async () => {
    const { models } = guarded(async (out) => {
      const partial = message('');
      out.push({ type: 'toolcall_start', contentIndex: 0, partial });
      for (const piece of ['{"pa', 'th":', '"a.', 'txt', '"}']) {
        out.push({
          type: 'toolcall_delta',
          contentIndex: 0,
          delta: piece,
          partial,
        });
      }
      await sleep(80);
      out.push(delta('ok'));
      out.push({ type: 'done', reason: 'stop', message: message('ok') });
    });
    const result = await models.streamSimple(MODEL, { messages: [] }).result();
    expect(result.stopReason).toBe('stop');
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

  it('takes the limit from the request’s own timeout', async () => {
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

// A models object that answers the first request with `scripts[0]`, the second
// with `scripts[1]`, and so on.
function answers(
  ...scripts: ((out: Events, signal: AbortSignal) => unknown)[]
) {
  const signals: AbortSignal[] = [];
  const models = {
    streamSimple: (
      _model: unknown,
      _context: unknown,
      options: { signal: AbortSignal },
    ) => {
      const out = createAssistantMessageEventStream();
      const script = scripts[signals.length];
      signals.push(options.signal);
      void script?.(out, options.signal);
      return out;
    },
  } as unknown as MutableModels;
  guardStalls(models, { silenceMs: 400, secondMs: 60 });
  const ask = (options = {}) =>
    models.streamSimple(MODEL, { messages: [] } as never, options as never);
  return { ask, signals, state: () => responseState(models) };
}

const done = (text: string) =>
  ({ type: 'done', reason: 'stop', message: message(text) }) as const;
const broken = (why: string) =>
  ({
    type: 'error',
    reason: 'error',
    error: { ...message(''), stopReason: 'error', errorMessage: why },
  }) as const;

describe('a response that goes silent in the middle', () => {
  it('is asked for again beside it, and the answer that comes is taken', async () => {
    const { ask, signals } = answers(
      (out) => out.push(delta('a')),
      async (out) => {
        await sleep(20);
        out.push(delta('whole'));
        out.push(done('whole answer'));
      },
    );
    const started = performance.now();
    const answer = await ask().result();
    expect(answer.content).toEqual([{ type: 'text', text: 'whole answer' }]);
    expect(performance.now() - started).toBeLessThan(300);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('is still taken when it goes on and ends first', async () => {
    const { ask, signals } = answers(
      async (out) => {
        out.push(delta('a'));
        await sleep(100);
        out.push(delta('ab'));
        out.push(done('abc'));
      },
      (out) => out.push(delta('x')),
    );
    const events: string[] = [];
    const stream = ask();
    for await (const event of stream) events.push(event.type);
    expect((await stream.result()).content).toEqual([
      { type: 'text', text: 'abc' },
    ]);
    // Nothing of the second request was shown.
    expect(events).toEqual(['text_delta', 'text_delta', 'done']);
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(true);
  });

  it('waits for the second answer when it breaks meanwhile', async () => {
    const { ask } = answers(
      async (out) => {
        out.push(delta('a'));
        await sleep(100);
        out.push(broken('connection closed'));
      },
      async (out) => {
        await sleep(100);
        out.push(done('second'));
      },
    );
    expect((await ask().result()).content).toEqual([
      { type: 'text', text: 'second' },
    ]);
  });

  it('ends with its own error when both break', async () => {
    const { ask } = answers(
      async (out) => {
        out.push(delta('a'));
        await sleep(100);
        out.push(broken('first broke'));
      },
      (out) => out.push(broken('second broke')),
    );
    expect(await ask().result()).toMatchObject({
      stopReason: 'error',
      errorMessage: 'first broke',
    });
  });

  it('is asked for once more when the second answer stops as well', async () => {
    const { ask, signals } = answers(
      (out) => out.push(delta('a')),
      (out) => out.push(delta('b')),
      (out) => out.push(done('third')),
    );
    const started = performance.now();
    expect((await ask().result()).content).toEqual([
      { type: 'text', text: 'third' },
    ]);
    expect(performance.now() - started).toBeLessThan(300);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
  });

  it('is given up as a timeout after four more that stay silent', async () => {
    const { ask, signals } = answers(
      (out) => out.push(delta('a')),
      ...Array.from({ length: 9 }, () => () => undefined),
    );
    expect(await ask().result()).toMatchObject({
      stopReason: 'error',
      errorMessage: expect.stringMatching(/^timeout: p stopped sending/),
    });
    expect(signals.map((signal) => signal.aborted)).toEqual(
      Array(5).fill(true),
    );
  });

  it('is not given up while a later answer is arriving', async () => {
    const { ask, signals } = answers(
      (out) => out.push(delta('a')),
      async (out) => {
        // Longer than the limit in all, never silent for long.
        for (let part = 0; part < 14; part += 1) {
          await sleep(40);
          out.push(delta('b'.repeat(part + 1)));
        }
        out.push(done('long answer'));
      },
    );
    expect((await ask().result()).content).toEqual([
      { type: 'text', text: 'long answer' },
    ]);
    expect(signals).toHaveLength(2);
  });

  it('is asked for again soon after a long pause for thought', async () => {
    const { ask } = answers(
      async (out) => {
        await sleep(90);
        out.push(delta('a'));
      },
      (out) => out.push(done('second')),
    );
    const started = performance.now();
    expect((await ask().result()).content).toEqual([
      { type: 'text', text: 'second' },
    ]);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it.each([
    ['nothing was shown yet: it may be thinking', undefined, {}],
    ['only its thoughts were shown', 'thinking', {}],
    ['retries are off', 'text', { maxRetries: 0 }],
  ])('is not asked for again when %s', async (_why, shown, options) => {
    const { ask, signals } = answers(async (out) => {
      if (shown === 'text') out.push(delta('a'));
      if (shown === 'thinking') {
        out.push({
          type: 'thinking_delta',
          contentIndex: 0,
          delta: 'hm',
          partial: {
            ...message(''),
            content: [{ type: 'thinking', thinking: 'hm' }],
          },
        });
      }
      await sleep(200);
      out.push(done('late'));
    });
    expect((await ask(options).result()).content).toEqual([
      { type: 'text', text: 'late' },
    ]);
    expect(signals).toHaveLength(1);
  });

  it('is not asked for again after the caller gave up', async () => {
    const cancel = new AbortController();
    const { ask, signals } = answers((out, signal) => {
      out.push(delta('a'));
      signal.addEventListener('abort', () => out.push(broken('aborted')));
    });
    const answer = ask({ signal: cancel.signal }).result();
    cancel.abort();
    expect((await answer).errorMessage).toBe('aborted');
    await sleep(120);
    expect(signals).toHaveLength(1);
  });
});

describe('what a silent response leads to', () => {
  it('says how long it is silent, and when it is asked for again', async () => {
    const { ask, state } = answers(
      (out) => out.push(delta('a')),
      async (out) => {
        await sleep(60);
        out.push(done('second'));
      },
    );
    expect(state()).toEqual({ repeatAnswered: false });
    const answer = ask().result();
    await sleep(30);
    expect(state().open).toMatchObject({
      provider: 'p',
      repeats: 0,
      endsAtMs: 400,
    });
    expect(state().open?.silentMs).toBeGreaterThan(20);
    expect(state().open?.repeatsAtMs).toBeCloseTo(60, -1);
    await sleep(60);
    expect(state().open?.repeats).toBe(1);
    await answer;
    expect(state()).toEqual({ repeatAnswered: true });
  });

  it('names no repeat for one that has shown nothing but thoughts', async () => {
    const { ask, state } = answers((out) =>
      out.push({ type: 'start', partial: message('') }),
    );
    const answer = ask().result();
    await sleep(10);
    expect(state().open).toMatchObject({ repeats: 0, endsAtMs: 400 });
    expect(state().open).not.toHaveProperty('repeatsAtMs');
    await answer;
    expect(state()).toEqual({ repeatAnswered: false });
  });

  it('forgets the repeat once the next response opens', async () => {
    const { ask, state } = answers(
      (out) => out.push(delta('a')),
      (out) => out.push(done('second')),
      (out) => out.push(done('next')),
    );
    await ask().result();
    expect(state().repeatAnswered).toBe(true);
    await ask().result();
    expect(state()).toEqual({ repeatAnswered: false });
  });

  it('knows nothing of models without a guard', () => {
    expect(responseState({} as MutableModels)).toEqual({
      repeatAnswered: false,
    });
  });
});
