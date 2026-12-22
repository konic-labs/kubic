// `[verify] repair`: a gate that fails when the model says it is done goes
// back to the model with its output, a set number of times. Faux provider
// only (scripted replies, real tool calls), temp workspaces, zero network.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@kubic/agent/pi-boundary';
import { fauxToolUse } from '@kubic/agent/test-support/lane-harness';
import { NodeExecutionEnv } from '@kubic/exec/env';
import { parseTrajectoryExportJSON } from '@kubic/trajectory/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { runHeadlessPrompt } from '../../src/run/command.js';
import type { HeadlessRunDeps } from '../../src/run/options.js';

beforeEach(() => {
  vi.stubEnv('KUBIC_NO_NOTICE', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// The gate counts its runs, and passes once done.txt says so.
const GATE =
  'echo x >> gate-runs; grep -q right done.txt || { echo "want right, got $(cat done.txt)"; exit 3; }';

const write = (content: string) =>
  fauxToolUse([fauxToolCall('write', { path: 'done.txt', content })]);

async function run(
  verify: HeadlessRunDeps['verify'],
  replies: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0],
  options: Parameters<typeof runHeadlessPrompt>[1] = {},
) {
  const dir = tempDir('repair-');
  const sent: string[] = [];
  const faux = fauxProvider({
    provider: 'faux',
    models: [{ id: 'small', contextWindow: 120000 }],
  });
  faux.setResponses(
    replies.map((reply) => (context, ...rest) => {
      sent.push(JSON.stringify(context.messages.slice(-1)));
      return typeof reply === 'function' ? reply(context, ...rest) : reply;
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const result = await runHeadlessPrompt('write done.txt', options, {
    sessionsRoot: tempDir('repair-sessions-'),
    models,
    env: new NodeExecutionEnv(dir),
    ...(verify === undefined ? {} : { verify }),
  });
  const exported = parseTrajectoryExportJSON(
    readFileSync(result.trajectoryRef as string, 'utf8'),
  );
  const gateRuns = existsSync(join(dir, 'gate-runs'))
    ? readFileSync(join(dir, 'gate-runs'), 'utf8').length / 2
    : 0;
  return { result, sent, gateRuns, labels: exported.eval.labels };
}

const done = fauxAssistantMessage('done');

describe('a failed gate goes back to the model', () => {
  it('with its command, exit code and output, and the fix is checked', async () => {
    const { result, sent, labels, gateRuns } = await run(
      { commands: { tests: GATE }, repair: 2 },
      [write('wrong'), done, write('right'), fauxAssistantMessage('fixed')],
    );
    expect(result.terminus).toBe('completed');
    expect(result.summary).toBe('fixed');
    expect(sent).toHaveLength(4);
    expect(sent[2]).toContain('want right, got wrong');
    expect(sent[2]).toContain('exit code 3');
    expect(labels['signal:tests']).toBe('pass');
    expect(labels['verify:repairs']).toBe('1');
    // Once before the repair, once after: the last verdict is not run again.
    expect(gateRuns).toBe(2);
  });

  it('no more often than the limit, and the verdict stays a fail', async () => {
    const { result, sent, labels } = await run(
      { commands: { tests: GATE }, repair: 2 },
      [write('wrong'), done, done, done, fauxAssistantMessage('not reached')],
    );
    expect(result.terminus).toBe('completed');
    expect(sent).toHaveLength(4);
    expect(labels['signal:tests']).toBe('fail');
    expect(labels['verify:repairs']).toBe('2');
  });

  it('not at all when it passes', async () => {
    const { sent, labels } = await run(
      { commands: { tests: GATE }, repair: 2 },
      [write('right'), done],
    );
    expect(sent).toHaveLength(2);
    expect(labels['signal:tests']).toBe('pass');
    expect(labels['verify:repairs']).toBeUndefined();
  });

  it.each([undefined, 0])('never with repair = %s', async (repair) => {
    const { sent, labels } = await run(
      {
        commands: { tests: GATE },
        ...(repair === undefined ? {} : { repair }),
      },
      [write('wrong'), done, fauxAssistantMessage('not reached')],
    );
    expect(sent).toHaveLength(2);
    expect(labels['signal:tests']).toBe('fail');
  });

  it('within the turn limit of the run', async () => {
    const { result } = await run(
      { commands: { tests: GATE }, repair: 5 },
      [write('wrong'), done, done, done, done, done, done],
      { maxTurns: 3 },
    );
    expect(result.terminus).toBe('turn_limit');
  });

  it('without the secrets a gate prints', async () => {
    const key = `sk-ant-api03-${'a1B2'.repeat(24)}`;
    const { sent } = await run(
      { commands: { tests: `echo key ${key}; exit 1` }, repair: 1 },
      [write('wrong'), done, done],
    );
    expect(sent[2]).toContain('key ');
    expect(sent[2]).not.toContain(key);
  });

  it('with the end of a long output only', async () => {
    const { sent } = await run(
      { commands: { tests: 'seq 1 50000; exit 1' }, repair: 1 },
      [write('wrong'), done, done],
    );
    expect(sent[2]).toContain('50000');
    expect((sent[2] ?? '').length).toBeLessThan(8_000);
  });
});

it('stops a gate that is still running at the time limit of the run', async () => {
  const started = Date.now();
  await run(
    { commands: { tests: 'sleep 30' }, repair: 1, timeoutMs: 3_000 },
    [write('wrong'), done, done],
    { timeoutMs: 1_500 },
  );
  // The gate inside the run ends with it; the closing one has its own bound.
  expect(Date.now() - started).toBeLessThan(9_000);
});
