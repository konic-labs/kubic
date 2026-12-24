// The sessions an editor has open on this connection. Each one is in a folder
// of its own and boots on that folder's config, trust, skills and roles; the
// folder the process was started in decides nothing.
import { isAbsolute } from 'node:path';
import type {
  ListSessionsRequest,
  ListSessionsResponse,
  LoadSessionRequest,
  NewSessionRequest,
  ResumeSessionRequest,
  SessionInfo,
} from '@agentclientprotocol/sdk';
import { SessionLockError } from '@kubic/agent/lane/session-store';
import { NoModelAvailableError } from '@kubic/agent/model-select';
import type { FileBridge } from '@kubic/exec/file-bridge';
import type { SpendWatch } from '@kubic/host/cost';
import {
  canonicalWorkspace,
  SessionCursorError,
  type StoredSession,
  type StoredSessions,
} from '@kubic/host/sessions';
import type { ApprovalSeat, LiveSession } from '../session/live-types.js';
import {
  type AcpRefusal,
  failure,
  invalidParams,
  unknownSession,
} from './refusal.js';
import { type AcpClient, AcpSession } from './session.js';

/** A project folder, ready to open sessions in. */
export interface AcpFolder {
  readonly files: Pick<FileBridge, 'readTextFile' | 'fileInfo' | 'exists'>;
  /** What loading its config had to say. */
  readonly warnings: readonly string[];
  readonly spend?: SpendWatch | undefined;
  /** Opens the stored session `sessionId`, or a new one. */
  boot(answer: ApprovalSeat, sessionId?: string): Promise<LiveSession>;
}

export interface AcpSessionsDeps {
  isDirectory(path: string): boolean;
  /** Rejects with the reason when the folder's config is refused. */
  openFolder(cwd: string): Promise<AcpFolder>;
  /** The sessions on this computer, those of `kubic tui` included. */
  readonly stored: Pick<StoredSessions, 'page' | 'folderOf'>;
  readonly log: (line: string) => void;
}

const NO_KEY =
  'no model provider has a key. Run `kubic setup` in a terminal, then start a new thread';

// The largest file a card shows whole.
const FILE_MAX_BYTES = 400_000;

// How long each step of a session's end may take: the running turn, then the
// close. An editor kills an agent that does not leave.
export const CLOSE_BOUND_MS = 3_000;

// What opening a session asks for, new or stored.
type OpenRequest = Pick<
  ResumeSessionRequest,
  'cwd' | 'mcpServers' | 'additionalDirectories' | 'systemPrompt'
>;

export class AcpSessions {
  private readonly deps: AcpSessionsDeps;
  private readonly open = new Map<string, AcpSession>();
  // The last step asked of each session, by id: opening and closing the same
  // one go in the order they were asked.
  private readonly steps = new Map<string, Promise<unknown>>();
  private ended = false;

  constructor(deps: AcpSessionsDeps) {
    this.deps = deps;
  }

  /** Opens a new session. */
  async create(
    request: NewSessionRequest,
    client: AcpClient,
  ): Promise<AcpSession> {
    this.checkRequest(request);
    return this.boot(request, client);
  }

  /** Opens a stored session and sends its whole conversation. */
  load(request: LoadSessionRequest, client: AcpClient): Promise<AcpSession> {
    return this.attach(request, client, true);
  }

  /** Opens a stored session whose conversation the editor still has. */
  resume(
    request: ResumeSessionRequest,
    client: AcpClient,
  ): Promise<AcpSession> {
    return this.attach(request, client, false);
  }

  /** One page of the stored sessions, of one folder or of all of them. */
  async list(request: ListSessionsRequest): Promise<ListSessionsResponse> {
    const { cwd, cursor } = request;
    if (typeof cwd === 'string' && !isAbsolute(cwd)) {
      throw invalidParams(`cwd must be an absolute path, not '${cwd}'`);
    }
    // One open here without a prompt yet is nothing to go back to.
    const unused = [...this.open.values()].filter((session) => !session.used);
    try {
      const page = await this.deps.stored.page({
        skip: new Set(unused.map((session) => session.id)),
        ...(typeof cwd === 'string' ? { cwd } : {}),
        ...(typeof cursor === 'string' ? { cursor } : {}),
      });
      return {
        sessions: page.sessions.map((stored) => this.listed(stored)),
        ...(page.next === undefined ? {} : { nextCursor: page.next }),
      };
    } catch (error) {
      if (error instanceof SessionCursorError) {
        throw invalidParams(error.message);
      }
      throw error;
    }
  }

  /** The open session `sessionId`; refuses an id that is not open here. */
  get(sessionId: string): AcpSession {
    const session = this.open.get(sessionId);
    if (session === undefined) throw unknownSession(sessionId);
    return session;
  }

  find(sessionId: string): AcpSession | undefined {
    return this.open.get(sessionId);
  }

  /** Stops and releases one session. One that is not open is closed. */
  close(sessionId: string): Promise<void> {
    return this.inOrder(sessionId, async () => {
      const session = this.open.get(sessionId);
      this.open.delete(sessionId);
      await session?.close(CLOSE_BOUND_MS);
    });
  }

  /** Ends every session, each step of each at most `boundMs`. */
  async closeAll(boundMs: number): Promise<void> {
    this.ended = true;
    const sessions = [...this.open.values()];
    this.open.clear();
    await Promise.all(sessions.map((session) => session.close(boundMs)));
  }

  // A session open here holds its own lock, so it says itself what it is
  // about.
  private listed(stored: StoredSession): SessionInfo {
    const { id: sessionId, cwd, updatedAt } = stored;
    const title = this.open.get(sessionId)?.title ?? stored.title;
    return {
      sessionId,
      cwd,
      updatedAt,
      ...(title === undefined ? {} : { title }),
    };
  }

  private async attach(
    request: OpenRequest & { readonly sessionId: string },
    client: AcpClient,
    replay: boolean,
  ): Promise<AcpSession> {
    const { sessionId, cwd } = request;
    this.checkRequest(request);
    return this.inOrder(sessionId, async () => {
      const here = this.open.get(sessionId);
      const folder = here?.cwd ?? (await this.deps.stored.folderOf(sessionId));
      if (folder === undefined) throw unknownSession(sessionId);
      // Its changes and its journal are of that folder.
      if (canonicalWorkspace(folder) !== canonicalWorkspace(cwd)) {
        throw invalidParams(
          `session ${sessionId} works in ${folder}, not in ${cwd}`,
        );
      }
      if (here === undefined) {
        return this.boot(request, client, { id: sessionId, replay });
      }
      if (replay) {
        if (here.working) {
          throw failure(
            `session ${sessionId} is answering a prompt. Cancel it, then load the session again`,
          );
        }
        await here.takeUp(true);
      }
      return here;
    });
  }

  private async boot(
    request: OpenRequest,
    client: AcpClient,
    stored?: { readonly id: string; readonly replay: boolean },
  ): Promise<AcpSession> {
    const { cwd } = request;
    const refusing = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        throw this.refusalOf(error);
      }
    };
    const folder = await refusing(() => this.deps.openFolder(cwd));
    // The session asks only inside a prompt, so it exists by then.
    let session: AcpSession | undefined;
    const live = await refusing(() =>
      folder.boot(
        async (ask, signal) => session?.ask(ask, signal) ?? undefined,
        stored?.id,
      ),
    );
    session = new AcpSession({
      live,
      client,
      cwd,
      spend: folder.spend,
      lines: openingLines(request, folder, live),
      readFile: (path) => readWhole(folder.files, path),
      log: this.deps.log,
    });
    if (stored !== undefined) {
      try {
        await session.takeUp(stored.replay);
      } catch (error) {
        await session.close(0);
        throw this.refusalOf(error);
      }
    }
    this.open.set(session.id, session);
    // The editor left while the session was opening.
    if (this.ended) await this.closeAll(0);
    return session;
  }

  private async inOrder<T>(id: string, work: () => Promise<T>): Promise<T> {
    const step = (this.steps.get(id) ?? Promise.resolve()).then(work);
    const settled = step.then(
      () => undefined,
      () => undefined,
    );
    this.steps.set(id, settled);
    try {
      return await step;
    } finally {
      if (this.steps.get(id) === settled) this.steps.delete(id);
    }
  }

  // A folder or a boot that is refused, as the error the editor shows.
  private refusalOf(error: unknown): AcpRefusal {
    if (error instanceof NoModelAvailableError) return failure(NO_KEY);
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof SessionLockError) {
      this.deps.log(`warning: ${reason}`);
      return failure(
        'this session is open in another Kubic. Close it there, then open it here again',
      );
    }
    return failure(reason);
  }

  private checkRequest(request: OpenRequest): void {
    const { cwd, additionalDirectories, systemPrompt } = request;
    if (!isAbsolute(cwd)) {
      throw invalidParams(`cwd must be an absolute path, not '${cwd}'`);
    }
    if (!this.deps.isDirectory(cwd)) {
      throw invalidParams(`cwd is not a folder: ${cwd}`);
    }
    // Neither is advertised. Dropping one in silence would open a session
    // that is not the one asked for.
    if ((additionalDirectories ?? []).length > 0) {
      throw invalidParams('kubic works in one folder per session');
    }
    if (systemPrompt !== undefined && systemPrompt !== null) {
      throw invalidParams(
        'kubic takes its system prompt from its own config ([agent] systemPromptFile)',
      );
    }
  }
}

// What opening the session had to say, for the chat.
function openingLines(
  request: OpenRequest,
  folder: AcpFolder,
  live: LiveSession,
): string[] {
  const servers = (request.mcpServers ?? []).map((server) => server.name);
  return [
    ...folder.warnings,
    ...(live.notices ?? []),
    ...(live.modelNotice === undefined ? [] : [live.modelNotice]),
    ...(live.pendingNotice === undefined ? [] : [live.pendingNotice]),
    ...(servers.length === 0
      ? []
      : [
          `Kubic does not start the MCP servers set up in the editor (${servers.join(', ')}). It uses the ones in its own config: [mcp.<name>].`,
        ]),
  ];
}

function readWhole(
  files: AcpFolder['files'],
  path: string,
): string | null | undefined {
  try {
    if (!files.exists(path)) return null;
    const info = files.fileInfo(path);
    // A link is not followed out of the project, and a read of a named pipe
    // would wait for a writer.
    if (info.isFile === false || info.size > FILE_MAX_BYTES) return undefined;
    return files.readTextFile(path);
  } catch {
    return undefined;
  }
}
