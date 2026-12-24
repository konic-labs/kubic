// The slash commands of an editor session: the ones that make sense without a
// screen, under the names `kubic tui` has for them. The menu of the editor
// lists them; any other text that starts with a slash is a prompt, because it
// may be a path.
import type { AvailableCommand } from '@agentclientprotocol/sdk';
import type { LiveSession } from '../session/live-types.js';
import {
  parseSkillInvokeCommand,
  type SkillInvokeCommand,
} from '../session/skill-command.js';

export type EditorCommand =
  | { readonly kind: 'compact'; readonly focus: string | undefined }
  | { readonly kind: 'skill'; readonly skill: SkillInvokeCommand };

const COMPACT = /^\/compact(?:\s+([\s\S]*))?$/u;

export function commandOf(text: string): EditorCommand | undefined {
  const compact = COMPACT.exec(text.trim());
  if (compact !== null) return { kind: 'compact', focus: compact[1] };
  const skill = parseSkillInvokeCommand(text);
  return skill === undefined ? undefined : { kind: 'skill', skill };
}

export function availableCommands(
  live: Pick<LiveSession, 'skillInvocation'>,
): AvailableCommand[] {
  return [
    {
      name: 'compact',
      description: 'Sum up the conversation so far to free context',
      input: { hint: 'what the summary should keep' },
    },
    ...(live.skillInvocation?.skills ?? []).map(({ name, description }) => ({
      name: `skill:${name}`,
      description: description.replace(/\s+/gu, ' ').trim(),
      input: { hint: 'instructions' },
    })),
  ];
}
