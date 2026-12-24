import { describe, expect, it } from 'vitest';
import {
  detectImageMime,
  exceedsImageCap,
  formatImageBytes,
  IMAGE_MAX_BYTES,
  validateImageAttachment,
} from './images.js';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF = Buffer.from('GIF89a....', 'latin1');
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 ', 'latin1'),
]);

describe('image validation', () => {
  it('detects png, jpeg, gif and webp from their magic bytes', () => {
    expect(detectImageMime(PNG)).toBe('image/png');
    expect(detectImageMime(JPEG)).toBe('image/jpeg');
    expect(detectImageMime(GIF)).toBe('image/gif');
    expect(detectImageMime(WEBP)).toBe('image/webp');
    expect(detectImageMime(Buffer.from('not an image'))).toBeUndefined();
  });

  it('accepts a supported image and names the MIME type', () => {
    expect(
      validateImageAttachment({ filename: 'shot.png', bytes: PNG }),
    ).toEqual({ ok: true, mimeType: 'image/png' });
  });

  it('refuses bytes that are not a supported image, by name', () => {
    const verdict = validateImageAttachment({
      filename: 'notes.txt',
      bytes: Buffer.from('hello'),
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.message).toContain('notes.txt');
      expect(verdict.message).toContain('png');
    }
  });

  it('refuses an image over the size cap before anything is attached', () => {
    const big = Buffer.alloc(IMAGE_MAX_BYTES + 1);
    PNG.copy(big);
    const verdict = validateImageAttachment({
      filename: 'big.png',
      bytes: big,
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.message).toContain('big.png');
      expect(verdict.message).toContain('MB');
    }
  });

  it('formats a size the way the placeholder prints it', () => {
    expect(formatImageBytes(120 * 1024)).toBe('120 KB');
    expect(formatImageBytes(512)).toBe('512 B');
    expect(formatImageBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });

  it('tells an oversize payload from its base64 text', () => {
    const atCap = Buffer.alloc(IMAGE_MAX_BYTES).toString('base64');
    expect(exceedsImageCap(atCap)).toBe(false);
    expect(exceedsImageCap(`${atCap}AAAAAAAA`)).toBe(true);
  });
});
