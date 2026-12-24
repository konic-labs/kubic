import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import type { EntryRecord } from '@kubic/agent/pi-boundary';
import { describe, expect, it } from 'vitest';
import { UpdateFeed } from './updates.js';

function feed(terminals = false) {
  const sent: SessionUpdate[] = [];
  const updates = new UpdateFeed({
    cwd: '/work',
    notices: false,
    terminals,
    readFile: () => undefined,
    send: (update) => sent.push(update),
  });
  const chunks = () =>
    sent.flatMap((update) =>
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content.type === 'text'
        ? [{ id: update.messageId, text: update.content.text }]
        : [],
    );
  return {
    updates,
    sent,
    chunks,
    said: () => chunks().map(({ text }) => text),
  };
}

const entry = (id: number, message: object): EntryRecord =>
  ({ id, conversationId: 1, kind: 'x', model: [message] }) as never;
const answer = (id: number, ...content: object[]) =>
  entry(id, { role: 'assistant', content, stopReason: 'stop' });
const text = (value: string) => ({ type: 'text', text: value });
const usage = (record: EntryRecord): KubicLaneEvent =>
  ({ type: 'usage', row: {}, entry: record }) as never;
const delta = (value: string, restarts?: true): KubicLaneEvent => ({
  type: 'message-delta',
  text: value,
  ...(restarts === undefined ? {} : { restarts }),
});

describe('the text of an answer', () => {
  it('is streamed, and the committed entry adds only what is missing', () => {
    const { updates, said } = feed();
    updates.apply(delta('Hel'));
    updates.apply(delta('lo'));
    updates.apply(usage(answer(1, text('Hello '), text('world'))));
    expect(said()).toEqual(['Hel', 'lo', ' world']);
  });

  it('is sent once, however often its entry comes', () => {
    const { updates, said } = feed();
    const record = answer(1, text('once'));
    updates.apply(usage(record));
    updates.catchUp([record]);
    updates.apply({
      type: 'snapshot',
      entries: [record, answer(2, text('missed'))],
      tools: [],
      compactions: [],
      usage: {} as never,
    });
    expect(said()).toEqual(['once', 'missed']);
  });

  it('starts a new message when the provider starts again', () => {
    const { updates, chunks } = feed();
    updates.apply(delta('The ans'));
    updates.apply(delta('An answer', true));
    updates.apply(usage(answer(1, text('An answer.'))));
    const [cut, again, rest] = chunks();
    expect([cut?.text, again?.text, rest?.text]).toEqual([
      'The ans',
      'An answer',
      '.',
    ]);
    expect(cut?.id).not.toBe(again?.id);
    expect(again?.id).toBe(rest?.id);
  });

  it('adds nothing to a stream the entry does not continue', () => {
    const { updates, said } = feed();
    updates.apply(delta('something else'));
    updates.apply(usage(answer(1, text('committed'))));
    expect(said()).toEqual(['something else']);
  });

  it('leaves out what the conversation held before', () => {
    const { updates, sent } = feed();
    const old = answer(1, text('old'));
    updates.seen([old]);
    updates.catchUp([old]);
    expect(sent).toEqual([]);
  });
});

describe('the cards of a turn', () => {
  const call = { type: 'toolCall', id: 'c1', name: 'ls', arguments: {} };
  const statuses = (sent: SessionUpdate[]) =>
    sent.flatMap((update) =>
      'toolCallId' in update
        ? [`${update.sessionUpdate} ${update.status}`]
        : [],
    );

  it('close when the turn ends before the call ran', () => {
    const { updates, sent } = feed();
    updates.apply(usage(answer(1, call)));
    updates.closeCalls();
    updates.closeCalls();
    expect(statuses(sent)).toEqual([
      'tool_call pending',
      'tool_call_update failed',
    ]);
  });

  it('never go back, whatever order the events come in', () => {
    const { updates, sent } = feed();
    const start: KubicLaneEvent = {
      type: 'tool-start',
      toolCallId: 'c1',
      toolName: 'ls',
      args: {},
    };
    const end: KubicLaneEvent = {
      type: 'tool-end',
      toolCallId: 'c1',
      toolName: 'ls',
      isError: false,
    };
    updates.apply(start);
    updates.apply(usage(answer(1, call)));
    updates.apply(end);
    updates.apply(start);
    updates.apply(end);
    expect(statuses(sent)).toEqual([
      'tool_call in_progress',
      'tool_call_update completed',
    ]);
  });

  it('show a result that came without its events', () => {
    const { updates, sent } = feed();
    updates.catchUp([
      answer(1, call),
      entry(2, {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'ls',
        isError: false,
        content: [text('a.txt')],
      }),
    ]);
    expect(statuses(sent)).toEqual([
      'tool_call pending',
      'tool_call_update completed',
    ]);
    expect(JSON.stringify(sent[1])).toContain('a.txt');
  });
});

describe('a command in an editor that draws terminals', () => {
  const call = (id: string, name = 'bash') => ({
    type: 'toolCall',
    id,
    name,
    arguments: { command: 'npm test', path: 'a.txt' },
  });
  const result = (id: string, body: string, isError = false) =>
    entry(Number(id.slice(1)) + 10, {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'bash',
      isError,
      content: [text(body)],
    });
  const terminal = [{ type: 'terminal', terminalId: 'c1' }];

  it('opens one, and fills it with what the command printed', () => {
    const { updates, sent } = feed(true);
    updates.catchUp([
      answer(1, call('c1')),
      result(
        'c1',
        '[bash exit 1 (bash), output truncated]\n--- stdout ---\none\n\u001b[31mtwo\u001b[0m\n--- stderr ---\nbad\n',
      ),
    ]);
    expect(sent[0]).toMatchObject({
      sessionUpdate: 'tool_call',
      content: terminal,
      _meta: { terminal_info: { terminal_id: 'c1', cwd: '/work' } },
    });
    expect(sent[1]).toEqual({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: terminal,
      _meta: {
        terminal_output: {
          terminal_id: 'c1',
          data: 'one\ntwo\nbad\n[output truncated]',
        },
        terminal_exit: { terminal_id: 'c1', exit_code: 1, signal: null },
      },
    });
  });

  it('gets its terminal back after an approval question', () => {
    const { updates, sent } = feed(true);
    updates.announce('c1', 'bash', {}, 'pending');
    updates.announce('c1', 'bash', {}, 'in_progress');
    expect(sent[1]).toMatchObject({ status: 'in_progress', content: terminal });
  });

  it('ends the terminal however the call ends', () => {
    const { updates, sent } = feed(true);
    updates.catchUp([
      answer(1, call('c1'), call('c2'), call('c3')),
      result('c1', '[bash exit 0 (bash)]\n(no output)\n'),
      result(
        'c2',
        '<harness>\n[error] Tool bash was aborted\n</harness>',
        true,
      ),
    ]);
    updates.closeCalls();
    const ended = sent.slice(3).map((update) => update._meta);
    expect(ended).toEqual([
      { terminal_exit: { terminal_id: 'c1', exit_code: 0, signal: null } },
      {
        terminal_output: {
          terminal_id: 'c2',
          data: '[error] Tool bash was aborted',
        },
        terminal_exit: { terminal_id: 'c2', exit_code: null, signal: null },
      },
      { terminal_exit: { terminal_id: 'c3', exit_code: null, signal: null } },
    ]);
  });

  it('is only for commands, and only for such an editor', () => {
    const drawn = feed(true);
    drawn.updates.catchUp([answer(1, call('c1', 'read'))]);
    const plain = feed();
    plain.updates.catchUp([answer(1, call('c1')), result('c1', 'out')]);
    for (const update of [...drawn.sent, ...plain.sent]) {
      expect(JSON.stringify(update)).not.toContain('terminal');
    }
  });
});
