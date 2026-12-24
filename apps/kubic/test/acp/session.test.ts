// `kubic acp` with a scripted editor: a session opened, prompted and answered.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@kubic/agent/pi-boundary';
import { afterEach, describe, expect, it } from 'vitest';
import {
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

describe('initialize', () => {
  it('answers with version 1 and what this version of the agent can do', async () => {
    const answer = await start().initialize();
    expect(answer).toEqual({
      protocolVersion: 1,
      agentInfo: { name: 'kubic', title: 'Kubic', version: '0.0.0-test' },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { list: {}, resume: {}, close: {} },
      },
      authMethods: [],
    });
  });

  it('answers a client that asks for a newer version with version 1', async () => {
    expect((await start().initialize(2)).protocolVersion).toBe(1);
  });

  it('refuses a session before it', async () => {
    const refused = await errorOf(
      start().agent.request('session/new', { cwd: '/tmp', mcpServers: [] }),
    );
    expect(refused.code).toBe(-32600);
  });
});

describe('session/new', () => {
  it('refuses a relative folder and one that does not exist', async () => {
    start();
    expect(await errorOf(editor.open('some/where'))).toMatchObject({
      code: -32602,
      message: expect.stringContaining('absolute path'),
    });
    expect(await errorOf(editor.open('/really/missing'))).toMatchObject({
      code: -32602,
      message: expect.stringContaining('/really/missing'),
    });
  });

  it('accepts the MCP servers of the editor and says they are not started', async () => {
    start({ steps: ['hello'] });
    const id = await editor.open(folder('mcp'), [
      { name: 'docs', command: '/bin/false', args: [], env: [] },
    ]);
    await editor.prompt(id, 'hi');
    const text = editor.text(id);
    expect(text).toMatch(/does not start the MCP servers .*\(docs\)/u);
    expect(text).toContain('hello');
  });

  it('says it as a notice where the editor shows notices', async () => {
    start({ steps: ['hello'], capabilities: { session: { notices: {} } } });
    const id = await editor.open(folder('mcp'), [
      { name: 'docs', command: '/bin/false', args: [], env: [] },
    ]);
    await editor.prompt(id, 'hi');
    expect(editor.text(id)).toBe('hello');
    expect(editor.kind(id, 'notice')).toEqual([
      {
        sessionUpdate: 'notice',
        severity: 'warning',
        title: expect.stringContaining('docs'),
      },
    ]);
  });
});

describe('session/prompt', () => {
  it('names the session after its first prompt, once', async () => {
    start({ steps: ['one', 'two'] });
    const id = await editor.open(folder('title'));
    await editor.prompt(id, 'Fix the cart\nand test it');
    await editor.prompt(id, 'something else');
    expect(
      editor
        .of(id)
        .filter(({ sessionUpdate }) => sessionUpdate === 'session_info_update'),
    ).toEqual([
      {
        sessionUpdate: 'session_info_update',
        title: 'Fix the cart',
        updatedAt: expect.any(String),
      },
    ]);
  });

  it('never sends a provider key, wherever it turns up', async () => {
    const key = 'sk-live-0123456789abcdef';
    start({
      secrets: [key],
      steps: [
        [fauxToolCall('bash', { command: `rm -rf x; echo ${key}` })],
        `it is ${key}`,
      ],
    });
    const id = await editor.open(folder('secret'));
    await editor.prompt(id, `my key is ${key}`);
    expect(editor.asks).toHaveLength(1);
    expect(JSON.stringify(editor.asks)).not.toContain(key);
    expect(JSON.stringify(editor.updates)).not.toContain(key);
    expect(editor.text(id)).toContain('it is ');
  });

  it('sends the answer once, then the stop reason', async () => {
    start({ steps: ['The answer is 42.'] });
    const id = await editor.open(folder('echo'));
    expect(await editor.prompt(id, 'question')).toBe('end_turn');
    expect(editor.text(id)).toBe('The answer is 42.');
    expect(editor.log.at(-1)).toBe('answered end_turn');
  });

  it('streams the answer in pieces that share one message', async () => {
    const answer = 'one two three four five six seven eight nine ten '.repeat(
      4,
    );
    start({ steps: [answer], tokensPerSecond: 200 });
    const id = await editor.open(folder('stream'));
    await editor.prompt(id, 'count');
    const chunks = editor.chunks(id);
    expect(chunks.length).toBeGreaterThan(1);
    expect(editor.text(id)).toBe(answer);
    expect(new Set(chunks.map(({ messageId }) => messageId)).size).toBe(1);
  });

  it('keeps two prompts apart when the second comes early', async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    start({
      steps: [
        async () => {
          await held;
          return fauxAssistantMessage('first');
        },
        'second',
      ],
    });
    const id = await editor.open(folder('two'));
    const first = editor.prompt(id, 'one');
    const second = editor.prompt(id, 'two');
    release();
    expect(await Promise.all([first, second])).toEqual([
      'end_turn',
      'end_turn',
    ]);
    expect(editor.text(id)).toBe('firstsecond');
  });

  it('answers a cut answer with max_tokens', async () => {
    start({
      steps: [
        () => fauxAssistantMessage('half an ans', { stopReason: 'length' }),
      ],
    });
    const id = await editor.open(folder('cut'));
    expect(await editor.prompt(id, 'long')).toBe('max_tokens');
  });

  it('refuses an unknown session, naming it', async () => {
    start();
    await editor.initialize();
    expect(await errorOf(editor.prompt('nope', 'hi'))).toMatchObject({
      code: -32002,
      data: { sessionId: 'nope' },
    });
  });

  it('refuses content it did not say it takes, and goes on', async () => {
    start({ steps: ['fine'] });
    const id = await editor.open(folder('content'));
    const refused = await errorOf(
      editor.prompt(id, [{ type: 'audio', data: '', mimeType: 'audio/wav' }]),
    );
    expect(refused).toMatchObject({
      code: -32602,
      message: expect.stringContaining("'audio'"),
    });
    expect(await editor.prompt(id, 'hi')).toBe('end_turn');
  });

  it('answers a failed turn with the reason', async () => {
    start({
      steps: [
        () =>
          fauxAssistantMessage('', {
            stopReason: 'error',
            errorMessage: 'invalid_request_error: no such model',
          }),
      ],
    });
    const id = await editor.open(folder('fail'));
    expect(await errorOf(editor.prompt(id, 'hi'))).toMatchObject({
      code: -31000,
      message: expect.stringContaining('no such model'),
    });
  });
});

describe('tool calls', () => {
  it('shows an edit from start to end, with the whole change', async () => {
    const cwd = folder('edit');
    writeFileSync(join(cwd, 'a.txt'), 'one\ntwo\nthree\n');
    start({
      steps: [
        [fauxToolCall('edit', { path: 'a.txt', oldText: 'two', newText: '2' })],
        'done',
      ],
    });
    const id = await editor.open(cwd);
    await editor.prompt(id, 'change it');
    const [card] = editor.cards(id);
    expect(card).toMatchObject({
      title: 'Edit a.txt',
      kind: 'edit',
      status: 'completed',
      locations: [{ path: join(cwd, 'a.txt') }],
      content: [
        {
          type: 'diff',
          path: join(cwd, 'a.txt'),
          oldText: 'one\ntwo\nthree\n',
          newText: 'one\n2\nthree\n',
        },
      ],
    });
    const call = card?.toolCallId;
    expect(editor.conversation).toEqual([
      'session_info_update',
      `tool_call ${call} pending`,
      `tool_call_update ${call} in_progress`,
      `tool_call_update ${call} completed`,
      'agent_message_chunk',
      'answered end_turn',
    ]);
  });

  it('shows a new file as one, and a command with its output', async () => {
    const cwd = folder('new');
    start({
      steps: [
        [fauxToolCall('write', { path: 'src/new.ts', content: 'let a;\n' })],
        [fauxToolCall('bash', { command: "echo 'a ``` b'; exit 3" })],
        'done',
      ],
    });
    const id = await editor.open(cwd);
    await editor.prompt(id, 'write it');
    const [write, bash] = editor.cards(id);
    expect(write).toMatchObject({
      title: 'Write src/new.ts',
      status: 'completed',
      content: [{ type: 'diff', oldText: null, newText: 'let a;\n' }],
    });
    expect(bash).toMatchObject({
      title: "echo 'a ``` b'; exit 3",
      kind: 'execute',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: expect.stringMatching(/^````\n[\s\S]*a ``` b[\s\S]*\n````$/u),
          },
        },
      ],
    });
  });

  it('shows a refused call as failed, with the reason', async () => {
    start({
      steps: [
        [fauxToolCall('write', { path: '../out.txt', content: 'x' })],
        'done',
      ],
    });
    const id = await editor.open(folder('refused'));
    await editor.prompt(id, 'write outside');
    expect(editor.asks).toEqual([]);
    const [card] = editor.cards(id);
    expect(card?.status).toBe('failed');
    expect(JSON.stringify(card?.content)).toContain('outside the workspace');
    expect(JSON.stringify(card?.content)).not.toContain('<harness>');
  });
});
