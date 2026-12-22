// A model response that goes silent. A provider can keep the connection open
// and send nothing more: no error arrives, so nothing retries, and a run waits
// until its own time limit ends it. The guard gives such a response up as a
// timeout, which the harness retries like any other lost connection.
//
// How long a silence may last depends on what came before it. Some providers
// send nothing while the model thinks, or while it writes the arguments of a
// tool call, for minutes: such a silence says little. After text it says more.
// After a tool call that arrived piece by piece and is complete, only the end
// of the response or the next part can follow, and a provider that streams
// that finely sends either within seconds. Every event the provider sends
// counts as a sign of life, its pings included. A request's own `timeoutMs`
// replaces all three limits.

import {
  type AssistantMessage,
  type AssistantMessageEvent,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';

interface StallLimits {
  /** Before the first word, while thinking, and inside a tool call. */
  readonly quietMs: number;
  /** After text, and after a tool call that arrived in one piece. */
  readonly pauseMs: number;
  /** After a complete tool call that arrived in many pieces. */
  readonly endMs: number;
}

const LIMITS: StallLimits = {
  quietMs: 600_000,
  pauseMs: 120_000,
  endMs: 30_000,
};
// Fewer pieces do not show that the provider streams arguments as they come.
const PIECES = 5;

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
    const heard = new Heard(limits);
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
        const allowed = options?.timeoutMs ?? heard.allowedMs();
        const left = allowed - heard.silentMs();
        if (left > 0) {
          watch(Math.min(left, limits.endMs));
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
        heard.something();
        return options?.onProviderStreamEvent?.(data, from);
      },
    });
    watch(Math.min(options?.timeoutMs ?? limits.endMs, limits.endMs));
    void (async () => {
      try {
        for await (const event of source) {
          if (over) return;
          if (event.type === 'done' || event.type === 'error') settle();
          else {
            last = event.partial;
            heard.event(event);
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

// What a response sent last, and when.
class Heard {
  private readonly limits: StallLimits;
  private at = performance.now();
  private part: 'none' | 'text' | 'thinking' | 'call' = 'none';
  private call = '';
  private pieces = 0;

  constructor(limits: StallLimits) {
    this.limits = limits;
  }

  something(): void {
    this.at = performance.now();
  }

  event(event: AssistantMessageEvent): void {
    this.something();
    if (event.type === 'text_delta') this.part = 'text';
    else if (event.type.startsWith('thinking_')) this.part = 'thinking';
    else if (event.type === 'toolcall_start') {
      this.part = 'call';
      this.call = '';
      this.pieces = 0;
    } else if (event.type === 'toolcall_delta') {
      this.part = 'call';
      this.call += event.delta;
      this.pieces += 1;
    }
  }

  silentMs(): number {
    return performance.now() - this.at;
  }

  allowedMs(): number {
    if (this.part === 'text') return this.limits.pauseMs;
    if (this.part !== 'call' || !isJson(this.call)) return this.limits.quietMs;
    return this.pieces < PIECES ? this.limits.pauseMs : this.limits.endMs;
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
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
