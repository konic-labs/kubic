// A model response that goes silent. A provider can keep the connection open
// and send nothing more: no error arrives, so nothing retries, and a run waits
// until its own time limit ends it. The guard gives such a response up as a
// timeout, which the harness retries like any other lost connection.
//
// Every event the provider sends counts as a sign of life, its pings included,
// so a model that thinks for minutes behind them is left alone. The first word
// may take long (a queue, a large prompt on a small machine); a pause in the
// middle of a response may not. A request's own `timeoutMs` replaces both
// limits.

import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';

interface StallLimits {
  /** How long the first content may take. */
  readonly firstMs: number;
  /** How long a response that has begun may pause. */
  readonly betweenMs: number;
}

const LIMITS: StallLimits = { firstMs: 600_000, betweenMs: 120_000 };

type StreamSimple = MutableModels['streamSimple'];
type Model = Parameters<StreamSimple>[0];

/** Every response of `models` ends as a timeout once it goes silent. */
export function guardStalls(
  models: MutableModels,
  limits: StallLimits = LIMITS,
): void {
  const open = models.streamSimple.bind(models) as StreamSimple;
  models.streamSimple = ((model, context, options) => {
    const giveUp = new AbortController();
    const out = createAssistantMessageEventStream();
    let last: AssistantMessage | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let begun = false;
    let over = false;
    const settle = (): void => {
      over = true;
      clearTimeout(timer);
    };
    const alive = (): void => {
      clearTimeout(timer);
      if (over) return;
      const ms =
        options?.timeoutMs ?? (begun ? limits.betweenMs : limits.firstMs);
      timer = setTimeout(() => {
        settle();
        out.push({
          type: 'error',
          reason: 'error',
          error: {
            ...(last ?? emptyMessage(model)),
            stopReason: 'error',
            errorMessage: `timeout: ${model.provider} ${
              begun
                ? 'stopped sending in the middle of a response'
                : 'did not start a response'
            } (${ms / 1000} s without data)`,
          },
        });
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
        alive();
        return options?.onProviderStreamEvent?.(data, from);
      },
    });
    alive();
    void (async () => {
      try {
        for await (const event of source) {
          if (over) return;
          if (event.type === 'done' || event.type === 'error') settle();
          else {
            last = event.partial;
            begun ||= event.partial.content.length > 0;
            alive();
          }
          out.push(event);
        }
        if (!over) out.end(await source.result());
      } catch (error) {
        if (over) return;
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        out.push({
          type: 'error',
          reason: 'error',
          error: {
            ...(last ?? emptyMessage(model)),
            stopReason: 'error',
            errorMessage,
          },
        });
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
