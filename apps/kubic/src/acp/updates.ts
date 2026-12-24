// The lane's events as the protocol's session updates. Every answer and every
// tool call reaches the editor once, in the order the lane committed them: the
// text streams as it is written, and the committed entry adds only what the
// stream did not carry.
import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  SessionUpdate,
  ToolCallContent,
  ToolCallStatus,
} from '@agentclientprotocol/sdk';
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import { type EntryRecord, UserEntry } from '@kubic/agent/pi-boundary';
import { promptBlocks } from './prompt.js';
import { terminalContent, terminalEnded, terminalOpened } from './terminal.js';
import {
  type CallArgs,
  callFace,
  type JournalReads,
  outputContent,
  plannedChange,
  type ReadFile,
  recordedChange,
} from './tool-call.js';

export interface UpdateFeedOptions {
  readonly cwd: string;
  readonly send: (update: SessionUpdate) => void;
  /** Whether the editor shows notices apart from the answer. */
  readonly notices: boolean;
  /** Whether the editor draws a terminal the agent fills. */
  readonly terminals: boolean;
  readonly journal?: JournalReads | undefined;
  /** A file of the workspace as it is now; undefined when it cannot be read. */
  readonly readFile: ReadFile;
}

interface Block {
  readonly type?: unknown;
  readonly text?: unknown;
  readonly data?: unknown;
  readonly mimeType?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly arguments?: unknown;
}

interface Message {
  readonly role?: unknown;
  readonly content?: unknown;
  readonly stopReason?: unknown;
  readonly toolCallId?: unknown;
  readonly toolName?: unknown;
  readonly isError?: unknown;
}

function messageOf(entry: EntryRecord | undefined): Message | undefined {
  return entry?.model?.[0] as Message | undefined;
}

function blocksOf(message: Message): readonly Block[] {
  if (typeof message.content === 'string') {
    return [{ type: 'text', text: message.content }];
  }
  return Array.isArray(message.content) ? message.content : [];
}

function argsOf(value: unknown): CallArgs {
  return typeof value === 'object' && value !== null ? (value as CallArgs) : {};
}

// pi-durable wraps a diagnostic (a refusal, a fault, a cut output) in tags
// meant for the model.
const DIAGNOSTIC = /^<harness>\n([\s\S]*)\n<\/harness>$/u;

function resultText(message: Message | undefined): string {
  if (message === undefined) return '';
  return blocksOf(message)
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .map((part) => DIAGNOSTIC.exec(part)?.[1] ?? part)
    .filter((part) => part !== '')
    .join('\n');
}

interface OpenCall {
  readonly status: ToolCallStatus;
  /** Its card is a terminal. */
  readonly terminal: boolean;
}

export class UpdateFeed {
  private readonly options: UpdateFeedOptions;
  // The committed entries the editor has, or had before this connection.
  private readonly shown = new Set<unknown>();
  // The calls whose card is out, until they finish.
  private readonly open = new Map<string, OpenCall>();
  private readonly finished = new Set<string>();
  // The answer being streamed, and the id its chunks share.
  private draft = '';
  private messageId: string = randomUUID();
  // An earlier conversation is being shown again, not a turn.
  private replaying = false;
  /** Why the model stopped, from its newest answer. */
  lastStop: string | undefined;

  constructor(options: UpdateFeedOptions) {
    this.options = options;
  }

  /** Entries that are not news: the conversation as it was opened. */
  seen(entries: readonly EntryRecord[]): void {
    for (const entry of entries) this.shown.add(entry.id);
  }

  /**
   * Shows a whole earlier conversation, the prompts included. Nothing is read
   * from today's files: a change is what its call and the journal say it was.
   */
  replay(entries: readonly EntryRecord[]): void {
    this.shown.clear();
    this.open.clear();
    this.finished.clear();
    this.replaying = true;
    this.catchUp(entries);
    this.closeCalls();
    this.replaying = false;
    this.lastStop = undefined;
  }

  apply(event: KubicLaneEvent): void {
    switch (event.type) {
      case 'message-delta':
        if (event.restarts === true) this.newMessage();
        this.draft += event.text;
        this.say(event.text);
        return;
      case 'usage':
      case 'entry':
        this.entry(event.entry);
        return;
      case 'tool-start':
        this.announce(
          event.toolCallId,
          event.toolName,
          argsOf(event.args),
          'in_progress',
        );
        return;
      case 'tool-end':
        this.finish(event.toolCallId, event.toolName, event);
        return;
      case 'snapshot':
        // The lane's view moved on without this feed: what it holds is
        // committed, so nothing of the draft is still to come.
        this.catchUp(event.entries);
        return;
      default:
        return;
    }
  }

  /** Shows every entry of `entries` the editor does not have yet. */
  catchUp(entries: readonly EntryRecord[]): void {
    for (const entry of entries) this.entry(entry);
  }

  /** A line of Kubic's own, not the model's. */
  notice(line: string): void {
    if (this.options.notices) {
      this.options.send({
        sessionUpdate: 'notice',
        severity: 'warning',
        title: line,
      });
      return;
    }
    // Without notices the protocol leaves the answer as the place for it.
    this.reply(`${line}\n\n`);
  }

  /** What a command came to: Kubic's answer, in a message of its own. */
  reply(text: string): void {
    this.options.send({
      sessionUpdate: 'agent_message_chunk',
      messageId: randomUUID(),
      content: { type: 'text', text },
    });
  }

  /**
   * Shows a call's card, or moves the one that is out to `status`. A card
   * never goes back: a call that runs stays running when it is named again.
   */
  announce(
    toolCallId: string,
    name: string,
    args: CallArgs,
    status: 'pending' | 'in_progress',
  ): void {
    if (this.finished.has(toolCallId)) return;
    const was = this.open.get(toolCallId);
    if (was === undefined) {
      const { cwd, readFile } = this.options;
      const face = callFace(name, args, cwd);
      const terminal = this.options.terminals && face.kind === 'execute';
      const content = terminal
        ? terminalContent(toolCallId)
        : plannedChange(
            name,
            args,
            cwd,
            this.replaying ? () => undefined : readFile,
          );
      this.open.set(toolCallId, { status, terminal });
      this.options.send({
        sessionUpdate: 'tool_call',
        toolCallId,
        name,
        ...face,
        status,
        rawInput: args,
        ...(content.length === 0 ? {} : { content }),
        ...(terminal ? terminalOpened(toolCallId, cwd) : {}),
      });
    } else if (was.status === 'pending' && status === 'in_progress') {
      this.open.set(toolCallId, { ...was, status });
      this.options.send({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status,
        // An approval question took the terminal's place on the card.
        ...(was.terminal ? { content: terminalContent(toolCallId) } : {}),
      });
    }
  }

  /**
   * The turn is over: a call it never ran (a cancel, a failure) is closed, so
   * no card waits for a result that cannot come.
   */
  closeCalls(): void {
    for (const [toolCallId, { terminal }] of this.open) {
      this.finished.add(toolCallId);
      this.options.send({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'failed',
        ...(terminal ? this.endedTerminal(toolCallId, '') : {}),
      });
    }
    this.open.clear();
    this.newMessage();
  }

  private say(text: string): void {
    if (text === '') return;
    this.options.send({
      sessionUpdate: 'agent_message_chunk',
      messageId: this.messageId,
      content: { type: 'text', text },
    });
  }

  private newMessage(): void {
    this.draft = '';
    this.messageId = randomUUID();
  }

  private entry(entry: EntryRecord): void {
    if (this.shown.has(entry.id)) return;
    this.shown.add(entry.id);
    const message = messageOf(entry);
    // In a turn the editor shows its own prompt.
    if (this.replaying && UserEntry.kind === entry.kind) {
      this.prompt(message);
    }
    if (message?.role === 'assistant') this.answer(message);
    if (
      message?.role === 'toolResult' &&
      typeof message.toolCallId === 'string'
    ) {
      this.finish(message.toolCallId, String(message.toolName ?? 'tool'), {
        isError: message.isError === true,
        entry,
      });
    }
  }

  private prompt(message: Message | undefined): void {
    if (message === undefined) return;
    const messageId = randomUUID();
    const contents = blocksOf(message).flatMap((block): ContentBlock[] => {
      const { type, text, data, mimeType } = block;
      if (type === 'text' && typeof text === 'string') {
        return promptBlocks(text, this.options.cwd);
      }
      return type === 'image' &&
        typeof data === 'string' &&
        typeof mimeType === 'string'
        ? [{ type, data, mimeType }]
        : [];
    });
    for (const content of contents) {
      this.options.send({
        sessionUpdate: 'user_message_chunk',
        messageId,
        content,
      });
    }
  }

  private answer(message: Message): void {
    const blocks = blocksOf(message);
    // Joined as the lane joins the text it streams.
    const text = blocks
      .map((block) =>
        block.type === 'text' && typeof block.text === 'string'
          ? block.text
          : '',
      )
      .join('');
    if (text.startsWith(this.draft)) this.say(text.slice(this.draft.length));
    this.lastStop =
      typeof message.stopReason === 'string' ? message.stopReason : undefined;
    this.newMessage();
    for (const block of blocks) {
      if (block.type !== 'toolCall' || typeof block.id !== 'string') continue;
      this.announce(
        block.id,
        typeof block.name === 'string' ? block.name : 'tool',
        argsOf(block.arguments),
        'pending',
      );
    }
  }

  private finish(
    toolCallId: string,
    name: string,
    end: { readonly isError: boolean; readonly entry?: EntryRecord },
  ): void {
    if (this.finished.has(toolCallId)) return;
    // A refused call can end without ever having started.
    if (!this.open.has(toolCallId)) {
      this.announce(toolCallId, name, {}, 'pending');
    }
    const terminal = this.open.get(toolCallId)?.terminal === true;
    this.open.delete(toolCallId);
    this.finished.add(toolCallId);
    const status = end.isError ? 'failed' : 'completed';
    if (terminal) {
      const result = resultText(messageOf(end.entry));
      this.options.send({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status,
        ...this.endedTerminal(toolCallId, result),
      });
      return;
    }
    const content = this.resultContent(toolCallId, name, end);
    this.options.send({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status,
      // Absent content keeps what the card shows: the planned change.
      ...(content.length === 0 ? {} : { content }),
    });
  }

  private endedTerminal(toolCallId: string, result: string) {
    return {
      content: terminalContent(toolCallId),
      ...terminalEnded(toolCallId, result),
    };
  }

  private resultContent(
    toolCallId: string,
    name: string,
    end: { readonly isError: boolean; readonly entry?: EntryRecord },
  ): ToolCallContent[] {
    if (!end.isError && (name === 'edit' || name === 'write')) {
      return recordedChange(this.options.journal, toolCallId, this.options.cwd);
    }
    return outputContent(resultText(messageOf(end.entry)));
  }
}
