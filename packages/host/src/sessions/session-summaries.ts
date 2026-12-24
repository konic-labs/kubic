// The sessions the TUI's `/resume` picker lists: this project's sessions,
// newest first, each with its title (the first prompt), turns, cost and age.
// Read the way `kubic cost` reads (session-read.ts): a session another live
// process holds is never opened (pi-durable: one process per storage). It is
// listed, greyed, so the picker can say why it cannot be resumed.

import { join } from 'node:path';
import {
  listSessions,
  openSessionStore,
  sessionLockIsLive,
} from '@kubic/agent/lane/session-store';
import {
  entriesToTranscript,
  readSessionEntries,
} from '@kubic/agent/lane/transcript';
import {
  BACKGROUND_CONTEXT,
  type Context,
  type Storage,
} from '@kubic/agent/pi-boundary';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import {
  openReadOnlySessionStorage,
  touchesWorkspace,
} from './session-read.js';
import { readSessionUsage, totalSessionUsage } from './session-usage.js';

export interface SessionSummary {
  readonly id: string;
  /** ISO time the session was created. */
  readonly createdAt?: string;
  /** The first prompt of its active transcript, on one line. */
  readonly title?: string;
  /** Prompts in its active transcript. */
  readonly turns?: number;
  readonly costUsd?: number;
  /** `live`: another process holds it. */
  readonly state: 'ready' | 'live';
}

export interface SummarizeOptions {
  readonly sessionsRoot: string;
  readonly workspace: string;
  /** The session asking (never listed). */
  readonly exclude?: string;
  /** Newest first, at most this many (default 30). */
  readonly limit?: number;
  readonly context?: Context;
}

const TITLE_CHARS = 80;

/** This project's sessions, newest first, with what the picker shows. */
export async function summarizeProjectSessions(
  options: SummarizeOptions,
): Promise<SessionSummary[]> {
  const context = options.context ?? BACKGROUND_CONTEXT;
  const store = openSessionStore(
    options.sessionsRoot,
    createNodeFileBridge(options.sessionsRoot),
  );
  const listed = (await listSessions(store, context))
    .filter(
      (entry) =>
        entry.id !== options.exclude &&
        touchesWorkspace(
          entry.meta?.workspace ?? entry.meta?.cwd,
          options.workspace,
        ),
    )
    .sort((a, b) =>
      (b.meta?.createdAt ?? '').localeCompare(a.meta?.createdAt ?? ''),
    )
    .slice(0, options.limit ?? 30);
  const summaries: SessionSummary[] = [];
  for (const { id, meta } of listed) {
    summaries.push(
      await summarizeSession(
        options.sessionsRoot,
        {
          id,
          ...(meta?.createdAt === undefined
            ? {}
            : { createdAt: meta.createdAt }),
        },
        context,
      ),
    );
  }
  return summaries;
}

/** One stored session's title, turns and cost, read without its lock. */
export async function summarizeSession(
  sessionsRoot: string,
  base: Pick<SessionSummary, 'id' | 'createdAt'>,
  context: Context,
): Promise<SessionSummary> {
  const dir = join(sessionsRoot, base.id);
  if (sessionLockIsLive(dir) !== undefined) return { ...base, state: 'live' };
  let storage: Storage;
  try {
    storage = await openReadOnlySessionStorage(sessionsRoot, base.id);
  } catch {
    return { ...base, state: 'ready' };
  }
  try {
    const prompts = entriesToTranscript(
      await readSessionEntries(storage, context),
    ).filter((item) => item.kind === 'user');
    const title = sessionTitle(prompts[0]?.text ?? '');
    const cost = totalSessionUsage(await readSessionUsage(storage, context));
    return {
      ...base,
      ...(title === undefined ? {} : { title }),
      turns: prompts.length,
      costUsd: cost.costUsd,
      // The read raced a new holder: what was read may be partial.
      state: sessionLockIsLive(dir) === undefined ? 'ready' : 'live',
    };
  } catch {
    return { ...base, state: 'ready' };
  } finally {
    await storage.close(context);
  }
}

/** A session's title: the first line of its first prompt. */
export function sessionTitle(prompt: string): string | undefined {
  const first = prompt.split('\n')[0]?.trim() ?? '';
  return first === '' ? undefined : first.slice(0, TITLE_CHARS);
}
