// The sessions an editor has open on this connection. Each one is in a folder
// of its own and boots on that folder's config, trust, skills and roles; the
// folder the process was started in decides nothing.
import { isAbsolute } from 'node:path';
import type { NewSessionRequest } from '@agentclientprotocol/sdk';
import { NoModelAvailableError } from '@kubic/agent/model-select';
import type { FileBridge } from '@kubic/exec/file-bridge';
import type { SpendWatch } from '@kubic/host/cost';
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
  boot(answer: ApprovalSeat): Promise<LiveSession>;
}

export interface AcpSessionsDeps {
  isDirectory(path: string): boolean;
  /** Rejects with the reason when the folder's config is refused. */
  openFolder(cwd: string): Promise<AcpFolder>;
  readonly log: (line: string) => void;
}

const NO_KEY =
  'no model provider has a key. Run `kubic setup` in a terminal, then start a new thread';

// The largest file a card shows whole.
const FILE_MAX_BYTES = 400_000;

export class AcpSessions {
  private readonly deps: AcpSessionsDeps;
  private readonly open = new Map<string, AcpSession>();
  private ended = false;

  constructor(deps: AcpSessionsDeps) {
    this.deps = deps;
  }

  /** Opens a new session and returns its id. */
  async create(request: NewSessionRequest, client: AcpClient): Promise<string> {
    const { cwd } = request;
    this.checkRequest(request);
    const folder = await refusing(() => this.deps.openFolder(cwd));
    // The session asks only inside a prompt, so it exists by then.
    let session: AcpSession | undefined;
    const live = await refusing(() =>
      folder.boot(
        async (ask, signal) => session?.ask(ask, signal) ?? undefined,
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
    this.open.set(session.id, session);
    // The editor left while the session was opening.
    if (this.ended) await this.closeAll(0);
    return session.id;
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

  /** Ends every session, each step of each at most `boundMs`. */
  async closeAll(boundMs: number): Promise<void> {
    this.ended = true;
    const sessions = [...this.open.values()];
    this.open.clear();
    await Promise.all(sessions.map((session) => session.close(boundMs)));
  }

  private checkRequest(request: NewSessionRequest): void {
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
  request: NewSessionRequest,
  folder: AcpFolder,
  live: LiveSession,
): string[] {
  const servers = request.mcpServers.map((server) => server.name);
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

// A folder or a boot that is refused, as the error the editor shows.
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw refusalOf(error);
  }
}

function refusalOf(error: unknown): AcpRefusal {
  if (error instanceof NoModelAvailableError) return failure(NO_KEY);
  return failure(error instanceof Error ? error.message : String(error));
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
