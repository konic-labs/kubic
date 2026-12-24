// The `[policy]` spend caps a process is held to, shared by every command that
// runs the model.

import type { SpendCaps } from '@kubic/host/config';
import { SpendWatch, spentToday } from '@kubic/host/cost';
import { defaultSessionsRoot } from '@kubic/host/sessions';

/**
 * The watch over `caps`; undefined when none is set. The day's spend is read
 * only when a daily cap needs it.
 */
export async function openSpendWatch(
  caps: SpendCaps | undefined,
  sessionsRoot?: string,
): Promise<SpendWatch | undefined> {
  if (
    caps === undefined ||
    (caps.run === undefined && caps.daily === undefined)
  ) {
    return undefined;
  }
  const today =
    caps.daily === undefined
      ? 0
      : await spentToday(sessionsRoot ?? defaultSessionsRoot());
  return new SpendWatch(caps, today);
}
