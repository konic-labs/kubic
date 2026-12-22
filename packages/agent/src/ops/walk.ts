// Recursive walk over the FileSystem seam.
// Shared by find and grep. Lazy: an entry is yielded as it is met, so a
// caller filters and stops without the whole tree in memory. Depth-capped so
// hostile trees terminate, and symlink-aware: links are never followed, so a
// loop cannot return the same file under every route. The end names each cap
// that cut the walk, so callers surface partial results honestly.
// The ROOT is read as given — the caller named it, and a symlinked root (a
// /tmp path, a linked checkout) must still walk — while every link BELOW it
// is skipped, file or directory, so results never repeat content under a
// second route. A root that is a file is its own one entry.
//
// The walk skips `.git` unconditionally and applies the default
// ignore set plus every `.gitignore` on the way down, so a repo-root search
// spends its budget on the repository, not on VCS internals and dependency
// trees. A root below the workspace keeps the rules above it. Rules are
// matched against the path from the workspace root, which also scopes a
// nested `.gitignore` to its own subtree (the stack frame carries the rules;
// a sibling never sees them).

import type { FileSystem, StatInfo } from '@kubic/exec/env';
import {
  type IgnoreRule,
  isIgnored,
  parseIgnoreFile,
} from '@kubic/exec/ignore';
import { notFound } from './links.js';
import { type OpContext, OpError } from './types.js';

export const WALK_MAX_DEPTH = 100;
export const WALK_MAX_ENTRIES = 100_000;

// Default ignore set, a gitignore fragment: dependency trees are
// never part of a repo-wide search. Root and nested `.gitignore` files can
// still negate an entry (last match wins), exactly as git lets a closer file
// override a broader one.
const WALK_DEFAULT_IGNORES = 'node_modules/\n';

export interface WalkEntry {
  path: string;
  isDirectory: boolean;
  /** False for a FIFO, socket or device, which the walk lists too. */
  isFile: boolean;
  size: number;
}

/** What cut the walk: the directory whose listing the entry cap interrupted,
 * and the first one whose children the depth cap pruned. */
export interface WalkEnd {
  capAt?: string;
  depthAt?: string;
}

/** The model-readable line for a walk a cap cut; undefined for a whole one. */
export function walkNotice(end: WalkEnd): string | undefined {
  if (end.capAt !== undefined) return walkCapNotice(end.capAt);
  if (end.depthAt !== undefined) return walkDepthNotice(end.depthAt);
  return undefined;
}

/** Model-readable cap line for a result that stopped at the walk bound. */
function walkCapNotice(capAt: string): string {
  return `walk entry cap ${WALK_MAX_ENTRIES} reached while listing ${capAt}; results may be incomplete`;
}

/** Model-readable line for a result pruned by the depth bound. */
function walkDepthNotice(depthAt: string): string {
  return `walk depth cap ${WALK_MAX_DEPTH} reached at ${depthAt}; results may be incomplete`;
}

function joinPath(root: string, name: string): string {
  if (root === '.' || root === '') return name;
  let end = root.length;
  while (root[end - 1] === '/') end -= 1;
  return `${root.slice(0, end)}/${name}`;
}

// `lstat` when the seam has it, so symlinks are visible; `stat` otherwise
// (test doubles, and seams that predate the method). Undefined = the entry
// vanished between listing and stat — skip it.
function statEntry(
  fs: FileSystem,
  path: string,
): (StatInfo & { isSymbolicLink?: boolean }) | undefined {
  try {
    return fs.lstat ? fs.lstat(path) : fs.stat(path);
  } catch {
    return undefined;
  }
}

// The root is followed when it is a link: the caller named it.
function statRoot(fs: FileSystem, root: string): StatInfo | undefined {
  try {
    return fs.stat(root);
  } catch {
    return undefined;
  }
}

interface WalkFrame {
  path: string;
  // The path ignore rules are matched against.
  rel: string;
  depth: number;
  rules: IgnoreRule[];
}

// Child rules are appended AFTER the parent's: `isIgnored` is last-match-wins,
// so a nested negation overrides a broader ignore — the ordering git uses. An
// unreadable `.gitignore` (chmod 000, a permission-denied mount) keeps the
// parent's rules: the documented widening, never a throw.
function withRulesOf(
  fs: FileSystem,
  dir: string,
  rules: IgnoreRule[],
): IgnoreRule[] {
  try {
    const own = parseIgnoreFile(fs.readFile(joinPath(dir, '.gitignore')));
    return [...rules, ...own];
  } catch {
    return rules;
  }
}

// The frame of the root. A root below the workspace is under the rules of the
// directories above it — unless they ignore the root itself: the caller named
// it, so it is searched with the default rules alone.
function rootFrame(fs: FileSystem, root: string): WalkFrame {
  const defaults = parseIgnoreFile(WALK_DEFAULT_IGNORES);
  const plain = { path: root, rel: '', depth: 0, rules: defaults };
  const parts = root.split('/').filter((part) => part !== '' && part !== '.');
  if (root.startsWith('/') || parts.length === 0 || parts.includes('..')) {
    return plain;
  }
  let rules = defaults;
  for (let i = 0; i < parts.length; i += 1) {
    rules = withRulesOf(fs, parts.slice(0, i).join('/'), rules);
    if (isIgnored(rules, parts.slice(0, i + 1).join('/'), true)) return plain;
  }
  return { path: root, rel: parts.join('/'), depth: 0, rules };
}

function* walkTree(
  fs: FileSystem,
  root: string,
  maxEntries: number = WALK_MAX_ENTRIES,
): Generator<WalkEntry, WalkEnd> {
  const end: WalkEnd = {};
  const top = root === '.' || root === '' ? undefined : statRoot(fs, root);
  if (top !== undefined && !top.isDirectory) {
    yield {
      path: root,
      isDirectory: false,
      isFile: top.isFile,
      size: top.size,
    };
    return end;
  }
  let count = 0;
  const stack: WalkFrame[] = [rootFrame(fs, root)];
  while (stack.length > 0) {
    const current = stack.pop() as WalkFrame;
    if (current.depth > WALK_MAX_DEPTH) {
      // Prune the subtree and remember where: the result must say the walk
      // was incomplete instead of looking like an empty directory.
      end.depthAt ??= current.path;
      continue;
    }
    let names: string[];
    try {
      names = fs.listDir(current.path);
    } catch {
      continue;
    }
    // Code-unit order, so a result is the same on every filesystem.
    names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    // The array lives on this frame and is dropped when the frame pops, so
    // siblings never see each other's rules.
    const localRules = names.includes('.gitignore')
      ? withRulesOf(fs, current.path, current.rules)
      : current.rules;
    const below: WalkFrame[] = [];
    for (const name of names) {
      if (count >= maxEntries) {
        end.capAt = current.path;
        return end;
      }
      // VCS internals are never repo content, and a `.gitignore` can never
      // un-ignore them: the skip is ahead of the matcher.
      if (name === '.git') continue;
      const full = joinPath(current.path, name);
      const rel = current.rel === '' ? name : `${current.rel}/${name}`;
      const st = statEntry(fs, full);
      if (st === undefined) continue;
      // Never follow a link: a directory link is a second route to a subtree
      // already walked (loops included), and a dangling link has no target
      // to classify. Skipping before the ignore check keeps the rule order
      // irrelevant for links, as it is for `.git`.
      if (st.isSymbolicLink === true) continue;
      if (isIgnored(localRules, rel, st.isDirectory)) continue;
      count += 1;
      yield {
        path: full,
        isDirectory: st.isDirectory,
        isFile: st.isFile,
        size: st.size,
      };
      if (st.isDirectory) {
        below.push({
          path: full,
          rel,
          depth: current.depth + 1,
          rules: localRules,
        });
      }
    }
    // The stack pops from its end, so the first directory goes on last.
    stack.push(...below.reverse());
  }
  return end;
}

/** Every entry of the walk at once, for a caller that needs the whole list. */
export function walkFiles(
  fs: FileSystem,
  root: string,
  maxEntries: number = WALK_MAX_ENTRIES,
): { entries: WalkEntry[]; end: WalkEnd } {
  const entries: WalkEntry[] = [];
  const walk = walkTree(fs, root, maxEntries);
  for (;;) {
    const next = walk.next();
    if (next.done === true) return { entries, end: next.value };
    entries.push(next.value);
  }
}

// How long a search holds the thread before the event loop gets a turn: the
// terminal keeps drawing and a cancel key is read while a large tree is
// searched.
const SLICE_MS = 8;

/**
 * The walk of a find or grep call: refuses a root that does not exist, hands
 * each entry to `visit` (false stops the walk), and lets the event loop run
 * between slices. An aborted turn ends it there.
 */
export async function searchTree(
  op: 'find' | 'grep',
  root: string,
  ctx: OpContext,
  visit: (entry: WalkEntry) => boolean,
): Promise<WalkEnd> {
  const { fs } = ctx.env;
  if (root !== '.' && statRoot(fs, root) === undefined) {
    throw notFound(ctx, op, 'file or directory', root);
  }
  const walk = walkTree(fs, root);
  let sliceEnds = performance.now() + SLICE_MS;
  for (;;) {
    const next = walk.next();
    if (next.done === true) return next.value;
    if (!visit(next.value)) return {};
    if (performance.now() < sliceEnds) continue;
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (ctx.signal?.aborted === true) {
      throw new OpError('tool_failed', `${op} aborted`);
    }
    sliceEnds = performance.now() + SLICE_MS;
  }
}
