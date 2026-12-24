// One process, several projects: each session runs on its own folder's
// config, trust and journal, and the folder the process sits in is never used.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@kubic/agent/pi-boundary';
import { FileJournalStore } from '@kubic/exec/journal';
import { ProjectTrustStore, projectTrustStorePath } from '@kubic/host/config';
import { afterEach, describe, expect, it } from 'vitest';
import type { AcpCommandOptions } from '../../src/cli/context.js';
import { loadCliConfig } from '../../src/config/load.js';
import { acpBootOptions } from '../../src/runners/acp.js';
import { choose, Editor, errorOf, folder } from '../fixtures/acp-editor.js';
import type { FauxStep } from '../fixtures/faux-lane.js';

let editor: Editor;
const trusted: string[] = [];
const store = () => new ProjectTrustStore(projectTrustStorePath(homedir()));

function project(name: string, config: string, trust: boolean): string {
  const cwd = folder(name);
  mkdirSync(join(cwd, '.kubic'));
  writeFileSync(join(cwd, '.kubic', 'config.toml'), config);
  if (trust) {
    store().set(cwd, true);
    trusted.push(cwd);
  }
  return cwd;
}

afterEach(async () => {
  await editor.close();
  for (const cwd of trusted.splice(0)) store().set(cwd, false);
});

const pathsOf = (id: string): string[] =>
  new FileJournalStore(join(editor.sessionsRoot, id, 'journal'))
    .entries()
    .map(({ path }) => path);

describe('two sessions in two projects', () => {
  it('each keep to their own folder, config and audit sinks', async () => {
    const rows = join(folder('audit'), 'rows.jsonl');
    const open = project(
      'open',
      `[approvals]\nautoApprove = ["destructive-shell"]\n\n[[audit]]\nsink = "file"\nlevel = "all"\ntarget = "${rows}"\n`,
      true,
    );
    const strict = folder('strict');
    for (const cwd of [open, strict]) {
      writeFileSync(join(cwd, 'old.txt'), 'old');
    }
    // One script serves both sessions, so every answer depends on the
    // request alone: the call first, then the end.
    const work: FauxStep = (context) => {
      const last = context.messages.at(-1) as { role?: string };
      return last.role === 'toolResult'
        ? fauxAssistantMessage('done')
        : fauxAssistantMessage(
            [
              fauxToolCall('bash', { command: 'rm -rf old.txt; pwd > here' }),
              fauxToolCall('write', { path: 'acp-new.txt', content: 'new' }),
            ],
            { stopReason: 'toolUse' },
          );
    };
    editor = new Editor({
      steps: Array.from({ length: 4 }, () => work),
      answer: choose('Allow once'),
    });
    const [a, b] = await Promise.all([editor.open(open), editor.open(strict)]);
    expect(
      await Promise.all([editor.prompt(a, 'go'), editor.prompt(b, 'go')]),
    ).toEqual(['end_turn', 'end_turn']);
    for (const cwd of [open, strict]) {
      expect(readFileSync(join(cwd, 'here'), 'utf8').trim()).toBe(cwd);
      expect(existsSync(join(cwd, 'acp-new.txt'))).toBe(true);
      expect(existsSync(join(cwd, 'old.txt'))).toBe(false);
    }
    expect(existsSync(join(process.cwd(), 'acp-new.txt'))).toBe(false);
    expect(existsSync(join(process.cwd(), 'here'))).toBe(false);
    // The first project approves such a command itself; the other one asks.
    expect(editor.asks.map(({ sessionId }) => sessionId)).toEqual([b]);
    const audited = readFileSync(rows, 'utf8');
    expect(audited).toContain(a);
    expect(audited).not.toContain(b);
  });
});

describe('a project that is refused', () => {
  it('names the reason and the fix, and the next session opens', async () => {
    const cwd = project('untrusted', '[model]\nprovider = "faux"\n', false);
    editor = new Editor({ steps: ['fine'] });
    const refused = await errorOf(editor.open(cwd));
    expect(refused.code).toBe(-31000);
    expect(refused.message).toContain('kubic trust');
    const broken = project('broken', '[policy]\nbogus_key = 1\n', true);
    expect((await errorOf(editor.open(broken))).message).toContain('bogus_key');
    const id = await editor.open(folder('plain'));
    expect(await editor.prompt(id, 'hi')).toBe('end_turn');
  });
});

describe('the journal of an editor session', () => {
  it("holds the agent's changes and never the user's own", async () => {
    const cwd = folder('own');
    writeFileSync(join(cwd, 'mine.txt'), 'first');
    editor = new Editor({
      steps: [
        [fauxToolCall('bash', { command: 'echo one > one.txt' })],
        'done',
        [fauxToolCall('bash', { command: 'echo two > two.txt' })],
        'done',
      ],
    });
    const id = await editor.open(cwd);
    await editor.prompt(id, 'one');
    writeFileSync(join(cwd, 'mine.txt'), 'edited in the editor');
    writeFileSync(join(cwd, 'saved.txt'), 'new in the editor');
    await editor.prompt(id, 'two');
    writeFileSync(join(cwd, 'mine.txt'), 'edited once more');
    rmSync(join(cwd, 'saved.txt'));
    await editor.close();
    expect(pathsOf(id).sort()).toEqual(['one.txt', 'two.txt']);
  });
});

describe('the boot options of an editor session', () => {
  const optionsFor = (config: string, flags: AcpCommandOptions = {}) => {
    const cwd = project('options', config, true);
    const loaded = loadCliConfig({ cwd });
    expect(loaded.error).toBeUndefined();
    return {
      cwd,
      loaded,
      options: acpBootOptions(loaded, flags, cwd, undefined),
    };
  };

  it('wait ten minutes for an answer unless the config says otherwise', () => {
    editor = new Editor();
    expect(optionsFor('').options.approvals?.maxPendingMs).toBe(600_000);
    expect(
      optionsFor('[approvals]\nmaxPendingMs = 5000\n').options.approvals
        ?.maxPendingMs,
    ).toBe(5_000);
  });

  it('name the folder everywhere one is read from', () => {
    editor = new Editor();
    const { cwd, options } = optionsFor('', { role: 'reviewer' });
    expect(options).toMatchObject({
      env: { cwd },
      modelsCwd: cwd,
      skills: { cwd },
      roles: { cwd },
      role: 'reviewer',
    });
  });

  it('leave a stored session its model, but not where one is fixed', () => {
    editor = new Editor();
    const { cwd, loaded } = optionsFor(
      '[model]\nprovider = "faux"\nid = "small"\n',
    );
    const { runtime } = loaded;
    if (runtime === undefined) throw new Error('the config was refused');
    const fixed = {
      ...loaded,
      runtime: { ...runtime, modelSource: 'enterprise' as const },
    };
    const kept = (config: typeof loaded, sessionId?: string) =>
      acpBootOptions(config, {}, cwd, undefined, sessionId).keepsModel === true;
    expect(kept(loaded)).toBe(false);
    expect(kept(loaded, 'stored')).toBe(true);
    expect(kept(fixed, 'stored')).toBe(false);
  });
});
