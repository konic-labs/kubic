// One open session of an editor: its prompts, its approval questions and its
// end. The session itself is the shared live session; this class decides what
// the editor is told, and answers every prompt exactly once.
import type {
  ContentBlock,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
  StopReason,
} from '@agentclientprotocol/sdk';
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import { entriesToTranscript } from '@kubic/agent/lane/transcript';
import type { ApprovalRequest, ApprovalVerdict } from '@kubic/host/approvals';
import type { SpendWatch } from '@kubic/host/cost';
import { redactSecretValues } from '@kubic/host/secret-refs';
import { sessionTitle } from '@kubic/host/sessions';
import type {
  LiveLane,
  LiveSession,
  SettledTurn,
} from '../session/live-types.js';
import { TurnJournal } from '../session/turn-journal.js';
import { SessionTurns } from '../session/turns.js';
import { permissionOptions, verdictOf } from './permission.js';
import { promptText } from './prompt.js';
import { failure } from './refusal.js';
import {
  type CallArgs,
  callFace,
  fenced,
  plannedChange,
  type ReadFile,
  textContent,
} from './tool-call.js';
import { UpdateFeed } from './updates.js';
import { within } from './within.js';

/** The editor at the other end of the connection. */
export interface AcpClient {
  /** Whether it shows notices apart from the answer. */
  readonly notices: boolean;
  update(sessionId: string, update: SessionUpdate): void;
  /** Rejects when `signal` aborts or the editor goes away. */
  ask(
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse>;
}

export interface AcpSessionOptions {
  readonly live: LiveSession;
  readonly client: AcpClient;
  readonly cwd: string;
  readonly spend?: SpendWatch | undefined;
  /** What the opening left to say; it goes out with the first prompt. */
  readonly lines: readonly string[];
  readonly readFile: ReadFile;
  /** Kubic's own log: the editor keeps it, the chat does not show it. */
  readonly log: (line: string) => void;
}

// One prompt the editor waits on.
interface Prompt {
  cancelled: boolean;
}

// How long a settled turn waits for the last of its own events. They follow
// the commit the turn settled on, so this is a backstop, not a delay.
const EVENTS_BOUND_MS = 1_000;

export class AcpSession {
  readonly id: string;
  /** Its first prompt, on one line; undefined until there is one. */
  title: string | undefined;
  private readonly options: AcpSessionOptions;
  private readonly lane: LiveLane;
  private readonly turns: SessionTurns;
  private readonly journal: TurnJournal;
  private readonly feed: UpdateFeed;
  private readonly lines: string[];
  private readonly prompts = new Set<Prompt>();
  // The placed runs that have not ended, by submission id, and who waits.
  private readonly runs = new Map<string, () => void>();
  private asks = new AbortController();
  // The spend cap that ended this session's work.
  private capped: string | undefined;
  private closing: Promise<void> | undefined;

  constructor(options: AcpSessionOptions) {
    const { live, client, cwd } = options;
    if (live.loop === undefined) throw new Error('the session has no lane');
    this.options = options;
    this.id = live.sessionId;
    this.lane = live.loop;
    this.lines = [...options.lines];
    this.journal = new TurnJournal(live);
    this.feed = new UpdateFeed({
      cwd,
      notices: client.notices,
      journal: live.journal,
      readFile: options.readFile,
      send: (update) => this.send(update),
    });
    this.turns = new SessionTurns(
      this.lane,
      {
        event: (event) => this.event(event),
        settled: (submissionId) => this.settled(submissionId),
        notice: (line) => this.feed.notice(line),
      },
      live.turnSpans,
    );
  }

  get cwd(): string {
    return this.options.cwd;
  }

  /** Whether a prompt waits for its answer. */
  get working(): boolean {
    return this.prompts.size > 0;
  }

  /**
   * Takes up the stored conversation before the first prompt: sent to the
   * editor whole, or only known, so that no turn sends it as its own.
   */
  async takeUp(replay: boolean): Promise<void> {
    const entries = (await this.options.live.history?.()) ?? [];
    if (replay) this.feed.replay(entries);
    else this.feed.seen(entries);
    const first = entriesToTranscript(entries).find(
      (item) => item.kind === 'user',
    );
    this.title = sessionTitle(first?.text ?? '');
  }

  /** Runs one prompt to its end. A second one waits for the first. */
  async prompt(
    blocks: readonly ContentBlock[],
    signal: AbortSignal,
  ): Promise<StopReason> {
    if (this.closing !== undefined) throw failure('the session is closing');
    const text = promptText(blocks, this.options.cwd);
    const capped = this.capped ?? this.options.spend?.blocked();
    if (capped !== undefined) throw failure(capped);
    const prompt: Prompt = { cancelled: false };
    this.prompts.add(prompt);
    const withdraw = (): void => void this.cancel();
    signal.addEventListener('abort', withdraw);
    if (this.title === undefined) {
      this.title = this.redacted(sessionTitle(text));
      this.send({
        sessionUpdate: 'session_info_update',
        title: this.title ?? null,
        updatedAt: new Date().toISOString(),
      });
    }
    for (const line of this.lines.splice(0)) this.feed.notice(line);
    try {
      const turn = await this.turns.run(text, { whenBusy: 'followUp' });
      return this.stopReason(prompt, turn);
    } catch (error) {
      // An aborted operation may throw on its way out. The editor asked for
      // the stop, so it reads a stop.
      if (prompt.cancelled) return 'cancelled';
      throw error;
    } finally {
      signal.removeEventListener('abort', withdraw);
      this.prompts.delete(prompt);
      this.journal.settled(this.turns.isRunning());
      if (this.prompts.size === 0) {
        this.options.live.endApprovalTurn?.();
        this.feed.closeCalls();
      }
    }
  }

  /** Stops everything that runs or waits here. Idle: nothing to stop. */
  async cancel(): Promise<void> {
    if (this.prompts.size === 0) return;
    for (const prompt of this.prompts) prompt.cancelled = true;
    this.withdrawAsks();
    await this.stopTurns();
  }

  /** The approval seat the session's policy asks. */
  async ask(
    request: ApprovalRequest,
    signal?: AbortSignal,
  ): Promise<ApprovalVerdict | undefined> {
    const toolCallId = request.toolCallId ?? `approval-${request.key}`;
    const args = await this.argsOf(toolCallId);
    // Nobody waits for the answer any more.
    if (![...this.prompts].some((prompt) => !prompt.cancelled)) {
      return undefined;
    }
    this.feed.announce(toolCallId, request.toolName, args, 'pending');
    const withdrawn = AbortSignal.any([
      this.asks.signal,
      ...(signal === undefined ? [] : [signal]),
    ]);
    const options = permissionOptions(request);
    try {
      const answer = await this.options.client.ask(
        this.redacted({
          sessionId: this.id,
          toolCall: this.questionCall(toolCallId, request, args),
          options,
        }),
        withdrawn,
      );
      return withdrawn.aborted ? undefined : verdictOf(answer, options);
    } catch (error) {
      // Withdrawn, or the editor could not ask: the call is denied, and
      // nothing is remembered.
      if (!withdrawn.aborted) {
        this.options.log(`warning: the approval question failed: ${error}`);
      }
      return undefined;
    }
  }

  /** Stops the work and releases the session, each step at most `boundMs`. */
  close(boundMs: number): Promise<void> {
    this.closing ??= this.end(boundMs);
    return this.closing;
  }

  private async end(boundMs: number): Promise<void> {
    for (const prompt of this.prompts) prompt.cancelled = true;
    this.withdrawAsks();
    let release = (): void => {};
    const bound = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, boundMs);
      release = () => clearTimeout(timer);
    });
    try {
      await this.turns.drainForQuit(bound);
    } catch (error) {
      this.options.log(`warning: session ${this.id}: ${error}`);
    }
    release();
    this.journal.closing();
    try {
      await within(Promise.resolve(this.options.live.close?.()), boundMs);
    } catch (error) {
      this.options.log(`warning: session ${this.id} close: ${error}`);
    }
  }

  private event(event: KubicLaneEvent): void {
    if (event.type === 'tool-end') this.journal.toolEnded(event.toolName);
    if (event.type === 'usage') this.spendOn(event.row.usage.cost?.total);
    if (event.type === 'fault') {
      // A turn it ends answers with it; one it does not end goes on.
      this.options.log(
        `warning: session ${this.id}: ${event.code}: ${event.message}`,
      );
    }
    if (event.type === 'run-start') {
      this.journal.started();
      for (const input of event.inputs) this.runs.set(String(input), () => {});
    }
    this.feed.apply(event);
    if (event.type === 'run-end') {
      for (const input of event.inputs) {
        const id = String(input);
        const ended = this.runs.get(id);
        this.runs.delete(id);
        ended?.();
      }
    }
  }

  // The last events of a turn before its answer: the protocol wants every
  // update of a turn to go out first.
  private async settled(submissionId: string | undefined): Promise<void> {
    if (submissionId !== undefined && this.runs.has(submissionId)) {
      await within(
        new Promise<void>((resolve) => this.runs.set(submissionId, resolve)),
        EVENTS_BOUND_MS,
      );
      this.runs.delete(submissionId);
    }
    // The next prompt is already running: its own end reads the rest.
    if (this.runs.size > 0) return;
    this.feed.catchUp(await this.lane.entries(this.lane.context));
  }

  private stopReason(prompt: Prompt, turn: SettledTurn): StopReason {
    // A cancel that lost the race against the last commit is still the
    // editor's cancel; the session holds what really happened.
    if (prompt.cancelled) return 'cancelled';
    if (this.capped !== undefined) throw failure(this.capped);
    if (turn.status === 'failed') {
      throw failure(turn.detail ?? 'the turn failed');
    }
    if (turn.status === 'cancelled') return 'cancelled';
    return this.feed.lastStop === 'length' ? 'max_tokens' : 'end_turn';
  }

  // The first `[policy]` cap this session reaches stops its work for good.
  private spendOn(costUsd: number | undefined): void {
    const stop = this.options.spend?.add(costUsd ?? 0);
    if (stop === undefined || this.capped !== undefined) return;
    this.capped = stop;
    this.withdrawAsks();
    void this.stopTurns();
  }

  private async stopTurns(): Promise<void> {
    try {
      await this.turns.cancel();
    } catch (error) {
      this.options.log(`warning: session ${this.id}: cancel: ${error}`);
    }
  }

  private withdrawAsks(): void {
    this.asks.abort();
    this.asks = new AbortController();
  }

  // The question names what is asked and why, so it can be answered on its own.
  private questionCall(
    toolCallId: string,
    request: ApprovalRequest,
    args: CallArgs,
  ): RequestPermissionRequest['toolCall'] {
    const { cwd, readFile } = this.options;
    const { toolName, command } = request;
    const face = callFace(toolName, args, cwd);
    return {
      toolCallId,
      ...face,
      // The command as the policy shows it: hidden characters made visible.
      ...(command === undefined ? {} : { title: command }),
      status: 'pending',
      content: [
        textContent(`Kubic asks first: ${request.capability}`),
        ...(command === undefined ? [] : [textContent(fenced(command, 'sh'))]),
        ...plannedChange(toolName, args, cwd, readFile),
      ],
    };
  }

  // The arguments of a call, from the answer that made it.
  private async argsOf(toolCallId: string): Promise<CallArgs> {
    const entries = await this.lane.entries(this.lane.context).catch(() => []);
    for (const entry of [...entries].reverse()) {
      const content = (entry.model?.[0] as { content?: unknown } | undefined)
        ?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type === 'toolCall' && block.id === toolCallId) {
          return (block.arguments ?? {}) as CallArgs;
        }
      }
    }
    return {};
  }

  private send(update: SessionUpdate): void {
    this.options.client.update(this.id, this.redacted(update));
  }

  private redacted<T>(value: T): T {
    return redactSecretValues(
      value,
      this.options.live.liveSecrets?.() ?? [],
    ) as T;
  }
}
