// `kubic run --stream`: what a script reads while the run goes on.

import { fauxText, fauxToolCall } from '@kubic/agent/pi-boundary';
import { FakeExecutionEnv } from '@kubic/exec/test-support/fake-env';
import type { RunStreamEvent } from '@kubic/host/run';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { runHeadlessPrompt } from '../../src/run/command.js';
import { fauxModels } from '../fixtures/faux-lane.js';

describe('the event stream of a headless run', () => {
  it('reports each message, tool call and response as it happens', async () => {
    const events: RunStreamEvent[] = [];
    const env = new FakeExecutionEnv({}, { allowUnscripted: true });
    const { models } = fauxModels([
      [
        fauxText('Looking first.'),
        fauxToolCall('bash', { command: 'echo hi' }, { id: 'call-1' }),
        fauxToolCall('read', { path: 'missing.txt' }, { id: 'call-2' }),
      ],
      'All done.',
    ]);
    const result = await runHeadlessPrompt(
      'do it',
      { events: (event) => events.push(event) },
      { sessionsRoot: tempDir('kubic-run-stream-'), env, models },
    );
    expect(result.terminus).toBe('completed');
    expect(events[0]).toEqual({
      type: 'start',
      sessionId: result.sessionId,
      model: result.model,
    });
    const at = (type: string, id?: string): number =>
      events.findIndex(
        (event) =>
          event.type === type &&
          (id === undefined || ('id' in event && event.id === id)),
      );
    expect(events[at('message')]).toEqual({
      type: 'message',
      text: 'Looking first.',
    });
    expect(events[at('tool_start', 'call-1')]).toEqual({
      type: 'tool_start',
      id: 'call-1',
      name: 'bash',
      args: { command: 'echo hi' },
    });
    expect(events[at('tool_end', 'call-1')]).toEqual({
      type: 'tool_end',
      id: 'call-1',
      name: 'bash',
      ok: true,
      durationMs: expect.any(Number),
      output: expect.stringContaining('[bash exit 0'),
    });
    expect(events[at('tool_end', 'call-2')]).toMatchObject({
      name: 'read',
      output: expect.stringContaining('error not_found'),
    });
    expect(at('message')).toBeLessThan(at('tool_start', 'call-1'));
    expect(at('tool_start', 'call-1')).toBeLessThan(at('tool_end', 'call-1'));
    const usage = events.filter((event) => event.type === 'usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]).toEqual({
      type: 'usage',
      model: result.model,
      input: expect.any(Number),
      output: expect.any(Number),
      cacheRead: expect.any(Number),
      cacheWrite: expect.any(Number),
      costUsd: expect.any(Number),
    });
    expect(events.filter((event) => event.type === 'message').at(-1)).toEqual({
      type: 'message',
      text: 'All done.',
    });
  });
});
