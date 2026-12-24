// The stored sessions an editor offers to open again: most recently used
// first, a page at a time, of one folder or of all of them. The same store and
// the same lock-free reads as the TUI's `/resume` (session-summaries.ts).

import { isAbsolute, join } from 'node:path';
import {
  listSessions,
  openSessionStore,
} from '@kubic/agent/lane/session-store';
import { BACKGROUND_CONTEXT, type Context } from '@kubic/agent/pi-boundary';
import { createNodeFileBridge, type FileBridge } from '@kubic/exec/file-bridge';
import { canonicalWorkspace } from './session-read.js';
import { type SessionSummary, summarizeSession } from './session-summaries.js';

export interface StoredSession {
  readonly id: string;
  /** The folder it works in, absolute. */
  readonly cwd: string;
  /** ISO time of its last write. */
  readonly updatedAt: string;
  /** Its first prompt, on one line. */
  readonly title?: string;
  /** `live`: a process holds it, so only its folder and time are known. */
  readonly state: 'ready' | 'live';
}

export interface SessionPage {
  readonly sessions: readonly StoredSession[];
  /** Hand it back for the next page. Absent on the last one. */
  readonly next?: string;
}

export interface SessionPageRequest {
  /** Only the sessions of this very folder. */
  readonly cwd?: string;
  /** `next` of the page before. */
  readonly cursor?: string;
  /** Sessions to leave out, by id. */
  readonly skip?: ReadonlySet<string>;
}

/** The cursor is not one this store gave out. */
export class SessionCursorError extends Error {
  override readonly name = 'SessionCursorError';
}

// Where a page ended: the time and the id of its last session.
type Mark = readonly [updatedMs: number, id: string];

interface Candidate {
  readonly id: string;
  readonly cwd: string;
  readonly createdAt?: string | undefined;
  readonly mark: Mark;
}

const PAGE = 50;

/** The sessions in one sessions root, for listing and for opening again. */
export class StoredSessions {
  private readonly root: string;
  private readonly files: FileBridge;
  private readonly context: Context;
  private readonly pageSize: number;
  // A summary parses the whole session, so it is kept until the next write.
  private readonly read = new Map<
    string,
    { readonly updatedMs: number; readonly summary: SessionSummary }
  >();

  constructor(
    root: string,
    options: { readonly pageSize?: number; readonly context?: Context } = {},
  ) {
    this.root = root;
    this.files = createNodeFileBridge(root);
    this.context = options.context ?? BACKGROUND_CONTEXT;
    this.pageSize = options.pageSize ?? PAGE;
  }

  /**
   * One page. A session nobody ever wrote a prompt in, one that cannot be
   * read, and one whose folder is gone are left out: none can be continued.
   */
  async page(request: SessionPageRequest): Promise<SessionPage> {
    const after =
      request.cursor === undefined ? undefined : markOf(request.cursor);
    const candidates = await this.candidates(request.cwd);
    const sessions: StoredSession[] = [];
    let last: Mark | undefined;
    for (const candidate of candidates) {
      if (after !== undefined && order(candidate.mark, after) <= 0) continue;
      if (request.skip?.has(candidate.id) === true) continue;
      if (sessions.length === this.pageSize) {
        return { sessions, next: cursorOf(last as Mark) };
      }
      const session = await this.describe(candidate);
      if (session === undefined) continue;
      sessions.push(session);
      last = candidate.mark;
    }
    return { sessions };
  }

  /** The folder session `id` works in; undefined when nothing stores it. */
  async folderOf(id: string): Promise<string | undefined> {
    const found = (await this.listed()).find((entry) => entry.id === id);
    return found?.meta?.workspace ?? found?.meta?.cwd;
  }

  private listed(): ReturnType<typeof listSessions> {
    return listSessions(openSessionStore(this.root, this.files), this.context);
  }

  private async candidates(cwd: string | undefined): Promise<Candidate[]> {
    const wanted = cwd === undefined ? undefined : canonicalWorkspace(cwd);
    const candidates: Candidate[] = [];
    for (const { id, meta } of await this.listed()) {
      const folder = meta?.workspace ?? meta?.cwd;
      // A relative record names no folder.
      if (folder === undefined || !isAbsolute(folder)) continue;
      if (wanted !== undefined && canonicalWorkspace(folder) !== wanted) {
        continue;
      }
      const updatedMs = this.updatedMs(id);
      if (updatedMs === undefined || !this.files.exists(folder)) continue;
      candidates.push({
        id,
        cwd: folder,
        createdAt: meta?.createdAt,
        mark: [updatedMs, id],
      });
    }
    return candidates.sort((left, right) => order(left.mark, right.mark));
  }

  private updatedMs(id: string): number | undefined {
    try {
      const file = this.files.fileInfo(join(this.root, id, 'main.jsonl'));
      return Math.floor(file.mtimeMs);
    } catch {
      return undefined;
    }
  }

  private async describe(
    candidate: Candidate,
  ): Promise<StoredSession | undefined> {
    const { id, cwd, createdAt, mark } = candidate;
    const kept = this.read.get(id);
    let summary = kept?.updatedMs === mark[0] ? kept.summary : undefined;
    if (summary === undefined) {
      summary = await summarizeSession(
        this.root,
        { id, ...(createdAt === undefined ? {} : { createdAt }) },
        this.context,
      );
      // What a live holder hides is read once it is gone.
      if (summary.state === 'ready') {
        this.read.set(id, { updatedMs: mark[0], summary });
      }
    }
    if (summary.state === 'ready' && (summary.turns ?? 0) === 0) {
      return undefined;
    }
    return {
      id,
      cwd,
      updatedAt: new Date(mark[0]).toISOString(),
      ...(summary.title === undefined ? {} : { title: summary.title }),
      state: summary.state,
    };
  }
}

// Newest first; sessions of the same time by id.
function order(left: Mark, right: Mark): number {
  return (
    right[0] - left[0] || (left[1] < right[1] ? -1 : Number(left[1] > right[1]))
  );
}

function cursorOf(mark: Mark): string {
  return Buffer.from(JSON.stringify(mark)).toString('base64url');
}

function markOf(cursor: string): Mark {
  try {
    const mark: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      Array.isArray(mark) &&
      mark.length === 2 &&
      Number.isSafeInteger(mark[0]) &&
      typeof mark[1] === 'string'
    ) {
      return [mark[0] as number, mark[1]];
    }
  } catch {
    // Not one of ours: named below.
  }
  throw new SessionCursorError(`not a cursor of this list: ${cursor}`);
}
