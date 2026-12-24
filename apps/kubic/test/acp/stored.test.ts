// Earlier sessions in an editor: listed, loaded with their conversation,
// resumed without it, and closed. The store is the one of `kubic tui`.
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@kubic/agent/pi-boundary';
import { summarizeProjectSessions } from '@kubic/host/sessions';
import { afterEach, describe, expect, it } from 'vitest';
import {
  choose,
  Editor,
  type EditorOptions,
  errorOf,
  folder,
} from '../fixtures/acp-editor.js';

let editor: Editor;
const start = (options: EditorOptions = {}): Editor => {
  editor = new Editor(options);
  return editor;
};
afterEach(() => editor.close());

/** A new process on the same store, as after the editor was restarted. */
async function restart(options: EditorOptions = {}): Promise<Editor> {
  const { sessionsRoot } = editor;
  await editor.close();
  return start({ ...options, sessionsRoot });
}

// What an update shows, in a line.
function lines(id: string): string[] {
  return editor.of(id).flatMap((update) => {
    switch (update.sessionUpdate) {
      // Beside the conversation, not in it.
      case 'usage_update':
      case 'available_commands_update':
        return [];
      case 'user_message_chunk':
      case 'agent_message_chunk':
        return `${update.sessionUpdate === 'user_message_chunk' ? 'you' : 'kubic'}: ${update.content.type === 'text' ? update.content.text : update.content.type}`;
      case 'tool_call':
        return `card: ${update.title}`;
      case 'tool_call_update':
        return `card: ${update.status}`;
      default:
        return update.sessionUpdate;
    }
  });
}

describe('session/load', () => {
  it('sends the whole conversation, then answers, and goes on from there', async () => {
    const cwd = folder('load');
    writeFileSync(join(cwd, 'a.txt'), 'one\n');
    start({
      answer: choose('Deny'),
      steps: [
        [fauxToolCall('write', { path: 'a.txt', content: 'two\n' })],
        'Written.',
        [fauxToolCall('bash', { command: 'rm -rf a.txt' })],
        'Not removed.',
      ],
    });
    const id = await editor.open(cwd);
    await editor.prompt(id, 'write it');
    await editor.prompt(id, 'remove it');
    // The replay is about then, not about the file of today.
    writeFileSync(join(cwd, 'a.txt'), 'changed since\n');
    let asked = 0;
    await restart({
      steps: [
        (context) => {
          asked = context.messages.length;
          return fauxAssistantMessage('Still here.');
        },
      ],
    });
    await editor.load(id, cwd);
    expect(editor.log.at(-1)).toBe('loaded');
    expect(lines(id)).toEqual([
      'you: write it',
      'card: Write a.txt',
      'card: completed',
      'kubic: Written.',
      'you: remove it',
      'card: rm -rf a.txt',
      'card: failed',
      'kubic: Not removed.',
    ]);
    const [write] = editor.cards(id);
    expect(write?.content).toEqual([
      {
        type: 'diff',
        path: join(cwd, 'a.txt'),
        oldText: 'one\n',
        newText: 'two\n',
      },
    ]);
    expect(JSON.stringify(editor.updates)).not.toContain('changed since');

    const before = lines(id).length;
    expect(await editor.prompt(id, 'and now?')).toBe('end_turn');
    expect(lines(id).slice(before)).toEqual(['kubic: Still here.']);
    expect(asked).toBeGreaterThan(8);
  });

  it('sends what came before a compaction too', async () => {
    const cwd = folder('compacted');
    const long = 'word '.repeat(400).trim();
    start({
      steps: ['first answer', long, 'last answer', 'the summary'],
      compaction: { keepRecentTokens: 200 },
    });
    const id = await editor.open(cwd);
    for (const prompt of ['first', long, 'last']) {
      await editor.prompt(id, prompt);
    }
    const loop = editor.booted.at(-1)?.loop;
    if (loop === undefined) throw new Error('no lane');
    await loop.compact?.(undefined, loop.context);
    expect(JSON.stringify(await loop.entries(loop.context))).not.toContain(
      'first answer',
    );
    await restart();
    await editor.load(id, cwd);
    expect(lines(id)).toEqual([
      'you: first',
      'kubic: first answer',
      `you: ${long}`,
      `kubic: ${long}`,
      'you: last',
      'kubic: last answer',
    ]);
  });

  it('closes the card of a call that never got a result', async () => {
    const cwd = folder('cut');
    start({
      steps: [[fauxToolCall('bash', { command: 'sleep 30' })], 'never'],
    });
    const id = await editor.open(cwd);
    const prompt = editor.prompt(id, 'wait');
    await editor.until(() =>
      editor.cards(id).some(({ status }) => status === 'in_progress'),
    );
    await editor.cancel(id);
    await prompt;
    await restart();
    await editor.load(id, cwd);
    expect(editor.cards(id).map(({ status }) => status)).toEqual(['failed']);
  });

  it('refuses a session it does not know, whatever its name', async () => {
    start();
    const cwd = folder('unknown');
    for (const sessionId of ['nope', '../../etc', '']) {
      expect(await errorOf(editor.load(sessionId, cwd))).toMatchObject({
        code: -32002,
        data: { sessionId },
      });
      expect((await errorOf(editor.resume(sessionId, cwd))).code).toBe(-32002);
    }
  });

  it('refuses another folder than its own, and takes a link to its own', async () => {
    start({ steps: ['fine'] });
    const cwd = folder('mine');
    const id = await editor.open(cwd);
    await editor.prompt(id, 'hi');
    await restart();
    expect(await errorOf(editor.load(id, folder('other')))).toMatchObject({
      code: -32602,
      message: expect.stringContaining(cwd),
    });
    expect((await errorOf(editor.load(id, 'mine'))).code).toBe(-32602);
    const link = join(folder('links'), 'link');
    symlinkSync(cwd, link);
    await editor.load(id, link);
    expect(lines(id)).toEqual(['you: hi', 'kubic: fine']);
  });

  it('says so when another Kubic has the session open', async () => {
    start({ steps: ['fine'] });
    const cwd = folder('held');
    const id = await editor.open(cwd);
    await editor.prompt(id, 'hi');
    await restart();
    const lock = join(editor.sessionsRoot, id, 'lock.json');
    writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
    );
    expect(await errorOf(editor.load(id, cwd))).toMatchObject({
      code: -31000,
      message: expect.stringContaining('open in another Kubic'),
    });
    rmSync(lock);
    await editor.load(id, cwd);
  });

  it('sends the conversation again for a session that is open here', async () => {
    start({ steps: ['fine', 'word '.repeat(4_000)], tokensPerSecond: 2_000 });
    const cwd = folder('again');
    const id = await editor.open(cwd);
    await editor.prompt(id, 'hi');
    const before = lines(id).length;
    await editor.load(id, cwd);
    expect(lines(id).slice(before)).toEqual(['you: hi', 'kubic: fine']);
    // Resuming it has nothing to do.
    await editor.resume(id, cwd);
    expect(editor.booted).toHaveLength(1);

    const said = editor.text(id).length;
    const prompt = editor.prompt(id, 'talk');
    await editor.until(() => editor.text(id).length > said);
    expect((await errorOf(editor.load(id, cwd))).message).toContain(
      'answering a prompt',
    );
    await editor.cancel(id);
    expect(await prompt).toBe('cancelled');
  });
});

describe('session/resume', () => {
  it('sends nothing of the conversation, now or with the next answer', async () => {
    start({ steps: ['The first answer.'] });
    const cwd = folder('resume');
    const id = await editor.open(cwd);
    await editor.prompt(id, 'hi');
    let seen = '';
    await restart({
      steps: [
        (context) => {
          seen = JSON.stringify(context.messages);
          return fauxAssistantMessage('The second answer.');
        },
      ],
    });
    await editor.resume(id, cwd);
    expect(editor.updates).toEqual([]);
    await editor.prompt(id, 'go on');
    expect(lines(id)).toEqual(['kubic: The second answer.']);
    expect(seen).toContain('The first answer.');
  });
});

describe('session/close', () => {
  it('stops the prompt, and the session can be opened again at once', async () => {
    start({ steps: ['word '.repeat(4_000)], tokensPerSecond: 200 });
    const cwd = folder('close');
    const id = await editor.open(cwd);
    const prompt = editor.prompt(id, 'talk');
    await editor.until(() => editor.text(id).length > 0);
    const closed = editor.closeSession(id);
    const loaded = editor.load(id, cwd);
    expect(await prompt).toBe('cancelled');
    await closed;
    await loaded;
    expect(editor.booted).toHaveLength(2);
    await editor.closeSession(id);
    expect((await errorOf(editor.prompt(id, 'more'))).code).toBe(-32002);
  });

  it('succeeds for a session that is not open', async () => {
    start();
    await editor.initialize();
    await editor.closeSession('nope');
  });
});

describe('session/list', () => {
  it('lists the sessions of a folder by last use, a page at a time', async () => {
    const cwd = folder('list');
    start({ steps: Array.from({ length: 6 }, () => 'ok') });
    const ids: string[] = [];
    for (const name of ['a', 'b', 'c', 'd']) {
      const id = await editor.open(cwd);
      await editor.prompt(id, `task ${name}\nin detail`);
      ids.push(id);
    }
    await editor.prompt(await editor.open(folder('elsewhere')), 'not here');
    await editor.prompt(ids[0] as string, 'more');
    // Opened and never used: nothing to go back to.
    await editor.open(cwd);
    const first = await editor.list({ cwd });
    expect(first.sessions).toHaveLength(3);
    expect(first.sessions[0]).toEqual({
      sessionId: ids[0],
      cwd,
      title: 'task a',
      updatedAt: expect.stringMatching(/^\d{4}-.*Z$/u),
    });
    const rest = await editor.list({ cwd, cursor: first.nextCursor ?? null });
    expect(rest.nextCursor).toBeUndefined();
    expect(
      [...first.sessions, ...rest.sessions].map(({ title }) => title),
    ).toEqual(['task a', 'task d', 'task c', 'task b']);

    // The same after a restart, when the store has to say it all.
    await restart();
    const again = await editor.list({ cwd });
    expect(again.sessions.map(({ title }) => title)).toEqual([
      'task a',
      'task d',
      'task c',
    ]);
  });

  it('lists every folder without one, and none that is gone', async () => {
    start({ steps: ['ok', 'ok'] });
    const [kept, gone] = [folder('kept'), folder('gone')];
    for (const cwd of [kept, gone]) {
      await editor.prompt(await editor.open(cwd), 'hi');
    }
    await restart();
    expect((await editor.list()).sessions).toHaveLength(2);
    rmSync(gone, { recursive: true });
    expect((await editor.list()).sessions.map(({ cwd }) => cwd)).toEqual([
      kept,
    ]);
  });

  it('refuses a cursor it did not give and a relative folder', async () => {
    start();
    expect((await errorOf(editor.list({ cursor: 'x' }))).code).toBe(-32602);
    expect((await errorOf(editor.list({ cwd: 'here' }))).code).toBe(-32602);
    expect(await editor.list({ cwd: folder('empty') })).toEqual({
      sessions: [],
    });
  });
});

describe('the store', () => {
  it('is shared with kubic tui, and names the editor in the audit log', async () => {
    const cwd = folder('shared');
    start({ steps: ['ok'], flags: { dangerouslySkipApprovals: true } });
    const id = await editor.open(cwd);
    await editor.prompt(id, 'from the editor');
    const [row] = (await editor.booted[0]?.summarizeSessions?.()) ?? [];
    expect(row).toMatchObject({ id, state: 'live' });
    await editor.close();
    expect(
      await summarizeProjectSessions({
        sessionsRoot: editor.sessionsRoot,
        workspace: cwd,
      }),
    ).toMatchObject([{ id, title: 'from the editor', state: 'ready' }]);
    const posture = readFileSync(
      join(editor.sessionsRoot, id, 'posture.json'),
      'utf8',
    );
    expect(posture).toContain('acp');
    expect(posture).not.toContain('tui');
  });
});
