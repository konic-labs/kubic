// What an editor can put into a prompt: slash commands, images and attached
// files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { fauxAssistantMessage } from '@kubic/agent/pi-boundary';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Editor,
  type EditorOptions,
  errorOf,
  folder,
} from '../fixtures/acp-editor.js';
import type { FauxStep } from '../fixtures/faux-lane.js';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let editor: Editor;
// The last message of every request the model got.
let asked: unknown[] = [];
const start = (options: EditorOptions = {}): Editor => {
  editor = new Editor(options);
  asked = [];
  return editor;
};
afterEach(() => editor.close());

const answer =
  (text: string): FauxStep =>
  ({ messages }) => {
    const last = messages.at(-1) as { content?: unknown };
    asked.push(last.content);
    return fauxAssistantMessage(text);
  };

function skill(name: string, body: string): string {
  const dir = join(folder('skill'), name);
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Checks a change\n---\n${body}\n`,
  );
  return dir;
}

describe('the commands', () => {
  it('are listed after the session is answered, new or opened again', async () => {
    const cwd = folder('commands');
    const options = {
      steps: [answer('ok')],
      flags: { skills: [skill('review', 'Look for bugs.')] },
    };
    start(options);
    const id = await editor.open(cwd);
    const listed = () => editor.kind(id, 'available_commands_update');
    await editor.until(() => listed().length > 0);
    expect(editor.log.indexOf('available_commands_update')).toBeGreaterThan(
      editor.log.indexOf('opened'),
    );
    const commands = [
      {
        name: 'compact',
        description: expect.any(String),
        input: { hint: expect.any(String) },
      },
      {
        name: 'skill:review',
        description: 'Checks a change',
        input: { hint: 'instructions' },
      },
    ];
    expect(listed().map((update) => update.availableCommands)).toEqual([
      commands,
    ]);
    await editor.prompt(id, 'hi');
    await editor.close();
    start({ ...options, sessionsRoot: editor.sessionsRoot });
    await editor.load(id, cwd);
    await editor.until(() => listed().length > 0);
    expect(listed().map((update) => update.availableCommands)).toEqual([
      commands,
    ]);
  });

  it('run a skill with the instructions and files that came with it', async () => {
    start({
      steps: [answer('Reviewed.')],
      flags: { skills: [skill('review', 'Look for bugs.')] },
    });
    const cwd = folder('skill-run');
    const id = await editor.open(cwd);
    await editor.prompt(id, [
      { type: 'text', text: '/skill:review only ' },
      {
        type: 'resource',
        resource: { uri: `file://${cwd}/a.ts`, text: 'let a;' },
      },
    ]);
    const [prompt] = asked;
    expect(prompt).toMatch(/^Look for bugs\./u);
    expect(prompt).toContain('only @a.ts\n\nAttached a.ts:\n```\nlet a;\n```');
    // Named after what the person typed, not after the skill's text.
    expect(editor.kind(id, 'session_info_update')).toMatchObject([
      { title: '/skill:review only @a.ts' },
    ]);
  });

  it('refuse a skill that is not there, and no model is asked', async () => {
    start();
    const id = await editor.open(folder('skill-none'));
    for (const [text, reason] of [
      ['/skill:nope do it', "unknown skill 'nope'"],
      ['/skill:', 'usage: /skill:<name>'],
    ] as const) {
      const refused = await errorOf(editor.prompt(id, text));
      expect(refused.code).toBe(-32602);
      expect(refused.message).toContain(reason);
    }
    expect(editor.script.calls()).toBe(0);
    // Nothing of it is a session to go back to.
    expect((await editor.list()).sessions).toEqual([]);
  });

  it('leave a path at the start of a prompt alone', async () => {
    start({ steps: [answer('ok'), answer('ok')] });
    const id = await editor.open(folder('path'));
    await editor.prompt(id, '/tmp is full');
    await editor.prompt(id, '/compactor is a word');
    expect(asked).toEqual(['/tmp is full', '/compactor is a word']);
  });
});

describe('/compact', () => {
  const long = 'word '.repeat(400).trim();
  async function talked(steps: FauxStep[], more: EditorOptions = {}) {
    start({
      steps: ['first answer', long, 'last answer', ...steps],
      compaction: { keepRecentTokens: 200 },
      ...more,
    });
    const id = await editor.open(folder('compact'));
    for (const prompt of ['first', long, 'last']) {
      await editor.prompt(id, prompt);
    }
    return id;
  }

  it('sums the conversation up, and the context shrinks', async () => {
    const id = await talked([answer('The summary.'), answer('Going on.')]);
    const before = editor.kind(id, 'usage_update').at(-1)?.used ?? 0;
    const said = editor.text(id).length;
    expect(await editor.prompt(id, '/compact keep the names')).toBe('end_turn');
    expect(editor.text(id).slice(said)).toMatch(/^compacted: \d+ tokens/u);
    expect(JSON.stringify(asked)).toContain('keep the names');
    expect(editor.kind(id, 'usage_update').at(-1)?.used).toBeLessThan(before);
    expect(editor.log.slice(-2)).toEqual(['usage_update', 'answered end_turn']);
    expect(await editor.prompt(id, 'go on')).toBe('end_turn');
    expect(editor.text(id)).toContain('Going on.');
  });

  it('says so where there is nothing to sum up', async () => {
    start();
    const id = await editor.open(folder('nothing'));
    expect(await editor.prompt(id, '/compact')).toBe('end_turn');
    expect(editor.text(id)).toMatch(/^nothing to compact/u);
    expect(editor.kind(id, 'session_info_update')).toEqual([]);
  });

  it('can be cancelled, and closing the session does not wait for it', async () => {
    // A request that ends only when it is aborted.
    const hangs: FauxStep = (_context, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    const id = await talked([hangs, answer('Still here.'), hangs]);
    const calls = editor.script.calls();
    const compacting = editor.prompt(id, '/compact');
    await editor.until(() => editor.script.calls() > calls);
    await editor.cancel(id);
    expect(await compacting).toBe('cancelled');
    expect(await editor.prompt(id, 'there?')).toBe('end_turn');
    expect(editor.text(id)).toContain('Still here.');
    const again = editor.prompt(id, '/compact');
    await editor.until(() => editor.script.calls() > calls + 2);
    const at = Date.now();
    await editor.closeSession(id);
    expect(await again).toBe('cancelled');
    expect(Date.now() - at).toBeLessThan(2_500);
  });

  it('waits for no turn, and a prompt behind it waits for its end', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const id = await talked([
      async () => {
        await gate;
        return fauxAssistantMessage('The summary.');
      },
      answer('After it.'),
    ]);
    const calls = editor.script.calls();
    const compacting = editor.prompt(id, '/compact');
    await editor.until(() => editor.script.calls() > calls);
    const behind = editor.prompt(id, 'and then?');
    const refused = await errorOf(editor.prompt(id, '/compact'));
    expect(refused.message).toContain('finish the current turn');
    release();
    expect(await Promise.all([compacting, behind])).toEqual([
      'end_turn',
      'end_turn',
    ]);
    expect(editor.text(id)).toContain('After it.');
  });
});

describe('an image', () => {
  const image: ContentBlock = {
    type: 'image',
    data: PNG,
    mimeType: 'image/png',
  };

  it('reaches the model, alone or with words, and comes back on a load', async () => {
    const cwd = folder('image');
    start({ steps: [answer('A dot.'), answer('Still a dot.')] });
    const id = await editor.open(cwd);
    await editor.prompt(id, [image]);
    await editor.prompt(id, [{ type: 'text', text: 'and this?' }, image]);
    const part = { type: 'image', data: PNG, mimeType: 'image/png' };
    expect(asked).toEqual([
      [part],
      [{ type: 'text', text: 'and this?' }, part],
    ]);
    await editor.close();
    start({ sessionsRoot: editor.sessionsRoot });
    // A session that began with a picture is one to go back to.
    expect((await editor.list()).sessions).toHaveLength(1);
    await editor.load(id, cwd);
    expect(
      editor.kind(id, 'user_message_chunk').map(({ content }) => content),
    ).toEqual([part, { type: 'text', text: 'and this?' }, part]);
  });

  it('is refused by name on a model that takes none', async () => {
    start({
      models: [
        { id: 'blind', input: ['text'] },
        { id: 'sees', input: ['text', 'image'] },
      ],
      steps: [answer('A dot.')],
    });
    const id = await editor.open(folder('blind'));
    const refused = await errorOf(editor.prompt(id, [image]));
    expect(refused.code).toBe(-32602);
    expect(refused.message).toContain('faux/blind does not take images');
    expect(editor.script.calls()).toBe(0);
    await editor.pick(id, 'model', 'faux/sees');
    expect(await editor.prompt(id, [image])).toBe('end_turn');
  });
});

describe('an attached file', () => {
  it('reaches the model and is an attachment again on a load', async () => {
    const cwd = folder('attached');
    start({ steps: [answer('Seen.')] });
    const id = await editor.open(cwd);
    const attached: ContentBlock = {
      type: 'resource',
      // Not saved yet: the model reads what the editor sent.
      resource: { uri: `file://${cwd}/a.ts`, text: 'let unsaved = 1;' },
    };
    await editor.prompt(id, [{ type: 'text', text: 'check' }, attached]);
    expect(asked).toEqual([
      'check @a.ts\n\nAttached a.ts:\n```\nlet unsaved = 1;\n```',
    ]);
    expect(editor.kind(id, 'session_info_update')).toMatchObject([
      { title: 'check @a.ts' },
    ]);
    await editor.close();
    start({ sessionsRoot: editor.sessionsRoot });
    await editor.load(id, cwd);
    expect(
      editor.kind(id, 'user_message_chunk').map(({ content }) => content),
    ).toEqual([{ type: 'text', text: 'check @a.ts' }, attached]);
  });
});
