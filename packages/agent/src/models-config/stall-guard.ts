// A model response that goes silent for good. A provider can keep the
// connection open and send nothing more: no error arrives, so nothing
// retries, and the turn waits for ever. The guard gives such a response up as
// a timeout, which the harness retries like any other lost connection.
//
// The limit is long on purpose. Providers pause for minutes and then go on:
// while the model thinks, while they hold back the arguments of a tool call,
// and even after a complete one. The longest pause measured in an answer that
// then ended normally was 240 s; the requests that never came back stayed
// silent for 600 s, until the provider closed them. Cut short, a good answer
// is lost, and the retry often pauses again. Every event the provider sends
// counts as a sign of life, its pings included. A request's own `timeoutMs`
// replaces the limit.

import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';

const SILENCE_MS = 300_000;

type StreamSimple = MutableModels['streamSimple'];
type Model = Parameters<StreamSimple>[0];

/** Every response of `models` ends as a timeout once it goes silent. */
export function guardStalls(
  models: MutableModels,
  silenceMs = SILENCE_MS,
): void {
  const open = models.streamSimple.bind(models) as StreamSimple;
  models.streamSimple = ((model, context, options) => {
    const giveUp = new AbortController();
    const out = createAssistantMessageEventStream();
    const allowed = options?.timeoutMs ?? silenceMs;
    let heardAt = performance.now();
    let last: AssistantMessage | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const settle = (): void => {
      over = true;
      clearTimeout(timer);
    };
    const fail = (errorMessage: string): void => {
      settle();
      out.push({
        type: 'error',
        reason: 'error',
        error: {
          ...(last ?? emptyMessage(model)),
          stopReason: 'error',
          errorMessage,
        },
      });
    };
    // One timer for the whole response: an event only notes the time, and the
    // timer, when it fires, waits on for what is left.
    const watch = (ms: number): void => {
      timer = setTimeout(() => {
        const left = heardAt + allowed - performance.now();
        if (left > 0) {
          watch(left);
          return;
        }
        fail(
          `timeout: ${model.provider} ${
            last === undefined || last.content.length === 0
              ? 'did not start a response'
              : 'stopped sending in the middle of a response'
          } (${allowed / 1000} s without data)`,
        );
        giveUp.abort();
      }, ms);
      timer.unref();
    };
    const signal = options?.signal;
    const source = open(model, context, {
      ...options,
      signal:
        signal === undefined
          ? giveUp.signal
          : AbortSignal.any([signal, giveUp.signal]),
      onProviderStreamEvent: (data, from) => {
        heardAt = performance.now();
        return options?.onProviderStreamEvent?.(data, from);
      },
    });
    watch(allowed);
    void (async () => {
      try {
        for await (const event of source) {
          if (over) return;
          if (event.type === 'done' || event.type === 'error') settle();
          else {
            last = event.partial;
            heardAt = performance.now();
          }
          out.push(event);
        }
        if (!over) out.end(await source.result());
      } catch (error) {
        if (!over) fail(error instanceof Error ? error.message : String(error));
      } finally {
        settle();
      }
    })();
    return out;
  }) as StreamSimple;
}

function emptyMessage(model: Model): AssistantMessage {
  const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...none, totalTokens: 0, cost: { ...none, total: 0 } },
    stopReason: 'error',
    timestamp: Date.now(),
  };
}
