// `kubic acp` as a process: the protocol alone on standard output, and an end
// for every way an editor can leave.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { StoredSessions } from '@kubic/host/sessions';
import { describe, expect, it } from 'vitest';
import { runAcpCommand } from '../../src/acp/command.js';
import { openAcpFolder } from '../../src/runners/acp.js';
import { folder } from '../fixtures/acp-editor.js';
import { fauxModels } from '../fixtures/faux-lane.js';
import { waitFor } from '../fixtures/wait.js';

function serve() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const events = new EventEmitter();
  const text = { out: '', err: '' };
  stdout.on('data', (chunk) => {
    text.out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    text.err += String(chunk);
  });
  const log = (line: string): void => {
    stderr.write(`${line}\n`);
  };
  const { models } = fauxModels(['hello']);
  const sessionsRoot = folder('sessions');
  const done = runAcpCommand({
    version: '0.0.0-test',
    stdin,
    stdout,
    stderr,
    events,
    log,
    isDirectory: () => true,
    stored: new StoredSessions(sessionsRoot),
    openFolder: (cwd) =>
      openAcpFolder({ out: log, debug: log }, {}, cwd, {
        models,
        sessionsRoot,
      }),
  });
  let id = 0;
  // One request by hand; resolves with the answer's line.
  const request = async (method: string, params: unknown) => {
    id += 1;
    const mine = id;
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`,
    );
    const answer = () => lines().find((line) => line.id === mine);
    await waitFor(() => answer() !== undefined);
    return answer() as { result?: Record<string, unknown>; error?: unknown };
  };
  // Throws on a line that is not JSON: nothing else may be on this stream.
  const lines = () =>
    text.out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { jsonrpc: string; id?: number });
  return { stdin, stdout, events, text, done, request, lines };
}

const HELLO = { protocolVersion: 1, clientCapabilities: {} };

describe('kubic acp', () => {
  it('serves a prompt, keeps stray output off the stream, and ends with the input', async () => {
    const agent = serve();
    await agent.request('initialize', HELLO);
    const opened = await agent.request('session/new', {
      cwd: folder('stdio'),
      mcpServers: [],
    });
    // What a `console.log` somewhere in the process comes down to.
    agent.stdout.write('stray line\n');
    const answer = await agent.request('session/prompt', {
      sessionId: opened.result?.sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    });
    expect(answer.result).toEqual({ stopReason: 'end_turn' });
    expect(agent.lines().every((line) => line.jsonrpc === '2.0')).toBe(true);
    expect(agent.text.out).toContain('hello');
    expect(agent.text.err).toContain('stray line');
    agent.stdin.end();
    expect(await agent.done).toEqual({ exitCode: 0 });
    // The stream belongs to the process again.
    agent.stdout.write('after\n');
    expect(agent.text.out).toContain('after');
  });

  it.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
    ['SIGHUP', 129],
  ])('ends on %s with exit code %i', async (signal, exitCode) => {
    const agent = serve();
    await agent.request('initialize', HELLO);
    agent.events.emit(signal);
    expect(await agent.done).toEqual({ exitCode });
    expect(agent.events.listenerCount(signal)).toBe(0);
  });

  it('reports an error nothing caught, and ends with 1', async () => {
    const agent = serve();
    await agent.request('initialize', HELLO);
    agent.events.emit('uncaughtException', new Error('boom'));
    expect(await agent.done).toEqual({ exitCode: 1 });
    expect(agent.text.err).toContain('kubic acp crashed: Error: boom');
  });

  it('answers a line that is not JSON and goes on', async () => {
    const agent = serve();
    agent.stdin.write('hello?\n');
    const answer = await agent.request('initialize', HELLO);
    expect(answer.result).toMatchObject({ protocolVersion: 1 });
    expect(agent.lines()[0]).toMatchObject({ error: { code: -32700 } });
    agent.stdin.end();
    await agent.done;
  });
});
