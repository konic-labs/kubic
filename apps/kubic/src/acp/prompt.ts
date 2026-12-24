// The prompt the model reads, from the content blocks an editor sends.
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  ContentBlock,
  EmbeddedResourceResource,
} from '@agentclientprotocol/sdk';
import {
  exceedsImageCap,
  formatImageBytes,
  IMAGE_MAX_BYTES,
  validateImageAttachment,
} from '@kubic/core/images';
import type { LaneImagePart } from '@kubic/core/presentation';
import { invalidParams } from './refusal.js';
import { fenced } from './tool-call.js';

export interface EditorPrompt {
  /** What the person wrote, with each file as the `@path` it is in Kubic. */
  readonly text: string;
  /** The texts that came with it, as the model reads them after the prompt. */
  readonly attached: string;
  readonly images: readonly LaneImagePart[];
}

// Text that may stand directly after a mention: `see @a.ts, then …`.
const STICKS = /^[\s.,;:!?)\]}'"]/u;

// The most of one attached text the model gets, as much as one `read` gives.
const ATTACHED_MAX_CHARS = 50_000;

/**
 * Reads the blocks of one prompt. A linked file is mentioned the way
 * `kubic tui` does it; an attached one is mentioned too, and its text follows
 * the prompt, so the person's own words stay first. Refuses what Kubic cannot
 * pass on.
 */
export function readPrompt(
  blocks: readonly ContentBlock[],
  cwd: string,
): EditorPrompt {
  const attached: string[] = [];
  const images: LaneImagePart[] = [];
  let text = '';
  let afterMention = false;
  const mention = (words: string): void => {
    text += text === '' || /\s$/u.test(text) ? '' : ' ';
    text += words;
    afterMention = true;
  };
  for (const block of blocks) {
    if (block.type === 'text') {
      if (afterMention) {
        text += STICKS.test(block.text) ? '' : ' ';
      } else if (text !== '') {
        text += '\n';
      }
      text += block.text;
      afterMention = false;
    } else if (block.type === 'resource_link') {
      mention(mentionOf(block.uri, block.name, cwd));
    } else if (block.type === 'image') {
      images.push(imagePart(block.data, block.uri ?? undefined));
    } else if (block.type === 'resource') {
      const { resource } = block;
      if ('text' in resource) {
        mention(mentionOf(resource.uri, undefined, cwd));
        attached.push(attachment(resource.uri, resource.text, cwd));
      } else if (resource.mimeType?.startsWith('image/') === true) {
        images.push(imagePart(resource.blob, resource.uri));
      } else if (filePath(resource.uri) !== undefined) {
        // The model has tools for a file; its bytes it cannot read.
        mention(mentionOf(resource.uri, undefined, cwd));
      } else {
        throw invalidParams(
          `kubic cannot read '${resource.uri}' (${resource.mimeType ?? 'unknown content'}); attach text or an image`,
        );
      }
    } else {
      throw invalidParams(
        `kubic takes text, images and files in a prompt, not '${block.type}' content`,
      );
    }
  }
  if (text.trim() === '' && images.length === 0) {
    throw invalidParams('the prompt is empty');
  }
  return { text, attached: attached.join('\n\n'), images };
}

/** The attached texts after `text`, the way the model reads them. */
export function withAttached(text: string, attached: string): string {
  return [text, attached].filter((part) => part !== '').join('\n\n');
}

// One attached text as `attachment` writes it. The fence is longer than any
// run of backticks in the text, so its first closing line is the end.
const ATTACHED =
  /(?:^|\n\n)Attached (\S[^\n]*?)(?: \(the first [^\n]*\))?:\n(`{3,})\n([\s\S]*?)\n\2(?=\n\n|$)/gu;

/**
 * A stored prompt as the blocks an editor shows: what the person wrote, then
 * each attached text as an attachment again.
 */
export function promptBlocks(stored: string, cwd: string): ContentBlock[] {
  const attached: ContentBlock[] = [];
  const text = stored.replace(
    ATTACHED,
    (_all, label: string, _fence, body: string) => {
      const resource: EmbeddedResourceResource = {
        uri: uriOf(label, cwd),
        text: body,
      };
      attached.push({ type: 'resource', resource });
      return '';
    },
  );
  return [
    ...(text === '' ? [] : [{ type: 'text' as const, text }]),
    ...attached,
  ];
}

function attachment(uri: string, text: string, cwd: string): string {
  const body = text.replace(/\r?\n$/u, '');
  const cut =
    body.length <= ATTACHED_MAX_CHARS
      ? ''
      : ` (the first ${ATTACHED_MAX_CHARS} of ${body.length} characters)`;
  return `Attached ${labelOf(uri, cwd)}${cut}:\n${fenced(body.slice(0, ATTACHED_MAX_CHARS))}`;
}

function imagePart(data: string, uri: string | undefined): LaneImagePart {
  const filename = nameOf(uri);
  if (exceedsImageCap(data)) {
    throw invalidParams(
      `'${filename}' is too large (> ${formatImageBytes(IMAGE_MAX_BYTES)})`,
    );
  }
  const bytes = Buffer.from(data, 'base64');
  // What the bytes are, not what the editor calls them: a provider refuses a
  // mislabelled image in the middle of a turn.
  const verdict = validateImageAttachment({ filename, bytes });
  if (!verdict.ok) throw invalidParams(verdict.message);
  return {
    filename,
    mimeType: verdict.mimeType,
    bytes: bytes.byteLength,
    data: bytes.toString('base64'),
  };
}

function nameOf(uri: string | undefined): string {
  const path = uri === undefined ? undefined : filePath(uri);
  return path === undefined ? 'image' : basename(path);
}

function mentionOf(uri: string, name: string | undefined, cwd: string): string {
  const path = shownPath(uri, cwd);
  if (path === undefined) return name === undefined ? uri : `[${name}](${uri})`;
  return /\s/u.test(path) ? `@"${path}"` : `@${path}`;
}

// The lines an editor's selection covers: `file:///a.ts#L10:20`.
const LINES = /#L\d+(?:[:-]L?\d+)?$/u;

function labelOf(uri: string, cwd: string): string {
  const path = shownPath(uri, cwd);
  return path === undefined ? uri : `${path}${LINES.exec(uri)?.[0] ?? ''}`;
}

// The way back from a label.
function uriOf(label: string, cwd: string): string {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(label)) return label;
  const lines = LINES.exec(label)?.[0] ?? '';
  const path = label.slice(0, label.length - lines.length);
  return `${pathToFileURL(resolve(cwd, path)).href}${lines}`;
}

// A file inside the project by its path there, any other by its whole path.
function shownPath(uri: string, cwd: string): string | undefined {
  const path = filePath(uri);
  if (path === undefined) return undefined;
  const inside = relative(cwd, path);
  return inside === '' ||
    inside === '..' ||
    inside.startsWith(`..${sep}`) ||
    isAbsolute(inside)
    ? path
    : inside;
}

function filePath(uri: string): string | undefined {
  if (!uri.startsWith('file:')) return undefined;
  try {
    return fileURLToPath(uri);
  } catch {
    // A host part, a relative path: a link Kubic cannot open as a file.
    return undefined;
  }
}
