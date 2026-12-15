import {
  attachSession,
  createSession,
  forkSession,
  laneConversationIdOf,
  openSessionStore,
  type SessionHandle,
} from '@kubic/agent/lane/session-store';
import {
  AssistantEntry,
  BACKGROUND_CONTEXT,
  createModels,
  createRegistry,
  fauxAssistantMessage,
  fauxProvider,
  Harness,
} from '@kubic/agent/pi-boundary';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { loadSessionCostRows } from './index.js';
import { spentToday } from './spend.js';

async function storeResponse(
  session: SessionHandle,
  timestamp: number,
  usd: number,
): Promise<number> {
  const models = createModels();
  models.setProvider(fauxProvider().provider);
  const harness = await Harness.open(
    session.adopt(),
    { models, registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  try {
    const conversation =
      session.meta.conversation === undefined
        ? await harness.root(BACKGROUND_CONTEXT, {
            agent: { model: { provider: 'faux', modelId: 'faux-1' } },
          })
        : await harness.conversation(
            laneConversationIdOf(session.meta),
            BACKGROUND_CONTEXT,
          );
    if (conversation === undefined)
      throw new Error('missing fork conversation');
    const response = fauxAssistantMessage('response', { timestamp });
    const entry = await harness.commit(
      (tx) =>
        tx.appendEntry(AssistantEntry, conversation.id, {
          model: [
            {
              ...response,
              usage: {
                ...response.usage,
                cost: { ...response.usage.cost, total: usd },
              },
            },
          ],
        }),
      BACKGROUND_CONTEXT,
    );
    return Number(entry.id);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
    await session.release(BACKGROUND_CONTEXT);
  }
}

describe('forked session usage', () => {
  it.each([false, true])(
    'charges only the work done after a fork (tree=%s)',
    async (tree) => {
      const root = tempDir('kubic-fork-cost-');
      const store = openSessionStore(root, createNodeFileBridge(root));
      const now = Date.now();
      const source = await createSession(
        store,
        { cwd: '/w' },
        BACKGROUND_CONTEXT,
      );
      const at = await storeResponse(source, now, 0.25);
      await storeResponse(
        await attachSession(store, source.id, BACKGROUND_CONTEXT),
        now,
        0.125,
      );
      const fork = await forkSession(
        store,
        source.id,
        tree ? { tree } : { at },
        BACKGROUND_CONTEXT,
      );

      expect(
        await loadSessionCostRows(root, fork.id, { by: 'request' }),
      ).toEqual([]);
      expect(await loadSessionCostRows(root, fork.id, { by: 'day' })).toEqual(
        [],
      );
      expect(await spentToday(root, now)).toBe(0.375);

      await storeResponse(
        await attachSession(store, fork.id, BACKGROUND_CONTEXT),
        now,
        0.5,
      );
      const requests = await loadSessionCostRows(root, fork.id, {
        by: 'request',
      });
      expect(requests.map((row) => row.costUsd)).toEqual([0.5]);
      const days = await loadSessionCostRows(root, fork.id, { by: 'day' });
      expect(days.map((row) => row.costUsd)).toEqual([0.5]);
      expect(await spentToday(root, now)).toBe(0.875);
    },
  );
});
