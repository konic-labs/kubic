// The events of a `kubic run --stream`: one JSON object a line, as they
// happen. The last line is the `--json` envelope with `"type":"result"`.

export type RunStreamEvent =
  // The lane booted.
  | {
      readonly type: 'start';
      readonly sessionId: string;
      readonly model?: string;
      readonly role?: string;
    }
  // The text of one committed model response.
  | { readonly type: 'message'; readonly text: string }
  | {
      readonly type: 'tool_start';
      readonly id: string;
      readonly name: string;
      readonly args: unknown;
    }
  // `ok` is whether the call did its work: a command that ran and exited
  // non-zero is ok. `output` is what the model read.
  | {
      readonly type: 'tool_end';
      readonly id: string;
      readonly name: string;
      readonly ok: boolean;
      readonly durationMs: number;
      readonly output: string;
    }
  // What one model response cost.
  | {
      readonly type: 'usage';
      readonly model: string;
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
      readonly costUsd: number;
    }
  // The harness waits to try a failed model request again.
  | {
      readonly type: 'retry';
      readonly attempt: number;
      readonly error: string;
    }
  | {
      readonly type: 'compaction';
      readonly phase: 'start' | 'end';
      readonly reason?: string;
    };
