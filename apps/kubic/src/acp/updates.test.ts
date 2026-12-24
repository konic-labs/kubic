import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { KubicLaneEvent } from '@kubic/agent/lane/events';
import type { EntryRecord } from '@kubic/agent/pi-boundary';
import { describe, expect, it } from 'vitest';
import { UpdateFeed } from './updates.js';

function feed() {
  const sent: SessionUpdate[] = [];
  const updates = new UpdateFeed({
    cwd: '/work',
    notices: false,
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
