// What a lane tells the model about itself: the assembled prompt (role, cwd,
// tools, metadata, context blocks) and the line that names the model.

import { section } from '../pi-boundary.js';
import { assembleSystemPrompt, type SystemPromptInput } from '../prompts.js';
import type { LaneBootOptions } from './boot.js';

const LANE_NAME = 'main';

// The stable key of the one prompt section the extension installs.
// pi-durable stores sections as positional `pi.system` entries keyed by
// name, so a resumed session replays the same section instead of
// appending a second one.
export const PROMPT_SECTION = 'kubic';

// The model's own section. It follows a switch in the middle of a session,
// so it stays out of the text above: a change here sends this line again and
// leaves the long, cached prompt alone.
const MODEL_SECTION = 'model';

// The model section's text. `shown` is what the model was told last: the same
// model keeps those exact bytes, another one is told about the change, because
// the earlier replies it reads may name a different model.
function modelSectionText(id: string, shown: string | undefined): string {
  const line = `model: ${id}`;
  if (shown === undefined) return line;
  if (shown.split('\n', 1)[0] === line) return shown;
  return `${line}\nThe model changed during this conversation. Earlier replies may come from another one.`;
}

// Stable role seed for the assembled prompt. The
// sentences match the pre ad-hoc prompt; the wiring delta is that
// boot now appends the byte-stable `cwd:` / `tools:` / `meta:` lines
// from prompts.ts instead of the `Working directory:` sentence.
/** @internal */
export const DEFAULT_ROLE_PROMPT = [
  'You are a coding agent working in a terminal.',
  'Use the read, write, edit, grep, find, ls, and bash tools to inspect and change files.',
  'Keep answers short and technical.',
].join('\n');

/** @internal */
export interface PromptInput {
  cwd: string;
  toolNames: string[];
  metadata: Record<string, string>;
  extraSections?: string[];
  // Role text override: the role document's `## Prompt`
  // body replaces the DEFAULT_ROLE_PROMPT constant. Absent means the constant, so
  // every pre-existing caller assembles identical bytes.
  role?: string;
}

// The one section's text. pi-durable renders `content` and each section
// joined by "\n\n" (pi-ai `getSystemMessageText`), so per-line sections
// would change the model-visible bytes; a single untagged section carries
// exactly the prompt the model sees, and the harness still diffs it as one
// positional `pi.system` entry.
/** @internal */
export function assemblePrompt(input: PromptInput): string {
  const full: SystemPromptInput = {
    role: input.role ?? DEFAULT_ROLE_PROMPT,
    cwd: input.cwd,
    toolNames: input.toolNames,
    metadata: input.metadata,
    ...(input.extraSections === undefined
      ? {}
      : { extraSections: input.extraSections }),
  };
  return assembleSystemPrompt(full);
}

// The lane's system prompt: the caller's own text, else the assembled one
// over the offered tool set.
function lanePromptText(options: LaneBootOptions, toolNames: string[]): string {
  return (
    options.systemPrompt ??
    assemblePrompt({
      cwd: options.env.cwd,
      toolNames,
      metadata: {
        agent: options.agentId,
        lane: LANE_NAME,
      },
      // Role prompt: the document's own text replaces
      // the constant; absent, the constant stands.
      ...(options.rolePrompt === undefined ? {} : { role: options.rolePrompt }),
      // Context blocks appended as suffix sections: the
      // role/cwd/tools/meta prefix stays byte-stable for the prompt
      // cache, and a caller with no blocks assembles the same bytes
      // it always did.
      ...((options.promptSections ?? []).length === 0
        ? {}
        : { extraSections: [...(options.promptSections ?? [])] }),
    })
  );
}

// The lane's prompt sections: the text above and the model's own line. An
// explicit system prompt is the caller's, byte for byte, so it stands alone.
export function lanePromptSections(
  options: LaneBootOptions,
  toolNames: string[],
  bootModelId: string,
) {
  const text = lanePromptText(options, toolNames);
  const prompt = section(PROMPT_SECTION, () => text, { tag: false });
  if (options.systemPrompt !== undefined) return [prompt];
  const model = section(
    MODEL_SECTION,
    ({ agent, shown }) =>
      modelSectionText(
        agent.model === undefined
          ? bootModelId
          : `${agent.model.provider}/${agent.model.modelId}`,
        shown[MODEL_SECTION],
      ),
    { tag: false },
  );
  return [prompt, model];
}
