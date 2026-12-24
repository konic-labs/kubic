// Prompt image attachments (Image, Images).
// Pure: the placeholder text and the two render paths; the checks of an image
// are `@kubic/core/images`. The composition root owns the file read and the
// capability refusal; nothing here touches the filesystem or the network.
//
// Rendering follows the terminal: where Pi's capability probe found a kitty
// or iTerm2 image protocol, the pi-tui `Image` component emits the real
// protocol sequence; everywhere else one text placeholder row names the file
// and its size, so an attachment is never invisible.

import {
  formatImageBytes,
  IMAGE_MAX_BYTES,
  IMAGE_MIME_TYPES,
} from '@kubic/core/images';
import type { LaneImagePart } from '@kubic/core/presentation';
import type { TuiTheme } from './theme.js';
import type { Component } from './tui-boundary.js';
import { getCapabilities, Image, truncateToWidth } from './tui-boundary.js';

// One validated image ready to attach to a prompt. Structurally a
// `LaneImagePart` (core) with the display fields always present.
export interface AttachmentImage extends LaneImagePart {
  readonly filename: string;
  readonly mimeType: string;
  /** Decoded size in bytes, printed by the placeholder. */
  readonly bytes: number;
  /** base64 payload, no `data:` prefix, exactly as Pi's ImageContent wants it. */
  readonly data: string;
}

// The one-row fallback on a terminal without an image protocol. Kept in one
// place so the transcript and the pending echo agree.
/** @internal */
export function attachmentPlaceholder(image: {
  filename?: string;
  mimeType: string;
  bytes?: number;
}): string {
  // The name when the attachment was just made; the MIME type for a part read
  // back from the lane (the committed entry stores no name review), so the row
  // is never a bare size.
  const label =
    image.filename !== undefined && image.filename !== ''
      ? image.filename
      : image.mimeType;
  const parts = [label];
  if (image.bytes !== undefined) parts.push(formatImageBytes(image.bytes));
  return `[image: ${parts.join(' ')}]`;
}

// Whether Pi found an image protocol on this terminal. `Image` consults the
// same probe, but Kubic's placeholder is its own row, so the decision is
// explicit here.
function imageTerminalSupported(): boolean {
  const protocol = getCapabilities().images;
  return protocol === 'kitty' || protocol === 'iterm2';
}

// One attachment as a renderable component: the real image on a supported
// terminal, one placeholder row otherwise. Callers hold the returned
// component (the kitty path allocates an image id that must be reused).
export function createAttachmentComponent(
  image: LaneImagePart,
  theme: TuiTheme,
): Component {
  if (imageTerminalSupported()) {
    return new Image(
      image.data,
      image.mimeType,
      { fallbackColor: theme.muted },
      image.filename === undefined ? {} : { filename: image.filename },
    );
  }
  return {
    render: (width: number): string[] => [
      truncateToWidth(
        theme.muted(attachmentPlaceholder(image)),
        Math.max(1, width),
      ),
    ],
    invalidate: (): void => {},
  };
}

// A structural `LaneImagePart` from a lane entry content part, or undefined
// when it is not one Kubic may render. The MIME type must be one Kubic
// accepts and the payload must be base64, so a hand-written or tampered
// entry can never drive the terminal's image protocol with arbitrary bytes.
export function imagePartOf(part: unknown): LaneImagePart | undefined {
  if (typeof part !== 'object' || part === null) return undefined;
  const candidate = part as Record<string, unknown>;
  if (candidate.type !== 'image') return undefined;
  const { data, mimeType } = candidate;
  if (typeof data !== 'string' || typeof mimeType !== 'string') {
    return undefined;
  }
  if (!(IMAGE_MIME_TYPES as readonly string[]).includes(mimeType)) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  const bytes =
    typeof candidate.bytes === 'number' && candidate.bytes >= 0
      ? candidate.bytes
      : decodeBase64Length(data);
  return {
    data,
    mimeType,
    ...(typeof candidate.filename === 'string' && candidate.filename !== ''
      ? { filename: candidate.filename }
      : {}),
    bytes,
  };
}

// The decoded byte length of a validated base64 payload, without decoding
// it again: 3 bytes per 4 characters, minus the padding.
function decodeBase64Length(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

// iTerm2's inline-image sequence (OSC 1337 `File=`), the one paste form a
// terminal image-capable clipboard sends. The sequence may arrive embedded in
// a larger paste, so it is scanned for, not prefix-matched; `name` is the
// base64-encoded filename.
const INLINE_IMAGE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the OSC/BEL/ST framing is the point
  /\u001b\]1337;File=([^:]*?):([A-Za-z0-9+/=\s]+?)(?:\u0007|\u001b\\)/;

/** @internal */
export interface PastedImage {
  readonly filename: string;
  /** base64 payload, undecoded. */
  readonly base64: string;
}

/** @internal */
export function parseInlineImageSequence(
  data: string,
): PastedImage | undefined {
  const match = INLINE_IMAGE.exec(data);
  if (match === null) return undefined;
  const params = match[1] ?? '';
  const encodedName = /(?:^|;)name=([^;]*)/.exec(params)?.[1];
  let filename = 'pasted-image';
  if (encodedName !== undefined && encodedName !== '') {
    try {
      filename = Buffer.from(encodedName, 'base64').toString('utf8');
    } catch {
      // A malformed name keeps the default label; the bytes still count.
    }
  }
  return { filename, base64: (match[2] ?? '').replace(/\s+/g, '') };
}

/** The opening of the iTerm2 inline-image sequence, matched at the tail. */
const INLINE_IMAGE_PREFIX = '\u001b]1337;File=';

// The most characters a sequence can hold before its payload would not
// fit under IMAGE_MAX_BYTES: base64's 4/3 expansion plus framing slack. A
// partial sequence beyond this is dropped rather than buffered.
/** @internal */
export const INLINE_IMAGE_MAX_CHARS =
  Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 1024;

export type InlineImageChunk =
  | { readonly kind: 'none' }
  | { readonly kind: 'image'; readonly image: PastedImage }
  | {
      readonly kind: 'pending';
      /** Text before the unterminated sequence — route it normally. */
      readonly head: string;
      /** The partial sequence, to prepend to the next chunk. */
      readonly buffer: string;
    }
  | {
      // Past the cap the payload can never be accepted, so it is dropped
      // instead of buffered — but never silently (the operator pasted
      // something, and a no-op reads as a broken terminal).
      readonly kind: 'too-large';
      readonly head: string;
    };

// One listener call's worth of terminal input. A real paste of a large image
// arrives in chunks (the pty splits it, and pi-tui's StdinBuffer flushes a
// partial OSC after 50 ms), so an unterminated sequence is held for the next
// call instead of being typed into the draft as raw escape + base64 — the
// defect this function exists to prevent. `buffer` is the
// previous call's pending tail; a chunk with no sequence at all (ordinary
// typing, a key press) is left to the normal input path.
//
// The tail of a chunk may end inside the 12-character prefix itself (a pty
// split there is as likely as any other byte), so a trailing partial prefix
// is held too: without that, the rest of the sequence has no prefix to match
// and the whole thing would be typed.
export function scanInlineImageChunk(
  buffer: string,
  chunk: string,
): InlineImageChunk {
  const combined = buffer + chunk;
  const image = parseInlineImageSequence(combined);
  if (image !== undefined) return { kind: 'image', image };
  const start = combined.lastIndexOf(INLINE_IMAGE_PREFIX);
  if (start === -1) {
    const held = trailingPrefixLength(combined);
    if (held === 0) return { kind: 'none' };
    return {
      kind: 'pending',
      head: combined.slice(0, combined.length - held),
      buffer: combined.slice(combined.length - held),
    };
  }
  const head = combined.slice(0, start);
  const tail = combined.slice(start);
  if (tail.length > INLINE_IMAGE_MAX_CHARS) {
    // Past the cap the payload can never be accepted: drop it (keeping the
    // text that preceded it) rather than grow the buffer without bound.
    return { kind: 'too-large', head };
  }
  return { kind: 'pending', head, buffer: tail };
}

// The length of the longest suffix of `text` that is a proper prefix of the
// inline-image opener (`'\u001b]1337;File='.length - 1` at most), or 0 when
// nothing should be held.
//
// A LONE trailing `ESC` is deliberately not held: the terminal sends exactly
// that byte for the Esc key, so holding it would swallow a quit (and every
// other Esc binding) until the idle window expired — the state machine would
// be trading one silent swallow for another. The opener's first two bytes
// (`ESC ]`) are the OSC introducer, which no key produces, so holding from
// two bytes up is safe. A paste split exactly between `ESC` and `]` is a
// stated miss: the Esc is delivered as a key.
function trailingPrefixLength(text: string): number {
  const max = Math.min(text.length, INLINE_IMAGE_PREFIX.length - 1);
  for (let length = max; length >= 2; length -= 1) {
    if (text.endsWith(INLINE_IMAGE_PREFIX.slice(0, length))) return length;
  }
  return 0;
}

// Where an inline-image payload ends, in `text`: the index just past the
// first BEL (`\u0007`) or ST (`\u001b\\`) terminator, or `undefined` when the
// payload is still arriving. Used while DISCARDING a sequence that was over
// the cap: the remaining chunks hold pure payload, so they are consumed
// until the terminator instead of being typed into the draft.
export function inlineImageTerminatorEnd(text: string): number | undefined {
  const bel = text.indexOf('\u0007');
  const st = text.indexOf('\u001b\\');
  if (bel === -1 && st === -1) return undefined;
  if (bel === -1) return st + 2;
  if (st === -1) return bel + 1;
  return bel < st ? bel + 1 : st + 2;
}
