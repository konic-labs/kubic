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
//
// Before that, the guard asks a second time. Of the answers that stopped in
// the middle for more than a minute, 14 of 16 never went on (in about 3,000
// responses). So after a minute the same request goes out once more, beside
// the silent one, and the answer that ends first is taken: one that was only
// slow is not lost, and a dead one costs a minute. A response that has shown
// nothing but thoughts is left alone, since a model may think for minutes, and
// so is every response when retries are off (`maxRetries: 0`).

import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type MutableModels,
} from '../pi-boundary.js';

interface StallLimits {
  readonly silenceMs: number;
  readonly secondMs: number;
}

const LIMITS: StallLimits = { silenceMs: 300_000, secondMs: 60_000 };

type StreamSimple = MutableModels['streamSimple'];
type Request = Parameters<StreamSimple>;
type Out = ReturnType<typeof createAssistantMessageEventStream>;
type End = Extract<Parameters<Out['push']>[0], { type: 'done' | 'error' }>;

/** Every response of `models` ends, also one whose provider falls silent. */
export function guardStalls(models: MutableModels, limits = LIMITS): void {
  const open = models.streamSimple.bind(models) as StreamSimple;
  models.streamSimple = ((...request: Request) => {
    const response = new GuardedResponse(open, request, limits);
    void response.run();
    return response.out;
  }) as StreamSimple;
}

class GuardedResponse {
  readonly out = createAssistantMessageEventStream();
  private readonly open: StreamSimple;
  private readonly request: Request;
  private readonly silenceMs: number;
  private readonly secondMs: number;
  private readonly first = new AbortController();
  private readonly second = new AbortController();
  private secondAnswer: Promise<void> | undefined;
  private heardAt = performance.now();
  private last: AssistantMessage | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private over = false;

  constructor(open: StreamSimple, request: Request, limits: StallLimits) {
    this.open = open;
    this.request = request;
    this.silenceMs = request[2]?.timeoutMs ?? limits.silenceMs;
    this.secondMs =
      request[2]?.maxRetries === 0 ? Number.POSITIVE_INFINITY : limits.secondMs;
  }

  async run(): Promise<void> {
    this.watch();
    let end: End | undefined;
    try {
      const events = this.ask(this.first, (data, from) => {
        this.heardAt = performance.now();
        return this.request[2]?.onProviderStreamEvent?.(data, from);
      });
      for await (const event of events) {
        if (this.over) return;
        this.heardAt = performance.now();
        if (event.type === 'done' || event.type === 'error') {
          end = event;
          break;
        }
        this.last = event.partial;
        this.out.push(event);
      }
      end ??= this.failure('the response ended without an answer');
    } catch (error) {
      end = this.failure(error instanceof Error ? error.message : `${error}`);
    }
    // A break is the end only when no second answer is on its way.
    if (end.type === 'error') await this.secondAnswer;
    this.finish(end);
  }

  private ask(
    cancel: AbortController,
    onProviderStreamEvent?: NonNullable<Request[2]>['onProviderStreamEvent'],
  ): ReturnType<StreamSimple> {
    const [model, context, options] = this.request;
    const { onProviderStreamEvent: _own, ...rest } = options ?? {};
    return this.open(model, context, {
      ...rest,
      ...(onProviderStreamEvent === undefined ? {} : { onProviderStreamEvent }),
      signal:
        options?.signal === undefined
          ? cancel.signal
          : AbortSignal.any([options.signal, cancel.signal]),
    });
  }

  // One timer for the whole response: an event only notes the time, and the
  // timer, when it fires, waits on for what is left.
  private watch(): void {
    const silent = performance.now() - this.heardAt;
    if (silent >= this.silenceMs) {
      const where =
        this.last === undefined || this.last.content.length === 0
          ? 'did not start a response'
          : 'stopped sending in the middle of a response';
      this.finish(
        this.failure(
          `timeout: ${this.request[0].provider} ${where} (${this.silenceMs / 1000} s without data)`,
        ),
      );
      this.first.abort();
      return;
    }
    if (silent >= this.secondMs && this.mayAskAgain()) this.askAgain();
    const next = silent < this.secondMs ? this.secondMs : this.silenceMs;
    this.timer = setTimeout(
      () => this.watch(),
      Math.min(next, this.silenceMs) - silent,
    );
    this.timer.unref();
  }

  private mayAskAgain(): boolean {
    return (
      this.secondAnswer === undefined &&
      this.request[2]?.signal?.aborted !== true &&
      this.last?.content.some((part) => part.type !== 'thinking') === true
    );
  }

  private askAgain(): void {
    this.secondAnswer = this.ask(this.second)
      .result()
      .then(
        (message) => {
          const { stopReason } = message;
          if (
            stopReason !== 'stop' &&
            stopReason !== 'toolUse' &&
            stopReason !== 'length'
          ) {
            return;
          }
          this.finish({ type: 'done', reason: stopReason, message });
          this.first.abort();
        },
        // The first request still decides.
        () => undefined,
      );
  }

  private failure(errorMessage: string): End {
    return {
      type: 'error',
      reason: 'error',
      error: {
        ...(this.last ?? emptyMessage(this.request[0])),
        stopReason: 'error',
        errorMessage,
      },
    };
  }

  private finish(end: End): void {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.timer);
    this.out.push(end);
    this.second.abort();
  }
}

function emptyMessage(model: Request[0]): AssistantMessage {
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
