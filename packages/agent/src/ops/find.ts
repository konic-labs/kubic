// Find operation.
// Recursive walk over the seam with name/type filters and a result cap. replay:"safe" — searching has no side effects.

import { refuseLinkEscape } from './links.js';
import { pathMatcher } from './path-matcher.js';
import type { OpContext, Operation, ToolInvocation } from './types.js';
import { OpError } from './types.js';
import {
  searchTree,
  WALK_MAX_DEPTH,
  WALK_MAX_ENTRIES,
  walkNotice,
} from './walk.js';

export const FIND_DEFAULT_MAX = 100;

export interface FindArgs {
  root?: string;
  nameContains?: string;
  type?: 'file' | 'dir';
  maxResults?: number;
}

export interface FindResult {
  root: string;
  paths: string[];
  truncated: boolean;
  /** Names the cap that stopped the listing, or the filter nothing passed. */
  notice?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateFindArgs(raw: unknown): FindArgs {
  if (!isRecord(raw))
    throw new OpError('invalid_args', 'find args must be an object');
  for (const key of Object.keys(raw)) {
    if (
      key !== 'root' &&
      key !== 'nameContains' &&
      key !== 'type' &&
      key !== 'maxResults'
    ) {
      throw new OpError(
        'invalid_args',
        `find: unknown argument "${key}" (strict sampling)`,
      );
    }
  }
  if (
    raw.root !== undefined &&
    (typeof raw.root !== 'string' || raw.root.length === 0)
  ) {
    throw new OpError('invalid_args', 'find: root must be a non-empty string');
  }
  if (raw.nameContains !== undefined && typeof raw.nameContains !== 'string') {
    throw new OpError('invalid_args', 'find: nameContains must be a string');
  }
  if (raw.type !== undefined && raw.type !== 'file' && raw.type !== 'dir') {
    throw new OpError('invalid_args', 'find: type must be "file" or "dir"');
  }
  if (
    raw.maxResults !== undefined &&
    (!Number.isInteger(raw.maxResults) || (raw.maxResults as number) < 1)
  ) {
    throw new OpError(
      'invalid_args',
      'find: maxResults must be a positive integer',
    );
  }
  return {
    root: raw.root as string | undefined,
    nameContains: raw.nameContains as string | undefined,
    type: raw.type as 'file' | 'dir' | undefined,
    maxResults: raw.maxResults as number | undefined,
  };
}

export const findOperation: Operation<FindArgs, FindResult> = {
  name: 'find',
  // Walk rules and caps, stated so a skipped or cut listing is
  // never mistaken for "nothing there".
  description: `Find files and directories recursively under root (default "."), filtered by nameContains (a substring such as "config", or a glob such as "*.test.ts" or "src/**/*.ts") and type ("file" or "dir"). root may also name one file. Returns at most maxResults entries (default 100) and says when the list was cut. The walk skips .git, node_modules and paths a .gitignore excludes, and never follows or lists symlinks; it visits at most ${WALK_MAX_ENTRIES} entries and ${WALK_MAX_DEPTH} directory levels, and the result's notice names the cap that stopped it.`,
  replay: 'safe',
  validateArgs: validateFindArgs,
  execute: async (_inv: ToolInvocation, args: FindArgs, ctx: OpContext) => {
    const root = args.root ?? '.';
    refuseLinkEscape(ctx, 'find', root);
    const max = args.maxResults ?? FIND_DEFAULT_MAX;
    const wanted = args.nameContains
      ? pathMatcher(args.nameContains, 'name')
      : undefined;
    const paths: string[] = [];
    let overCap = false;
    const end = await searchTree('find', root, ctx, (entry) => {
      if (args.type === 'file' && entry.isDirectory) return true;
      if (args.type === 'dir' && !entry.isDirectory) return true;
      if (wanted !== undefined && !wanted(entry.path)) return true;
      overCap = paths.length >= max;
      if (!overCap) paths.push(entry.path);
      return !overCap;
    });
    const cut = overCap
      ? `result cap ${max} reached (maxResults); results may be incomplete`
      : walkNotice(end);
    const truncated = cut !== undefined;
    const notice =
      cut ??
      (paths.length === 0 && wanted !== undefined
        ? `nothing under ${root} matches nameContains "${args.nameContains}"`
        : undefined);
    return { root, paths, truncated, notice };
  },
};
