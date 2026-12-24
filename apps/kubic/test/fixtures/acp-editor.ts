// A scripted editor: the client end of the Agent Client Protocol, connected to
// the real agent over in-memory streams. The sessions are the production ones
// (each folder's own config, the real lane, tools, policy and journal); only
// the model is scripted.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@agentclientprotocol/sdk';
import { createAcpAgent } from '../../src/acp/agent.js';
import { AcpSessions } from '../../src/acp/sessions.js';
import type { AcpCommandOptions } from '../../src/cli/context.js';
import { openAcpFolder } from '../../src/runners/acp.js';
import { type FauxStep, fauxModels } from './faux-lane.js';
import { waitFor } from './wait.js';

export type Answer = (
  request: sdk.RequestPermissionRequest,
) => Promise<sdk.RequestPermissionResponse> | sdk.RequestPermissionResponse;

export interface EditorOptions {
  readonly steps?: FauxStep[];
  readonly tokensPerSecond?: number;
  readonly answer?: Answer;
  readonly capabilities?: sdk.ClientCapabilities;
  readonly flags?: AcpCommandOptions;
}

/** Picks the option with this name's start, as a person reading them would. */
export function choose(start: string): Answer {
  return ({ options }) => {
    const option = options.find(({ name }) => name.startsWith(start));
    if (option === undefined) throw new Error(`no option '${start}'`);
    return { outcome: { outcome: 'selected', optionId: option.optionId } };
  };
}

export const dismiss: Answer = () => ({ outcome: { outcome: 'cancelled' } });

// A new folder under its real name: macOS links its temporary folder.
export function folder(name: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), `acp-${name}-`)));
}

export class Editor {
  /** Everything the agent sent, in order, questions and answers included. */
  readonly log: string[] = [];
  readonly updates: sdk.SessionNotification[] = [];
  readonly asks: sdk.RequestPermissionRequest[] = [];
  readonly agentLog: string[] = [];
  readonly sessionsRoot = folder('sessions');
  readonly script: ReturnType<typeof fauxModels>;
  readonly sessions: AcpSessions;
  readonly connection: sdk.ClientConnection;
  answer: Answer;
  private readonly capabilities: sdk.ClientCapabilities;

  constructor(options: EditorOptions = {}) {
    this.answer = options.answer ?? choose('Allow once');
    this.capabilities = options.capabilities ?? {};
    this.script = fauxModels(
      options.steps ?? [],
      options.tokensPerSecond === undefined
        ? {}
        : { tokensPerSecond: options.tokensPerSecond },
    );
    mkdirSync(this.sessionsRoot, { recursive: true });
    const log = (line: string): void => {
      this.agentLog.push(line);
    };
    this.sessions = new AcpSessions({
      log,
      isDirectory: (path) => !path.endsWith('missing'),
      openFolder: (cwd) =>
        openAcpFolder({ out: log, debug: log }, options.flags ?? {}, cwd, {
          models: this.script.models,
          sessionsRoot: this.sessionsRoot,
        }),
    });
    this.connection = sdk
      .client({ name: 'scripted editor' })
      .onRequest(
        sdk.methods.client.session.requestPermission,
        async ({ params }) => {
          this.asks.push(params);
          this.log.push(`ask ${params.toolCall.toolCallId}`);
          return this.answer(params);
        },
      )
      .onNotification(sdk.methods.client.session.update, ({ params }) => {
        this.updates.push(params);
        const { update } = params;
        this.log.push(
          'toolCallId' in update
            ? `${update.sessionUpdate} ${update.toolCallId} ${update.status}`
            : update.sessionUpdate,
        );
      })
      .connect(createAcpAgent(sdk, this.sessions, '0.0.0-test'));
  }

  get agent(): sdk.ClientContext {
    return this.connection.agent;
  }

  initialize(
    protocolVersion: number = sdk.PROTOCOL_VERSION,
  ): Promise<sdk.InitializeResponse> {
    return this.agent.request(sdk.methods.agent.initialize, {
      protocolVersion,
      clientCapabilities: this.capabilities,
    });
  }

  /** Initializes on the first call, then opens a session in `cwd`. */
  async open(cwd: string, mcpServers: sdk.McpServer[] = []): Promise<string> {
    this.ready ??= this.initialize();
    await this.ready;
    const { sessionId } = await this.agent.request(
      sdk.methods.agent.session.new,
      { cwd, mcpServers },
    );
    return sessionId;
  }
  private ready: Promise<unknown> | undefined;

  async prompt(
    sessionId: string,
    prompt: string | sdk.ContentBlock[],
  ): Promise<sdk.StopReason> {
    const { stopReason } = await this.agent.request(
      sdk.methods.agent.session.prompt,
      {
        sessionId,
        prompt:
          typeof prompt === 'string'
            ? [{ type: 'text', text: prompt }]
            : prompt,
      },
    );
    this.log.push(`answered ${stopReason}`);
    return stopReason;
  }

  cancel(sessionId: string): Promise<void> {
    return this.agent.notify(sdk.methods.agent.session.cancel, { sessionId });
  }

  /** The answer text of a session, as the chunks spell it. */
  text(sessionId: string): string {
    return this.of(sessionId)
      .map((update) =>
        update.sessionUpdate === 'agent_message_chunk' &&
        update.content.type === 'text'
          ? update.content.text
          : '',
      )
      .join('');
  }

  chunks(sessionId: string): sdk.ContentChunk[] {
    return this.of(sessionId).filter(
      (update) => update.sessionUpdate === 'agent_message_chunk',
    );
  }

  /** The tool cards of a session, each update folded in as an editor does. */
  cards(sessionId: string): sdk.ToolCallUpdate[] {
    const cards = new Map<string, sdk.ToolCallUpdate>();
    for (const update of this.of(sessionId)) {
      if (
        update.sessionUpdate !== 'tool_call' &&
        update.sessionUpdate !== 'tool_call_update'
      ) {
        continue;
      }
      const { sessionUpdate: _kind, ...fields } = update;
      cards.set(update.toolCallId, {
        ...cards.get(update.toolCallId),
        ...fields,
      });
    }
    return [...cards.values()];
  }

  async until(condition: () => boolean): Promise<void> {
    await waitFor(condition);
  }

  async close(): Promise<void> {
    await this.sessions.closeAll(2_000);
    this.connection.close();
  }

  private of(sessionId: string): sdk.SessionUpdate[] {
    return this.updates
      .filter((notification) => notification.sessionId === sessionId)
      .map(({ update }) => update);
  }
}

/** The error a request ends with; fails when it does not end with one. */
export async function errorOf(
  request: Promise<unknown>,
): Promise<{ code: number; message: string; data?: unknown }> {
  try {
    await request;
  } catch (error) {
    const { code, message, data } = error as sdk.RequestError;
    return { code, message, ...(data === undefined ? {} : { data }) };
  }
  throw new Error('the request was answered');
}
