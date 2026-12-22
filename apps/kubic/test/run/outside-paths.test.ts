// What the read tools say about a path outside the workspace: the session's own
// saved command output opens, and any other path is named for what it is.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { NodeExecutionEnv } from '@kubic/exec/env';
import { parseTrajectoryExportJSON } from '@kubic/trajectory/schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { runHeadlessPrompt } from '../../src/run/command.js';

beforeEach(() => {
  vi.stubEnv('KUBIC_NO_NOTICE', '1');
  vi.stubEnv('KUBIC_PROVIDER', 'faux');
});
afterEach(() => vi.unstubAllEnvs());

function workspace() {
  const sessionsRoot = tempDir('outside-root-');
  const ws = tempDir('outside-ws-');
  // Runs one tool call and returns the text the model got for it.
  const call = async (tool: string, args: object, resume?: string) => {
    const result = await runHeadlessPrompt(
      `faux:tool ${tool} ${JSON.stringify(args)}`,
      resume === undefined ? {} : { sessionId: resume },
      {
        sessionsRoot,
        env: new NodeExecutionEnv(ws),
        modelsCwd: ws,
        warn: () => undefined,
      },
    );
    const file = join(sessionsRoot, result.sessionId, 'trajectory.json');
    const { observations } = parseTrajectoryExportJSON(
      readFileSync(file, 'utf8'),
    );
    return {
      id: result.sessionId,
      text: JSON.stringify(observations.at(-1)),
    };
  };
  return { ws, call };
}

it('read and grep open the output file bash names', async () => {
  const { call } = workspace();
  const bash = await call('bash', { command: 'seq 1 40000' });
  const saved = /full output: ([^\]\\"]+)/u.exec(bash.text)?.[1] ?? '';
  expect(saved).toContain('spill');
  const read = await call(
    'read',
    { path: saved, offset: 7, limit: 2 },
    bash.id,
  );
  expect(read.text).toContain('lines 7-8 of');
  const grep = await call('grep', { pattern: '^12345$', root: saved }, bash.id);
  expect(grep.text).toContain('1 match');
  // Another session's output is not this one's to open.
  const other = await call('read', { path: saved, limit: 1 });
  expect(other.text).toContain('outside the workspace');
});

it('ls, find and grep look inside the folder of saved output', async () => {
  const { call } = workspace();
  const bash = await call('bash', { command: 'seq 1 40000' });
  const saved = /full output: ([^\]\\"]+)/u.exec(bash.text)?.[1] ?? '';
  const folder = dirname(saved);
  const ls = await call('ls', { path: folder }, bash.id);
  expect(ls.text).toContain(basename(saved));
  const find = await call(
    'find',
    { root: folder, nameContains: '*.log' },
    bash.id,
  );
  expect(find.text).toContain(basename(saved));
  const grep = await call(
    'grep',
    { pattern: '^12345$', root: folder },
    bash.id,
  );
  expect(grep.text).toContain('1 match');
});

it('says that a path is outside the workspace, not that it is missing', async () => {
  const { call } = workspace();
  const file = join(tempDir('outside-there-'), 'out.txt');
  writeFileSync(file, 'here\n');
  const said = 'is outside the workspace, where the file tools do not reach';
  expect((await call('read', { path: file })).text).toContain(
    `read: ${file} ${said}`,
  );
  expect((await call('ls', { path: '/etc' })).text).toContain(
    `ls: /etc ${said}`,
  );
  for (const tool of ['grep', 'find']) {
    const args = tool === 'grep' ? { pattern: 'x' } : {};
    expect((await call(tool, { root: '/etc', ...args })).text).toContain(
      `${tool}: /etc ${said}`,
    );
  }
});

it('reads a path written as if the workspace were the root', async () => {
  const { ws, call } = workspace();
  writeFileSync(join(ws, 'notes.txt'), 'found\n');
  expect((await call('read', { path: '/notes.txt' })).text).toContain('found');
});
