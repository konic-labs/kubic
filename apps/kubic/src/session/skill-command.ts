// `/skill:<name>`, the command that runs a skill, in every front end.

export const SKILL_COMMAND_USAGE = 'usage: /skill:<name> [instructions]';

export type SkillInvokeCommand =
  | {
      readonly kind: 'invoke';
      readonly name: string;
      readonly instructions: string;
    }
  | { readonly kind: 'invalid'; readonly message: string };

// Explicit skill invocation: `/skill:<name>` names the
// skill, the rest is the operator's instructions. The registry owns the
// static `skill` entry for discovery; this parser owns the colon form the
// registry cannot enumerate. A bare `/skill` (or an empty name) is the
// usage error; anything else is not a skill command at all.
export function parseSkillInvokeCommand(
  prompt: string,
): SkillInvokeCommand | undefined {
  const trimmed = prompt.trim();
  if (trimmed !== '/skill' && !trimmed.startsWith('/skill:')) {
    return undefined;
  }
  const rest = trimmed === '/skill' ? '' : trimmed.slice('/skill:'.length);
  const space = rest.search(/\s/);
  const name = (space === -1 ? rest : rest.slice(0, space)).trim();
  const instructions = space === -1 ? '' : rest.slice(space + 1).trim();
  if (name === '') return { kind: 'invalid', message: SKILL_COMMAND_USAGE };
  return { kind: 'invoke', name, instructions };
}
