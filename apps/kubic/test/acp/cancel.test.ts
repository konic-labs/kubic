// `session/cancel` and the end of the connection: what runs is stopped, every
// prompt is answered, and the session holds what happened.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxToolCall } from '@kubic/agent/pi-boundary';
import { afterEach, describe, expect, it } from 'vitest';
import {
  choose,
  Editor,
  type EditorOptions,
  folder,
} from '../fixtures/acp-editor.js';

let editor: Editor;
let cwd: string;
afterEach(() => editor.close());

async function open(options: EditorOptions): Promise<string> {
  cwd = folder('cancel');
  editor = new Editor(options);
  return editor.open(cwd);
}

const SLOW = 'word '.repeat(4_000);

describe('session/cancel', () => {
  it('stops an answer in the middle and answers the prompt with cancelled', async () => {
    const id = await open({ steps: [SLOW, 'next'], tokensPerSecond: 200 });
    const prompt = editor.prompt(id, 'talk');
    await editor.until(() => editor.text(id).length > 0);
    await editor.cancel(id);
    expect(await prompt).toBe('cancelled');
    expect(editor.text(id).length).toBeLessThan(SLOW.length);
    const recorded = JSON.parse(
      readFileSync(join(editor.sessionsRoot, id, 'trajectory.json'), 'utf8'),
    );
    expect(JSON.stringify(recorded)).toContain('cancelled');
  });

  it('is not lost when it comes right behind the prompt', async () => {
    const id = await open({ steps: [SLOW], tokensPerSecond: 200 });
    const prompt = editor.prompt(id, 'talk');
    await editor.cancel(id);
    expect(await prompt).toBe('cancelled');
  });

  it('kills the running command and closes its card', async () => {
    const id = await open({
      steps: [
        [fauxToolCall('bash', { command: 'sleep 30; touch late.txt' })],
        'done',
      ],
    });
    const prompt = editor.prompt(id, 'wait');
    await editor.until(() =>
      editor.cards(id).some(({ status }) => status === 'in_progress'),
    );
    const before = Date.now();
    await editor.cancel(id);
    expect(await prompt).toBe('cancelled');
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(editor.cards(id).map(({ status }) => status)).toEqual(['failed']);
    expect(existsSync(join(cwd, 'late.txt'))).toBe(false);
  });

  it('withdraws the open question, which is then asked again', async () => {
    const call = [fauxToolCall('bash', { command: 'rm -rf a.txt' })];
    const id = await open({
      steps: [call, call, 'done'],
      answer: () => new Promise(() => {}),
    });
    writeFileSync(join(cwd, 'a.txt'), 'keep me');
    const prompt = editor.prompt(id, 'remove it');
    await editor.until(() => editor.asks.length === 1);
    await editor.cancel(id);
    expect(await prompt).toBe('cancelled');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(true);
    editor.answer = choose('Allow once');
    expect(await editor.prompt(id, 'remove it after all')).toBe('end_turn');
    expect(editor.asks).toHaveLength(2);
    expect(existsSync(join(cwd, 'a.txt'))).toBe(false);
  });

  it('answers a prompt that was still waiting too', async () => {
    const id = await open({ steps: [SLOW, 'never'], tokensPerSecond: 200 });
    const first = editor.prompt(id, 'one');
    await editor.until(() => editor.text(id).length > 0);
    const second = editor.prompt(id, 'two');
    await editor.cancel(id);
    expect(await Promise.all([first, second])).toEqual([
      'cancelled',
      'cancelled',
    ]);
    expect(editor.text(id)).not.toContain('never');
  });

  it('leaves the session ready for the next prompt', async () => {
    const id = await open({ steps: [SLOW, 'next'], tokensPerSecond: 2_000 });
    const prompt = editor.prompt(id, 'talk');
    await editor.until(() => editor.text(id).length > 0);
    await editor.cancel(id);
    await prompt;
    const said = editor.text(id).length;
    expect(await editor.prompt(id, 'go on')).toBe('end_turn');
    expect(editor.text(id).slice(said)).toBe('next');
  });

  it('is ignored where nothing runs', async () => {
    const id = await open({ steps: ['fine'] });
    await editor.cancel(id);
    await editor.cancel('unknown');
    expect(await editor.prompt(id, 'hi')).toBe('end_turn');
  });
});

describe('the end of the connection', () => {
  it('stops the running command and releases every session', async () => {
    const id = await open({
      steps: [
        [fauxToolCall('bash', { command: 'sleep 30; touch late.txt' })],
        'done',
      ],
    });
    const prompt = editor.prompt(id, 'wait').catch(() => 'gone');
    await editor.until(() =>
      editor.cards(id).some(({ status }) => status === 'in_progress'),
    );
    const before = Date.now();
    await editor.sessions.closeAll(3_000);
    expect(Date.now() - before).toBeLessThan(5_000);
    await prompt;
    expect(editor.sessions.find(id)).toBeUndefined();
    expect(existsSync(join(cwd, 'late.txt'))).toBe(false);
  });
});
