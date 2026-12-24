// A scripted editor: the client end of the Agent Client Protocol, connected to
// the real agent over in-memory streams. The sessions are the production ones
// (each folder's own config, the real lane, tools, policy and journal); only
// the model is scripted.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from '@agentclientprotocol/sdk';
import { StoredSessions } from '@kubic/host/sessions';
import { createAcpAgent } from '../../src/acp/agent.js';
import { AcpSessions } from '../../src/acp/sessions.js';
import type { AcpCommandOptions } from '../../src/cli/context.js';
import { openAcpFolder } from '../../src/runners/acp.js';
import type { LiveSessionOptions } from '../../src/session/live-options.js';
import type { LiveSession } from '../../src/session/live-types.js';
import { type FauxStep, fauxModels } from './faux-lane.js';
import { waitFor } from './wait.js';

export type Answer = (
  request: sdk.RequestPermissionRequest,
) => Promise<sdk.RequestPermissionResponse> | sdk.RequestPermissionResponse;

type FauxModels = NonNullable<Parameters<typeof fauxModels>[1]>['models'];

export interface EditorOptions {
  readonly steps?: FauxStep[];
  readonly tokensPerSecond?: number;
  /**
   * The models the scripted provider has; one that takes images if absent.
   * `catalog`: the real providers, with the keys this process has.
   */
  readonly models?: FauxModels | 'catalog';
  readonly answer?: Answer;
  readonly capabilities?: sdk.ClientCapabilities;
  readonly flags?: AcpCommandOptions;
  /** The store of an earlier editor, as after a restart. */
  readonly sessionsRoot?: string;
  readonly compaction?: LiveSessionOptions['compaction'];
  /** What the session counts as a provider key it handed out. */
  readonly secrets?: string[];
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
  /** The menus of each session, as the agent sent them last. */
  readonly menus = new Map<string, sdk.SessionConfigOption[]>();
  readonly agentLog: string[] = [];
  readonly sessionsRoot: string;
  /** The sessions as they booted, newest last. */
  readonly booted: LiveSession[] = [];
  readonly script: ReturnType<typeof fauxModels>;
  readonly sessions: AcpSessions;
  readonly connection: sdk.ClientConnection;
  answer: Answer;
  private readonly capabilities: sdk.ClientCapabilities;

  constructor(options: EditorOptions = {}) {
    this.answer = options.answer ?? choose('Allow once');
    this.sessionsRoot = options.sessionsRoot ?? folder('sessions');
    this.capabilities = options.capabilities ?? {};
    const { models } = options;
    this.script = fauxModels(options.steps ?? [], {
      ...(options.tokensPerSecond === undefined
        ? {}
        : { tokensPerSecond: options.tokensPerSecond }),
      ...(models === undefined || models === 'catalog' ? {} : { models }),
    });
    mkdirSync(this.sessionsRoot, { recursive: true });
    const log = (line: string): void => {
      this.agentLog.push(line);
    };
    this.sessions = new AcpSessions({
      log,
      isDirectory: (path) => !path.endsWith('missing'),
      stored: new StoredSessions(this.sessionsRoot, { pageSize: 3 }),
      openFolder: async (cwd) => {
        const opened = await openAcpFolder(
          { out: log, debug: log },
          options.flags ?? {},
          cwd,
          {
            ...(models === 'catalog' ? {} : { models: this.script.models }),
            sessionsRoot: this.sessionsRoot,
            ...(options.compaction === undefined
              ? {}
              : { compaction: options.compaction }),
          },
        );
        return {
          ...opened,
          boot: async (answer, sessionId) => {
            const live = await opened.boot(answer, sessionId);
            const { secrets } = options;
            if (secrets !== undefined) live.liveSecrets = () => secrets;
            this.booted.push(live);
            return live;
          },
        };
      },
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
        if (update.sessionUpdate === 'config_option_update') {
          this.menus.set(params.sessionId, update.configOptions);
        }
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
    await this.started();
    const { sessionId, configOptions } = await this.agent.request(
      sdk.methods.agent.session.new,
      { cwd, mcpServers },
    );
    this.log.push('opened');
    this.menus.set(sessionId, configOptions ?? []);
    return sessionId;
  }

  /** Opens a stored session, its conversation sent first. */
  async load(sessionId: string, cwd: string): Promise<void> {
    await this.started();
    const { configOptions } = await this.agent.request(
      sdk.methods.agent.session.load,
      { sessionId, cwd, mcpServers: [] },
    );
    this.log.push('loaded');
    this.menus.set(sessionId, configOptions ?? []);
  }

  async resume(sessionId: string, cwd: string): Promise<void> {
    await this.started();
    const { configOptions } = await this.agent.request(
      sdk.methods.agent.session.resume,
      { sessionId, cwd },
    );
    this.menus.set(sessionId, configOptions ?? []);
  }

  /** Picks a value in a menu, as a person would. */
  async pick(sessionId: string, configId: string, value: string) {
    const { configOptions } = await this.agent.request(
      sdk.methods.agent.session.setConfigOption,
      { sessionId, configId, value },
    );
    this.menus.set(sessionId, configOptions);
  }

  /** The value a menu shows, and the values it offers. */
  menu(sessionId: string, id: string): { value: unknown; offers: string[] } {
    const menu = this.menus.get(sessionId)?.find((option) => option.id === id);
    if (menu?.type !== 'select') throw new Error(`no menu '${id}'`);
    return {
      value: menu.currentValue,
      offers: menu.options
        .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
        .map(({ value }) => value),
    };
  }

  /** The updates of one kind, oldest first. */
  kind<K extends sdk.SessionUpdate['sessionUpdate']>(
    sessionId: string,
    kind: K,
  ): Extract<sdk.SessionUpdate, { sessionUpdate: K }>[] {
    return this.of(sessionId).filter(
      (update): update is Extract<sdk.SessionUpdate, { sessionUpdate: K }> =>
        update.sessionUpdate === kind,
    );
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.agent.request(sdk.methods.agent.session.close, { sessionId });
  }

  async list(
    request: sdk.ListSessionsRequest = {},
  ): Promise<sdk.ListSessionsResponse> {
    await this.started();
    return this.agent.request(sdk.methods.agent.session.list, request);
  }

  private ready: Promise<unknown> | undefined;
  private async started(): Promise<void> {
    this.ready ??= this.initialize();
    await this.ready;
  }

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

  /** The log without the state an editor shows beside the conversation. */
  get conversation(): string[] {
    const beside = ['usage_update', 'available_commands_update', 'opened'];
    return this.log.filter((line) => !beside.includes(line));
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

  /** Every update of a session, oldest first. */
  of(sessionId: string): sdk.SessionUpdate[] {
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
