// Bounded baseline hashing.
//
// Baseline capture and the end-of-run sweep hash every in-scope regular file.
// Reading whole files made a 256MB artifact cost a 256MB boot spike, measured
// (file=256MB → heapDelta=256.1MB). The walk streams in
// chunks and hashes the bytes: the digest equals the one a tool journals for
// text it wrote, and two files that differ in any byte have two digests.

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeFileBridge, type FileBridge } from '../file-bridge.js';
import type { Baseline } from './baseline.js';
import { captureBaseline } from './baseline.js';
import { HASH_CHUNK_BYTES, HASH_NOTICE_BYTES, sha256Hex } from './hash.js';
import { FileJournalStore } from './store.js';
import { reconcile } from './sweep.js';

const CTX = {
  sessionId: 's-bounded',
  agentId: 'a-bounded',
  timestamp: 1_700_000_000_000,
};

const roots: string[] = [];

function tmpFile(name: string, content: string | Uint8Array): string {
  const root = mkdtempSync(join(tmpdir(), 'kubic-bounded-walk-'));
  roots.push(root);
  writeFileSync(join(root, name), content);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/** The digest of a file read whole. */
function wholeHash(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Records the largest single read the walk asks for. */
function spyReads(): {
  bridge: FileBridge;
  maxRead: number;
  totalRead: number;
} {
  const inner = createNodeFileBridge('/');
  const state = { maxRead: 0, totalRead: 0 };
  const counted = (length: number): void => {
    state.maxRead = Math.max(state.maxRead, length);
    state.totalRead += length;
  };
  const bridge: FileBridge = {
    ...inner,
    readTextFile: (path: string): string => {
      const text = inner.readTextFile(path);
      counted(Buffer.byteLength(text, 'utf8'));
      return text;
    },
    readBinaryFile: (path: string): Uint8Array => {
      const bytes = inner.readBinaryFile(path);
      counted(bytes.length);
      return bytes;
    },
    readFileRange: (path: string, start: number, end: number): Uint8Array => {
      const bytes = inner.readFileRange?.(path, start, end);
      if (bytes === undefined)
        throw new Error('node bridge must implement readFileRange');
      counted(bytes.length);
      return bytes;
    },
  };
  return {
    bridge,
    get maxRead() {
      return state.maxRead;
    },
    get totalRead() {
      return state.totalRead;
    },
  } as { bridge: FileBridge; maxRead: number; totalRead: number };
}

describe('bounded baseline hashing', () => {
  it('never reads more than one chunk of a file larger than the chunk', () => {
    const size = HASH_CHUNK_BYTES * 2 + 1;
    const root = tmpFile('big.txt', 'a'.repeat(size));
    const spy = spyReads();
    const baseline = captureBaseline(root, { bridge: spy.bridge });
    expect(Object.keys(baseline)).toEqual(['big.txt']);
    // It really read the file (not skipped)...
    expect(spy.totalRead).toBeGreaterThanOrEqual(size);
    // ...and never held more than one chunk at a time.
    expect(spy.maxRead).toBeLessThanOrEqual(HASH_CHUNK_BYTES);
  });

  it.each([
    ['a small file', 16],
    ['a file of several chunks', HASH_CHUNK_BYTES + 4096],
  ])('sees a change of bytes that are not text in %s', (_name, size) => {
    // Decoded as text, both files read the same: each byte that is not valid
    // UTF-8 becomes the one replacement character.
    const bytes = new Uint8Array(size).fill(0x61);
    bytes[8] = 0xff;
    const root = tmpFile('photo.raw', bytes);
    const before = captureBaseline(root);
    bytes[8] = 0xfe;
    writeFileSync(join(root, 'photo.raw'), bytes);
    const after = captureBaseline(root);
    expect(after['photo.raw']).not.toBe(before['photo.raw']);
    expect(after['photo.raw']).toBe(wholeHash(join(root, 'photo.raw')));

    const store = new FileJournalStore(join(root, 'sessions'));
    expect(reconcile(store, before, root, CTX)).toBe(1);
    expect(store.entries()[0]).toMatchObject({
      path: 'photo.raw',
      op: 'write',
    });
  });

  it('ships a bridge that can read a range: the bound depends on it', () => {
    // Without this the walk silently falls back to whole-file reads, which is
    // the defect — so the contract is pinned rather than assumed.
    expect(typeof createNodeFileBridge('/').readFileRange).toBe('function');
  });

  it('hashes only what was read when the file shrinks mid-hash', () => {
    // A short read must not be zero-padded and hashed as NULs
    // (`buffer.subarray(0, read)`). Simulated by a
    // bridge whose range read returns fewer bytes than requested, which is
    // what a file truncated between the size probe and the read produces.
    const root = tmpFile('shrinks.bin', 'a'.repeat(HASH_CHUNK_BYTES * 2));
    const inner = createNodeFileBridge('/');
    const bridge: FileBridge = {
      ...inner,
      readFileRange: (path: string, start: number, end: number): Uint8Array => {
        const bytes = inner.readFileRange?.(path, start, end);
        if (bytes === undefined) throw new Error('need a range read');
        // The first window comes back half-length, as if the file shrank
        // between the size probe and the read.
        return start === 0
          ? bytes.subarray(0, Math.floor(bytes.length / 2))
          : bytes;
      },
    };
    const baseline = captureBaseline(root, { bridge });
    // The digest must equal hashing exactly the bytes that came back (half
    // the first window, then the whole second one), never a zero-padded window.
    expect(baseline['shrinks.bin']).toBe(
      sha256Hex('a'.repeat(HASH_CHUNK_BYTES / 2 + HASH_CHUNK_BYTES)),
    );
  });

  it('names a very large file instead of hashing it silently', () => {
    // A sparse file (4 GiB apparent, 0 real blocks) costs its apparent size in boot I/O.
    // Memory stays bounded, and the walk reports that cost. The notice keys off the size the
    // bridge's listing reports, so a double reports an apparent size above the
    // threshold for a tiny real file: the walk still streams it through range
    // reads, without the test paying ~256 MiB of zero-hashing.
    const root = tmpFile('sparse.bin', 'tiny-real-content\n');
    const inner = createNodeFileBridge('/');
    const realSize = Buffer.byteLength('tiny-real-content\n');
    const apparent: FileBridge = {
      ...inner,
      listDir: (path: string) =>
        inner
          .listDir(path)
          .map((info) =>
            info.name === 'sparse.bin'
              ? { ...info, size: HASH_NOTICE_BYTES + 1 }
              : info,
          ),
      readFileRange: (path: string, start: number, end: number) =>
        start >= realSize
          ? new Uint8Array(0)
          : (inner.readFileRange?.(path, start, end) ?? new Uint8Array(0)),
    };
    const notices: string[] = [];
    const baseline = captureBaseline(root, {
      bridge: apparent,
      onNotice: (detail) => notices.push(detail),
    });
    // Hashed anyway (a skipped file would hide real changes)...
    expect(baseline['sparse.bin']).toBe(wholeHash(join(root, 'sparse.bin')));
    // ...and named exactly once, with its apparent size.
    expect(notices).toEqual([
      `hashing a very large file: sparse.bin (${HASH_NOTICE_BYTES + 1} bytes) — boot reads its full apparent size`,
    ]);
  });

  it('stays quiet for ordinary files', () => {
    // The notice must be a real signal, not boot noise.
    const root = tmpFile('small.txt', 'hello\n');
    const notices: string[] = [];
    captureBaseline(root, { onNotice: (detail) => notices.push(detail) });
    expect(notices).toEqual([]);
  });

  it('reports rather than silently reverting when a bridge cannot read ranges', () => {
    // A partial bridge must not quietly restore whole-file reads: the fallback is
    // announced through the notice hook.
    const root = tmpFile('big.txt', 'a'.repeat(HASH_CHUNK_BYTES * 2));
    const inner = createNodeFileBridge('/');
    const noRange: FileBridge = {
      ...inner,
      readFileRange: undefined,
    };
    const notices: string[] = [];
    const baseline = captureBaseline(root, {
      bridge: noRange,
      onNotice: (detail) => notices.push(detail),
    });
    // Still correct — just unbounded and now visible.
    expect(baseline['big.txt']).toBe(wholeHash(join(root, 'big.txt')));
    expect(notices.length).toBe(1);
    expect(notices[0]).toMatch(/bounded hashing unavailable/);
    expect(notices[0]).toContain('big.txt');
  });

  it('routes the after-content read through the same bridge as the hash', () => {
    // The hash honours options.bridge, and reconcile's after-read must use the
    // same bridge, or an injected double sees only half the walk. One bridge
    // serves the whole reconcile.
    const root = tmpFile('changed.txt', 'before\n');
    const inner = createNodeFileBridge('/');
    const reads: string[] = [];
    const spy: FileBridge = {
      ...inner,
      readFileRange: (path: string, start: number, end: number) => {
        reads.push(path);
        return inner.readFileRange?.(path, start, end) ?? new Uint8Array();
      },
    };
    const store = new FileJournalStore(join(root, 'sessions'));
    // The file changes, so the sweep must read its after-content.
    writeFileSync(join(root, 'changed.txt'), 'after\n');
    const added = reconcile(
      store,
      { 'changed.txt': sha256Hex('before\n') },
      root,
      CTX,
      { bridge: spy },
    );
    expect(added).toBe(1);
    expect(reads.some((path) => path.endsWith('changed.txt'))).toBe(true);
  });

  it('appends nothing for a file whose digest is the one of its text', () => {
    // A tool journals the digest of the text it wrote; the walk must agree,
    // also with a byte order mark and with a character on a chunk boundary.
    const text = `\uFEFF${'é'.repeat(HASH_CHUNK_BYTES)}`;
    const root = tmpFile('notes.txt', text);
    const store = new FileJournalStore(join(root, 'sessions'));
    const planted: Baseline = { 'notes.txt': sha256Hex(text) };
    expect(reconcile(store, planted, root, CTX)).toBe(0);
    expect(store.entries()).toHaveLength(0);
  });
});
