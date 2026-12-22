// What `kubic update` says about the model lists it fetched.

import { nextActions } from '@kubic/core/cli/kit';
import type { CliTheme } from '@kubic/core/cli/theme';
import type { RefreshedList } from '../models/index.js';

const SHOWN = 4;

// `a, b, c, d and 3 more`.
function some(ids: readonly string[]): string {
  const more = ids.length - SHOWN;
  return more <= 0
    ? ids.join(', ')
    : `${ids.slice(0, SHOWN).join(', ')} and ${more} more`;
}

/** Prints the outcome for each provider; false when a list was not fetched. */
export function reportModelLists(
  lists: readonly RefreshedList[],
  io: {
    readonly out: (line: string) => void;
    readonly warn: (line: string) => void;
    readonly theme: CliTheme;
  },
): boolean {
  if (lists.length === 0) {
    io.out('no model lists to fetch: no provider is set up');
    io.out(nextActions(io.theme, [['set one up', 'kubic setup']]));
    return true;
  }
  const same: string[] = [];
  // Providers by what went wrong: a machine without a connection says it once.
  const failed = new Map<string, string[]>();
  for (const list of lists) {
    if ('failed' in list) {
      failed.set(list.failed, [
        ...(failed.get(list.failed) ?? []),
        list.provider,
      ]);
    } else if (list.added.length === 0) {
      same.push(list.provider);
    } else {
      const { length } = list.added;
      io.out(
        `${list.provider}: ${length} new model${length === 1 ? '' : 's'}, ${some(list.added)}`,
      );
    }
  }
  if (same.length > 0) io.out(`no new models: ${same.join(', ')}`);
  for (const [why, providers] of failed) {
    io.warn(
      `the model list was not updated for ${providers.join(', ')}: ${why}`,
    );
  }
  return failed.size === 0;
}
