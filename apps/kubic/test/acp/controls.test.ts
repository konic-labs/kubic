// The controls of an editor session: the model and thinking menus, how full
// the context is, and what the session has cost.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  BACKGROUND_CONTEXT,
  fauxAssistantMessage,
  fauxToolCall,
  type Usage,
  UsageDoc,
} from '@kubic/agent/pi-boundary';
import {
  bootFauxLane,
  runPrompt,
} from '@kubic/agent/test-support/lane-harness';
import { ProjectTrustStore, projectTrustStorePath } from '@kubic/host/config';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Editor,
  type EditorOptions,
  errorOf,
  folder,
} from '../fixtures/acp-editor.js';
import type { FauxStep } from '../fixtures/faux-lane.js';

let editor: Editor;
const trusted: string[] = [];
const trust = () => new ProjectTrustStore(projectTrustStorePath(homedir()));

afterEach(async () => {
  await editor.close();
  for (const cwd of trusted.splice(0)) trust().set(cwd, false);
});

const MODELS = [
  { id: 'small', contextWindow: 100_000 },
  { id: 'big', contextWindow: 1_000_000, reasoning: true },
];

const start = (options: EditorOptions = {}): Editor => {
  editor = new Editor({ models: MODELS, ...options });
  return editor;
};

function project(config: string): string {
  const cwd = folder('controls');
  mkdirSync(join(cwd, '.kubic'));
  writeFileSync(join(cwd, '.kubic', 'config.toml'), config);
  trust().set(cwd, true);
  trusted.push(cwd);
  return cwd;
}

// An answer that says which model gave it.
const signed: FauxStep = (_context, _options, _state, model) =>
  fauxAssistantMessage(`from ${model.id}`);

describe('the menus', () => {
  it('come with a new session, and show what it runs', async () => {
    start();
    const id = await editor.open(folder('menus'));
    expect(editor.menus.get(id)).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'faux/small',
        options: [
          {
            group: 'faux',
            name: 'faux',
            options: [
              {
                value: 'faux/small',
                name: 'small',
                description: '100k context',
              },
              { value: 'faux/big', name: 'big', description: '1M context' },
            ],
          },
        ],
      },
      {
        id: 'thinking',
        name: 'Thinking',
        description: expect.any(String),
        category: 'thought_level',
        type: 'select',
        currentValue: 'off',
        options: [{ value: 'off', name: 'off' }],
      },
    ]);
  });

  it('change the model of the next prompt, and the levels with it', async () => {
    start({ steps: [signed, signed] });
    const id = await editor.open(folder('switch'));
    await editor.prompt(id, 'who?');
    await editor.pick(id, 'model', 'faux/big');
    expect(editor.menu(id, 'model').value).toBe('faux/big');
    expect(editor.menu(id, 'thinking').offers).toContain('high');
    await editor.pick(id, 'thinking', 'high');
    expect(editor.menu(id, 'thinking').value).toBe('high');
    await editor.prompt(id, 'and now?');
    expect(editor.text(id)).toBe('from smallfrom big');
    // Back to a model that does not think: the level follows.
    await editor.pick(id, 'model', 'faux/small');
    expect(editor.menu(id, 'thinking')).toEqual({
      value: 'off',
      offers: ['off'],
    });
  });

  it('are applied in order, before the prompt sent right behind them', async () => {
    start({ steps: [signed] });
    const id = await editor.open(folder('order'));
    const picks = [
      editor.pick(id, 'model', 'faux/big'),
      editor.pick(id, 'thinking', 'low'),
    ];
    await editor.prompt(id, 'who?');
    await Promise.all(picks);
    expect(editor.text(id)).toBe('from big');
    expect(editor.menu(id, 'thinking').value).toBe('low');
  });

  it('work during a turn, from the next request on', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    start({
      steps: [
        async () => {
          await gate;
          return fauxAssistantMessage([fauxToolCall('ls', { path: '.' })], {
            stopReason: 'toolUse',
          });
        },
        signed,
      ],
    });
    const id = await editor.open(folder('during'));
    const prompt = editor.prompt(id, 'look');
    await editor.until(() => editor.script.calls() === 1);
    await editor.pick(id, 'model', 'faux/big');
    expect(editor.menu(id, 'model').value).toBe('faux/big');
    release();
    expect(await prompt).toBe('end_turn');
    expect(editor.text(id)).toBe('from big');
  });

  it('are kept by the session when it is opened again', async () => {
    const cwd = folder('again');
    start({ steps: ['ok'] });
    const id = await editor.open(cwd);
    await editor.pick(id, 'model', 'faux/big');
    await editor.pick(id, 'thinking', 'high');
    await editor.prompt(id, 'hi');
    await editor.close();
    start({ sessionsRoot: editor.sessionsRoot });
    await editor.resume(id, cwd);
    expect(editor.menu(id, 'model').value).toBe('faux/big');
    expect(editor.menu(id, 'thinking').value).toBe('high');
    await editor.closeSession(id);
    await editor.load(id, cwd);
    expect(editor.menu(id, 'model').value).toBe('faux/big');
  });

  it('are kept too where the config or a flag names a model', async () => {
    const model = { provider: 'faux', id: 'small' };
    for (const [cwd, flags] of [
      [
        project('[model]\nprovider = "faux"\nid = "small"\nthinking = "off"\n'),
        {},
      ],
      [folder('flag'), { model, thinking: 'off' }],
    ] as const) {
      start({ steps: ['ok'], flags });
      const id = await editor.open(cwd);
      expect(editor.menu(id, 'model').value).toBe('faux/small');
      await editor.pick(id, 'model', 'faux/big');
      await editor.pick(id, 'thinking', 'high');
      await editor.prompt(id, 'hi');
      await editor.close();
      start({ flags, sessionsRoot: editor.sessionsRoot, steps: ['yes'] });
      await editor.resume(id, cwd);
      expect(editor.menu(id, 'model').value).toBe('faux/big');
      expect(editor.menu(id, 'thinking').value).toBe('high');
      // The menu says it, so the chat does not.
      await editor.prompt(id, 'again');
      expect(editor.text(id)).not.toContain('model:');
      await editor.close();
    }
  });

  it('move to the configured model when their own is gone', async () => {
    const [small, big] = MODELS;
    const cwd = folder('gone');
    start({ models: [...MODELS, { id: 'retired' }], steps: ['ok'] });
    const id = await editor.open(cwd);
    await editor.pick(id, 'model', 'faux/retired');
    await editor.prompt(id, 'hi');
    await editor.close();
    start({
      models: [small, big].flatMap((model) => model ?? []),
      sessionsRoot: editor.sessionsRoot,
      steps: [signed],
    });
    await editor.resume(id, cwd);
    expect(editor.menu(id, 'model').value).toBe('faux/small');
    await editor.prompt(id, 'who?');
    expect(editor.text(id)).toContain(
      "'faux/retired' is not available any more; this session goes on with 'faux/small'",
    );
    expect(editor.text(id)).toContain('from small');
  });

  it('refuse a value they do not have and keep the one they had', async () => {
    start();
    const id = await editor.open(folder('refuse'));
    for (const [menu, value, reason] of [
      ['model', 'faux/other', "no model 'faux/other'"],
      ['model', 'small', "no model 'small'"],
      ['thinking', 'high', "no thinking level 'high'"],
      ['thinking', 'lots', "no thinking level 'lots'"],
      ['mode', 'ask', "no option 'mode'"],
    ] as const) {
      const refused = await errorOf(editor.pick(id, menu, value));
      expect(refused.code).toBe(-32602);
      expect(refused.message).toContain(reason);
    }
    const flag = await errorOf(
      editor.agent.request('session/set_config_option', {
        sessionId: id,
        configId: 'model',
        type: 'boolean',
        value: true,
      }),
    );
    expect(flag.code).toBe(-32602);
    expect((await errorOf(editor.pick('nope', 'model', 'x'))).code).toBe(
      -32002,
    );
    await editor.pick(id, 'thinking', 'off');
    expect(editor.menu(id, 'model').value).toBe('faux/small');
  });

  it('offer only the models a switch may go to', async () => {
    const cwd = project('[roles.reviewer]\nmodels = [{ id = "faux/small" }]\n');
    start({ flags: { role: 'reviewer' } });
    const id = await editor.open(cwd);
    expect(editor.menu(id, 'model').offers).toEqual(['faux/small']);
    const refused = await errorOf(editor.pick(id, 'model', 'faux/big'));
    expect(refused.code).toBe(-32602);
    expect(refused.message).toContain("role 'reviewer' allows");
  });

  it('follow a climb the session makes by itself', async () => {
    const cwd = project(
      '[model]\nescalate = ["faux/small", "faux/big"]\nmaxEscalations = 1\n',
    );
    start({
      steps: [
        async () => {
          const loop = editor.booted[0]?.loop;
          await loop?.switchModel?.(
            { provider: 'faux', modelId: 'big' },
            loop.context,
          );
          return fauxAssistantMessage('climbed');
        },
        signed,
      ],
    });
    const id = await editor.open(cwd);
    expect(editor.menu(id, 'model').offers).toEqual(['faux/small', 'faux/big']);
    await editor.prompt(id, 'one');
    expect(editor.kind(id, 'config_option_update')).toHaveLength(1);
    expect(editor.log.at(-1)).toBe('answered end_turn');
    // The ladder is one-way, so there is nothing left to pick.
    expect(editor.menu(id, 'model')).toEqual({
      value: 'faux/big',
      offers: ['faux/big'],
    });
    expect(editor.kind(id, 'usage_update').at(-1)?.size).toBe(1_000_000);
    await editor.prompt(id, 'two');
    expect(editor.text(id)).toContain('from big');
    expect(editor.kind(id, 'config_option_update')).toHaveLength(1);
  });
});

describe('the usage', () => {
  it('is sent before the answer to the prompt, and only when it changed', async () => {
    start({ steps: ['fine'] });
    const id = await editor.open(folder('usage'));
    await editor.prompt(id, 'hi');
    const updates = editor.kind(id, 'usage_update');
    expect(updates.at(-1)).toEqual({
      sessionUpdate: 'usage_update',
      used: expect.any(Number),
      size: 100_000,
    });
    const last = updates.at(-1)?.used ?? 0;
    expect(last).toBeGreaterThan(100);
    expect(editor.log.at(-1)).toBe('answered end_turn');
    expect(editor.log.at(-2)).toBe('usage_update');
    expect(new Set(updates.map(({ used }) => used)).size).toBe(updates.length);
    const loop = editor.booted[0]?.loop;
    expect(await loop?.contextTokens?.(loop.context)).toBe(last);
  });

  it('follows the model to its window', async () => {
    start();
    const id = await editor.open(folder('window'));
    await editor.pick(id, 'model', 'faux/big');
    await editor.until(
      () => editor.kind(id, 'usage_update').at(-1)?.size === 1_000_000,
    );
  });

  it('counts what an earlier session cost, once', async () => {
    const root = folder('billed');
    const lane = await bootFauxLane({
      storage: 'jsonl',
      root,
      cwd: root,
      models: MODELS,
    });
    await runPrompt(lane.lane, 'first prompt', { requestId: 'u1' });
    const conversation = await lane.lane.harness.root(BACKGROUND_CONTEXT);
    const cost = (total: number): Usage => ({
      input: 1000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
    });
    await lane.lane.harness.commit(async (tx) => {
      const usage = await tx.doc(UsageDoc, conversation.id);
      usage.models = { 'faux/a': cost(0.5), 'faux/b': cost(0.25) };
    }, BACKGROUND_CONTEXT);
    await lane.cleanup();
    start({ sessionsRoot: root, steps: ['more'] });
    await editor.resume(lane.sessionId, root);
    const costs = () =>
      editor.kind(lane.sessionId, 'usage_update').map(({ cost: sent }) => sent);
    await editor.until(() => costs().length > 0);
    await editor.prompt(lane.sessionId, 'go on');
    expect(costs().length).toBeGreaterThan(1);
    for (const sent of costs()) {
      expect(sent).toEqual({ amount: 0.75, currency: 'USD' });
    }
  });
});
