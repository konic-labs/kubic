import { createHash } from 'node:crypto';
import type { FileBridge } from '../file-bridge.js';

// Chunk size for streamed hashing: peak memory is one chunk, never
// the file size. A file at or under this is read in a single call.
export const HASH_CHUNK_BYTES = 4 * 1024 * 1024;
// Above this apparent size the walk NAMES the file rather than hashing it in
// silence. The posture is
// deliberately "hashed streaming anyway, but reported": skipping the file
// would make a change to it invisible to the journal — the one thing a change
// journal must never do — while a sparse or genuinely huge file costs its
// apparent size in boot I/O (measured: a 4 GiB-apparent sparse file streamed
// ~4 GiB of zeros in 8475ms, memory bounded). Naming it is what turns
// unbounded work into a visible cost instead of a silent one.
export const HASH_NOTICE_BYTES = 256 * 1024 * 1024;

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * The sha256 of raw bytes: what the walk hashes, and what the
 * undo record keeps for a pre-image that cannot be stored as text.
 */
export function sha256HexOfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The sha256 of a file's bytes, with at most one chunk of it in memory. For a
 * text file that is `sha256Hex` of its text, so the walk agrees with the
 * digest a tool journaled for what it wrote.
 *
 * A bridge without `readFileRange` falls back to the whole-file read: correct,
 * unbounded, and reachable only from a test double (the node bridge implements
 * it, so every production walk is bounded).
 */
export function sha256HexOfFile(
  bridge: FileBridge,
  path: string,
  size: number,
  onUnbounded?: (detail: string) => void,
): string {
  const readRange = bridge.readFileRange?.bind(bridge);
  if (readRange === undefined) {
    // A silent fallback is not allowed. Every production bridge
    // supplies the method, so this is a partial double or a future adapter —
    // but an unlogged revert to whole-file reads cannot be detected in the
    // field, so it is reported through the caller's receipt hook.
    onUnbounded?.(
      `bounded hashing unavailable for ${path} (${size} bytes): the file bridge does not implement readFileRange — reading it whole`,
    );
    return sha256HexOfBytes(bridge.readBinaryFile(path));
  }
  if (size <= HASH_CHUNK_BYTES) {
    return sha256HexOfBytes(bridge.readBinaryFile(path));
  }
  const hash = createHash('sha256');
  for (let offset = 0; offset < size; offset += HASH_CHUNK_BYTES) {
    hash.update(
      readRange(path, offset, Math.min(offset + HASH_CHUNK_BYTES, size)),
    );
  }
  return hash.digest('hex');
}
