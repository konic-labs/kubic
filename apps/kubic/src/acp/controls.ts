// The menus of an editor session: its model and its thinking level. What they
// show is always what the lane runs; a pick goes through the same switch as
// `/model` and `/thinking`, with the same gates.
import type {
  SessionConfigOption,
  SessionConfigSelectGroup,
} from '@agentclientprotocol/sdk';
import { ModelSelectError, parseModelFlag } from '@kubic/agent/model-select';
import { isThinkingLevel } from '@kubic/agent/models-config';
import type { ModelThinkingLevel } from '@kubic/agent/pi-boundary';
import { formatTokens } from '@kubic/core/cli/kit';
import type { LiveLane, ModelChoice } from '../session/live-types.js';
import { failure, invalidParams } from './refusal.js';

const MODEL = 'model';
const THINKING = 'thinking';

type Switches = Required<
  Pick<
    LiveLane,
    | 'model'
    | 'listModels'
    | 'switchModel'
    | 'thinking'
    | 'supportedThinking'
    | 'switchThinking'
  >
> &
  LiveLane;

function hasSwitches(lane: LiveLane): lane is Switches {
  return lane.listModels !== undefined && lane.switchModel !== undefined;
}

export class SessionControls {
  private readonly lane: LiveLane;
  // The values the editor was told last.
  private told = '';

  constructor(lane: LiveLane) {
    this.lane = lane;
  }

  /** Every menu with its current value, for the editor. */
  async options(): Promise<SessionConfigOption[]> {
    const { lane } = this;
    if (!hasSwitches(lane)) return [];
    const { context } = lane;
    const [model, rows, level, levels] = await Promise.all([
      lane.model(context),
      lane.listModels(context),
      lane.thinking(context),
      lane.supportedThinking(context),
    ]);
    this.told = `${model} ${level}`;
    return [modelMenu(model, rows), thinkingMenu(level, levels)];
  }

  /** The menus, when the session moved to another value by itself. */
  async moved(): Promise<SessionConfigOption[] | undefined> {
    const { lane } = this;
    if (!hasSwitches(lane)) return undefined;
    const [model, level] = await Promise.all([
      lane.model(lane.context),
      lane.thinking(lane.context),
    ]);
    return `${model} ${level}` === this.told ? undefined : this.options();
  }

  /** Changes one value and returns every menu: one may move the other. */
  async set(id: string, value: unknown): Promise<SessionConfigOption[]> {
    const { lane } = this;
    if (!hasSwitches(lane) || (id !== MODEL && id !== THINKING)) {
      throw invalidParams(
        `no option '${id}'; a kubic session has '${MODEL}' and '${THINKING}'`,
      );
    }
    if (typeof value !== 'string') {
      throw invalidParams(`'${id}' takes one of its values, not ${value}`);
    }
    if (id === MODEL) await switchModel(lane, value);
    else await switchThinking(lane, value);
    return this.options();
  }
}

async function switchModel(lane: Switches, value: string): Promise<void> {
  if (value === (await lane.model(lane.context))) return;
  const row = (await lane.listModels(lane.context)).find(
    (choice) => refOf(choice) === value,
  );
  if (row === undefined) {
    throw invalidParams(`no model '${value}' in this session`);
  }
  if (row.refused !== undefined) throw invalidParams(row.refused);
  try {
    await lane.switchModel(
      { provider: row.provider, modelId: row.id },
      lane.context,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw error instanceof ModelSelectError
      ? invalidParams(reason)
      : failure(`the model could not be changed: ${reason}`);
  }
}

async function switchThinking(lane: Switches, value: string): Promise<void> {
  const levels = await lane.supportedThinking(lane.context);
  if (!isThinkingLevel(value) || !levels.includes(value)) {
    throw invalidParams(
      `this model has no thinking level '${value}' (it has ${levels.join(', ')})`,
    );
  }
  await lane.switchThinking(value, lane.context);
}

function refOf(choice: Pick<ModelChoice, 'provider' | 'id'>): string {
  return `${choice.provider}/${choice.id}`;
}

function windowOf(tokens: number): string {
  return formatTokens(tokens).replace(/\.0(?=[kM]$)/u, '');
}

// Models by provider. The one that runs is always there, also when its
// provider lost its key: a menu without its own value is no menu.
function modelMenu(
  model: string,
  rows: readonly ModelChoice[],
): SessionConfigOption {
  const groups = new Map<string, SessionConfigSelectGroup>();
  const running = parseModelFlag(model);
  const listed = rows.filter(
    (row) => row.refused === undefined || refOf(row) === model,
  );
  const offered = listed.some((row) => refOf(row) === model)
    ? listed
    : [{ ...running, current: true }, ...listed];
  for (const row of offered) {
    const group = groups.get(row.provider) ?? {
      group: row.provider,
      name: row.provider,
      options: [],
    };
    group.options.push({
      value: refOf(row),
      name: row.id,
      ...(row.contextWindow === undefined
        ? {}
        : { description: `${windowOf(row.contextWindow)} context` }),
    });
    groups.set(row.provider, group);
  }
  return {
    id: MODEL,
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [...groups.values()],
  };
}

function thinkingMenu(
  level: ModelThinkingLevel,
  levels: readonly ModelThinkingLevel[],
): SessionConfigOption {
  const offered = levels.includes(level) ? levels : [level, ...levels];
  return {
    id: THINKING,
    name: 'Thinking',
    description: 'How long the model thinks before it answers',
    category: 'thought_level',
    type: 'select',
    currentValue: level,
    options: offered.map((value) => ({ value, name: value })),
  };
}
