// How full the session's context is and what the session has cost, for the
// editor. Both are read from the session itself, so a resumed one starts where
// it stopped and the cost is the one `kubic cost` prints.
import type { UsageUpdate } from '@agentclientprotocol/sdk';
import { parseModelFlag } from '@kubic/agent/model-select';
import { ContextMeter } from '../session/context-meter.js';
import type { LiveSession } from '../session/live-types.js';

export function usageMeter(
  live: LiveSession,
  send: (usage: UsageUpdate) => void,
): ContextMeter<UsageUpdate> {
  let told = '';
  return new ContextMeter<UsageUpdate>({
    read: () => usageOf(live),
    apply: (usage) => {
      const next = JSON.stringify(usage);
      if (next === told) return;
      told = next;
      send(usage);
    },
  });
}

async function usageOf(live: LiveSession): Promise<UsageUpdate | undefined> {
  const lane = live.loop;
  if (lane?.contextTokens === undefined || lane.model === undefined) {
    return undefined;
  }
  const { provider, id } = parseModelFlag(await lane.model(lane.context));
  // Without a known window there is nothing to measure against.
  const size = lane.contextLimits?.(provider, id).contextWindow;
  if (size === undefined) return undefined;
  const [used, costUsd] = await Promise.all([
    lane.contextTokens(lane.context),
    live.costUsd?.(),
  ]);
  return {
    used,
    size,
    // Nothing spent yet, or a model without a price: no cost to claim.
    ...(costUsd === undefined || costUsd === 0
      ? {}
      : { cost: { amount: costUsd, currency: 'USD' } }),
  };
}
