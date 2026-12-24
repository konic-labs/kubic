// One open session of an editor: its prompts, its approval questions and its
// end. The session itself is the shared live session; this class decides what
// the editor is told, and answers every prompt exactly once.
import type {
  ContentBlock,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
} from '@agentclientprotocol/sdk';
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import { entriesToTranscript } from '@kubic/agent/lane/transcript';
import type { ApprovalRequest, ApprovalVerdict } from '@kubic/host/approvals';
import type { SpendWatch } from '@kubic/host/cost';
import { redactSecretValues } from '@kubic/host/secret-refs';
import { sessionTitle } from '@kubic/host/sessions';
import { CompactionTurn } from '../session/compaction-turn.js';
import { CONTEXT_COMMITS } from '../session/context-meter.js';
import type {
  LiveLane,
  LiveSession,
  SettledTurn,
} from '../session/live-types.js';
import { TurnJournal } from '../session/turn-journal.js';
import { SessionTurns } from '../session/turns.js';
import { availableCommands, commandOf } from './commands.js';
import { SessionControls } from './controls.js';
import { InOrder } from './in-order.js';
import { permissionOptions, reasonOf, verdictOf } from './permission.js';
import { type EditorPrompt, readPrompt, withAttached } from './prompt.js';
import { failure, invalidParams, NoKeyRefusal } from './refusal.js';
import {
  type CallArgs,
  callFace,
  fenced,
  plannedChange,
  type ReadFile,
  textContent,
} from './tool-call.js';
import { UpdateFeed } from './updates.js';
import { usageMeter } from './usage.js';
import { within } from './within.js';

/** The editor at the other end of the connection. */
export interface AcpClient {
  /** Whether it shows notices apart from the answer. */
  readonly notices: boolean;
  /** Whether it draws a terminal the agent fills. */
  readonly terminals: boolean;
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

// An editor's agent does not get what a terminal exports.
const VARIABLES =
  "Variables for Kubic go in `env`, in the editor's settings for this agent";

const CANCELLED: Promise<SettledTurn> = Promise.resolve({
  status: 'cancelled',
});

export class AcpSession {
  readonly id: string;
  /** Its first prompt, on one line; undefined until there is one with words. */
  title: string | undefined;
  /** Whether a prompt was ever sent in it. */
  used = false;
  private readonly deps: AcpSessionOptions;
  private readonly lane: LiveLane;
  private readonly turns: SessionTurns;
  private readonly journal: TurnJournal;
  private readonly feed: UpdateFeed;
  private readonly controls: SessionControls;
  private readonly usage: ReturnType<typeof usageMeter>;
  // Changes of the session and the starts of its prompts: a prompt runs on
  // what was picked before it was sent.
  private readonly steps = new InOrder();
  private compaction: CompactionTurn | undefined;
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
    this.deps = options;
    this.id = live.sessionId;
    this.lane = live.loop;
    this.lines = [...options.lines];
    this.journal = new TurnJournal(live);
    this.feed = new UpdateFeed({
      cwd,
      notices: client.notices,
      terminals: client.terminals,
      journal: live.journal,
      readFile: options.readFile,
      send: (update) => this.send(update),
    });
    this.controls = new SessionControls(this.lane);
    this.usage = usageMeter(live, (usage) =>
      this.send({ sessionUpdate: 'usage_update', ...usage }),
    );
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
    return this.deps.cwd;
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
    const entries = (await this.deps.live.history?.()) ?? [];
    if (replay) this.feed.replay(entries);
    else this.feed.seen(entries);
    const first = entriesToTranscript(entries).find(
      (item) => item.kind === 'user',
    );
    this.used = first !== undefined;
    this.title = sessionTitle(first?.text ?? '');
  }

  /** Its menus, with what it runs now. */
  options(): Promise<SessionConfigOption[]> {
    return this.steps.run(() => this.controls.options());
  }

  /**
   * Picks a value in one menu and returns them all. During a turn it holds
   * from the model's next request.
   */
  async setOption(id: string, value: unknown): Promise<SessionConfigOption[]> {
    const options = await this.steps.run(() => this.controls.set(id, value));
    // Another model has another window.
    void this.usage.request();
    return options;
  }

  /** Refuses a session in which no model can answer, with what to do. */
  async checkModels(): Promise<void> {
    const { lane } = this;
    const missing = await lane.missing?.(lane.context);
    if (missing === undefined) return;
    if (((await lane.listModels?.(lane.context)) ?? []).length > 0) return;
    throw missing.takesKey
      ? new NoKeyRefusal()
      : failure(`${missing.reason}. ${VARIABLES}`);
  }

  /** What the editor can show of a session it has just opened. */
  introduce(): void {
    if (this.closing !== undefined) return;
    this.send({
      sessionUpdate: 'available_commands_update',
      availableCommands: availableCommands(this.deps.live),
    });
    void this.usage.request();
  }

  /** Runs one prompt to its end. A second one waits for the first. */
  async prompt(
    blocks: readonly ContentBlock[],
    signal: AbortSignal,
  ): Promise<StopReason> {
    if (this.closing !== undefined) throw failure('the session is closing');
    const request = readPrompt(blocks, this.deps.cwd);
    const capped = this.capped ?? this.deps.spend?.blocked();
    if (capped !== undefined) throw failure(capped);
    const prompt: Prompt = { cancelled: false };
    this.prompts.add(prompt);
    const withdraw = (): void => void this.cancel();
    signal.addEventListener('abort', withdraw);
    try {
      const { turn } = await this.steps.run(() => this.start(prompt, request));
      const settled = await turn;
      await this.tellMoved();
      return this.stopReason(prompt, settled);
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
        this.deps.live.endApprovalTurn?.();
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
      const answer = await this.deps.client.ask(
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
        this.deps.log(`warning: the approval question failed: ${error}`);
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
      await Promise.all([
        this.compaction?.drainForQuit(bound),
        this.turns.drainForQuit(bound),
      ]);
    } catch (error) {
      this.deps.log(`warning: session ${this.id}: ${error}`);
    }
    release();
    this.journal.closing();
    try {
      await within(Promise.resolve(this.deps.live.close?.()), boundMs);
    } catch (error) {
      this.deps.log(`warning: session ${this.id} close: ${error}`);
    }
  }

  // Starts what a prompt asks for. The turn comes back unawaited, so the next
  // step does not wait for its end.
  private async start(
    prompt: Prompt,
    request: EditorPrompt,
  ): Promise<{ readonly turn: Promise<SettledTurn> }> {
    // Cancelled before it began: nothing of it reaches the session.
    if (prompt.cancelled) return { turn: CANCELLED };
    await this.checkKey();
    const command = commandOf(request.text);
    if (command?.kind === 'compact') {
      return { turn: this.compact(command.focus) };
    }
    let text = withAttached(request.text, request.attached);
    if (command !== undefined) {
      const { skill } = command;
      if (skill.kind === 'invalid') throw invalidParams(skill.message);
      try {
        text =
          this.deps.live.skillInvocation?.invoke(
            skill.name,
            withAttached(skill.instructions, request.attached),
          ) ?? text;
      } catch (error) {
        throw invalidParams(
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    const { images } = request;
    if (images.length > 0) await this.checkImages();
    if (prompt.cancelled) return { turn: CANCELLED };
    this.began(request.text);
    return { turn: this.turns.run(text, { whenBusy: 'followUp', images }) };
  }

  private async compact(focus: string | undefined): Promise<SettledTurn> {
    if (this.compaction !== undefined || this.turns.isRunning()) {
      throw failure('finish the current turn before compacting');
    }
    this.openingLines();
    this.feed.lastStop = undefined;
    const compaction = new CompactionTurn(this.lane, focus);
    this.compaction = compaction;
    try {
      const settled = await compaction.run();
      const outcome = compaction.settlementFooter();
      if (settled.status === 'completed' && outcome !== undefined) {
        this.feed.reply(outcome);
      }
      await this.usage.request();
      return settled;
    } finally {
      this.compaction = undefined;
    }
  }

  private async checkKey(): Promise<void> {
    const missing = await this.lane.missing?.(this.lane.context);
    if (missing === undefined) return;
    throw failure(
      missing.takesKey
        ? `${missing.reason}, then open the session again. Or pick another model`
        : `${missing.reason}. ${VARIABLES}. Or pick another model`,
    );
  }

  private async checkImages(): Promise<void> {
    const { lane } = this;
    if ((await lane.supportsImages?.(lane.context)) === true) return;
    const model = (await lane.model?.(lane.context)) ?? 'this model';
    throw invalidParams(
      `${model} does not take images. Pick another model, or send the prompt without them`,
    );
  }

  private began(words: string): void {
    if (!this.used) {
      this.used = true;
      this.title = this.redacted(sessionTitle(words));
      if (this.title !== undefined) {
        this.send({
          sessionUpdate: 'session_info_update',
          title: this.title,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    this.openingLines();
  }

  private openingLines(): void {
    for (const line of this.lines.splice(0)) this.feed.notice(line);
  }

  // A turn can change the model by itself: a fallback, a climb.
  private async tellMoved(): Promise<void> {
    const configOptions = await this.steps.run(() => this.controls.moved());
    if (configOptions === undefined) return;
    this.send({ sessionUpdate: 'config_option_update', configOptions });
    await this.usage.request();
  }

  private event(event: KubicLaneEvent): void {
    if (event.type === 'tool-end') this.journal.toolEnded(event.toolName);
    if (event.type === 'usage') this.spendOn(event.row.usage.cost?.total);
    if (event.type === 'fault') {
      // A turn it ends answers with it; one it does not end goes on.
      this.deps.log(
        `warning: session ${this.id}: ${event.code}: ${event.message}`,
      );
    }
    if (event.type === 'run-start') {
      this.journal.started();
      for (const input of event.inputs) this.runs.set(String(input), () => {});
    }
    this.feed.apply(event);
    if (CONTEXT_COMMITS.has(event.type)) void this.usage.request();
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
    await within(this.usage.request(), EVENTS_BOUND_MS);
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
    const stop = this.deps.spend?.add(costUsd ?? 0);
    if (stop === undefined || this.capped !== undefined) return;
    this.capped = stop;
    this.withdrawAsks();
    void this.stopTurns();
  }

  private async stopTurns(): Promise<void> {
    try {
      await Promise.all([this.compaction?.cancel(), this.turns.cancel()]);
    } catch (error) {
      this.deps.log(`warning: session ${this.id}: cancel: ${error}`);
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
    const { cwd, readFile } = this.deps;
    const { toolName, command } = request;
    const face = callFace(toolName, args, cwd);
    return {
      toolCallId,
      ...face,
      // The command as the policy shows it: hidden characters made visible.
      ...(command === undefined ? {} : { title: command }),
      status: 'pending',
      content: [
        textContent(`Kubic asks first: ${reasonOf(request.capability)}`),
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
    this.deps.client.update(this.id, this.redacted(update));
  }

  private redacted<T>(value: T): T {
    return redactSecretValues(value, this.deps.live.liveSecrets?.() ?? []) as T;
  }
}
