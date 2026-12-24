// The prompt the model reads, from the content blocks an editor sends.
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { invalidParams } from './refusal.js';

// Text that may stand directly after a mention: `see @a.ts, then …`.
const STICKS = /^[\s.,;:!?)\]}'"]/u;

/**
 * One text from `blocks`, with a linked file as the `@path` mention
 * `kubic tui` writes. Refuses a block the agent did not say it takes.
 */
export function promptText(
  blocks: readonly ContentBlock[],
  cwd: string,
): string {
  let text = '';
  let afterMention = false;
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
      text += text === '' || /\s$/u.test(text) ? '' : ' ';
      text += mention(block.uri, block.name, cwd);
      afterMention = true;
    } else {
      throw invalidParams(
        `kubic takes text and links to files in a prompt, not '${block.type}' content`,
      );
    }
  }
  if (text.trim() === '') throw invalidParams('the prompt is empty');
  return text;
}

function mention(uri: string, name: string, cwd: string): string {
  const path = filePath(uri);
  if (path === undefined) return `[${name}](${uri})`;
  const inside = relative(cwd, path);
  const shown =
    inside === '' ||
    inside === '..' ||
    inside.startsWith(`..${sep}`) ||
    isAbsolute(inside)
      ? path
      : inside;
  return /\s/u.test(shown) ? `@"${shown}"` : `@${shown}`;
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
