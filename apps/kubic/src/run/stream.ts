// The lane's events as the lines of a `kubic run --stream`.
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import { entriesToTranscript } from '@kubic/agent/lane/transcript';
import type { RunStreamEvent } from '@kubic/host/run';
import { redactSecretValues } from '@kubic/host/secret-refs';

export interface RunStream {
  begin(info: {
    readonly sessionId: string;
    readonly model?: string;
    readonly role?: string;
  }): void;
  lane(event: KubicLaneEvent): void;
}

export function createRunStream(
  emit: (event: RunStreamEvent) => void,
  liveSecrets: () => string[],
  now: () => number = Date.now,
): RunStream {
  const started = new Map<string, number>();
  // A provider key the run resolved never reaches the stream, whatever
  // printed it.
  const send = (event: RunStreamEvent): void =>
    emit(redactSecretValues(event, liveSecrets()) as RunStreamEvent);
  return {
    begin: (info) => send({ type: 'start', ...info }),
    lane(event) {
      switch (event.type) {
        case 'tool-start':
          started.set(event.toolCallId, now());
          send({
            type: 'tool_start',
            id: event.toolCallId,
            name: event.toolName,
            args: event.args,
          });
          return;
        case 'tool-end': {
          const at = now();
          const begun = started.get(event.toolCallId) ?? at;
          started.delete(event.toolCallId);
          const [result] =
            event.entry === undefined ? [] : entriesToTranscript([event.entry]);
          send({
            type: 'tool_end',
            id: event.toolCallId,
            name: event.toolName,
            ok: !event.isError,
            durationMs: at - begun,
            output: result?.text ?? '',
          });
          return;
        }
        case 'usage': {
          const [answer] = entriesToTranscript([event.entry]);
          const text = answer?.text?.trim() ?? '';
          if (text !== '') send({ type: 'message', text });
          const { usage, provider, model } = event.row;
          send({
            type: 'usage',
            model: `${provider}/${model}`,
            input: usage.input,
            output: usage.output,
            cacheRead: usage.cacheRead,
            cacheWrite: usage.cacheWrite,
            costUsd: usage.cost?.total ?? 0,
          });
          return;
        }
        case 'retry':
          if (event.phase === 'start') {
            send({
              type: 'retry',
              attempt: event.attempt ?? 1,
              error: event.error ?? 'unknown',
            });
          }
          return;
        case 'compaction':
          send({
            type: 'compaction',
            phase: event.phase,
            ...(event.reason === undefined ? {} : { reason: event.reason }),
          });
          return;
        default:
      }
    },
  };
}
