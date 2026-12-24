// The images a prompt may carry: which kinds, how large, and the refusal of
// any other. Pure checks over bytes the caller read, shared by every front end
// that takes one.

// The MIME types Kubic accepts (png/jpeg/webp/gif). Anything else is
// refused before it can reach a provider.
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

/** @internal */
export type SupportedImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

// The largest image Kubic attaches (decoded bytes). The providers' own
// request limits sit below this, so the cap is a courtesy to the operator,
// not a policy: it catches a wrong paste before a turn is spent.
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const MEBIBYTE = 1024 * 1024;
const KIBIBYTE = 1024;

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

// Magic-byte sniffing, not the extension: a mislabelled file must not be
// sent as an image the provider then rejects mid-turn.
/** @internal */
export function detectImageMime(
  bytes: Uint8Array,
): SupportedImageMimeType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return 'image/gif';
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.length >= 12 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return undefined;
}

export type ImageValidation =
  | { readonly ok: true; readonly mimeType: SupportedImageMimeType }
  | { readonly ok: false; readonly message: string };

// The one verdict the attach path reports: a supported image under the cap,
// or the named reason it was refused. The offered extensions are named so a
// wrong file is immediately understandable.
export function validateImageAttachment(input: {
  filename: string;
  bytes: Uint8Array;
}): ImageValidation {
  const mimeType = detectImageMime(input.bytes);
  if (mimeType === undefined) {
    return {
      ok: false,
      message:
        `'${input.filename}' is not a supported image ` +
        `(png, jpeg, webp or gif)`,
    };
  }
  if (input.bytes.byteLength > IMAGE_MAX_BYTES) {
    return {
      ok: false,
      message:
        `'${input.filename}' is too large ` +
        `(${formatImageBytes(input.bytes.byteLength)} > ` +
        `${formatImageBytes(IMAGE_MAX_BYTES)})`,
    };
  }
  return { ok: true, mimeType };
}

export function formatImageBytes(bytes: number): string {
  if (bytes >= MEBIBYTE) return `${(bytes / MEBIBYTE).toFixed(1)} MB`;
  if (bytes >= KIBIBYTE) return `${Math.round(bytes / KIBIBYTE)} KB`;
  return `${bytes} B`;
}

// Whether base64 text decodes to more than the cap, told before decoding it:
// the text is in memory already, the decoded bytes would be a second, larger
// allocation. 4/3 is base64's own growth; the slack covers padding and line
// breaks.
export function exceedsImageCap(base64: string): boolean {
  return base64.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 4;
}
