// `kubic setup`. The prompt frame is
// faked: every question the wizard asks is answered from a script.

import { EXIT_CANCELLED } from '@kubic/core/cli/exit-codes';
import { createLineLogger } from '@kubic/core/cli/logger';
import type { SelectChoice } from '@kubic/core/cli/prompt';
import { describe, expect, it } from 'vitest';
import {
  runSetupCommand,
  type SetupDeps,
  type SetupProviderChoice,
} from './setup-cli.js';

const ANTHROPIC: SetupProviderChoice = {
  id: 'anthropic',
  auth: 'ANTHROPIC_API_KEY',
  models: [
    {
      id: 'sonnet',
      contextWindow: 200_000,
      thinking: ['off', 'low', 'medium', 'high'],
    },
    { id: 'haiku', contextWindow: 200_000, thinking: ['off'] },
  ],
};
const OPENAI: SetupProviderChoice = {
  id: 'openai',
  auth: 'OPENAI_API_KEY',
  models: [{ id: 'gpt-x', contextWindow: 400_000, thinking: ['off', 'high'] }],
};

const KEYLESS_ANTHROPIC = { ...ANTHROPIC, auth: 'ANTHROPIC_API_KEY' };
const KEYLESS_OPENAI = { ...OPENAI, auth: 'OPENAI_API_KEY' };

type Answer = string | boolean | null;

function rig(
  answers: Answer[],
  overrides: Partial<SetupDeps> = {},
): {
  deps: SetupDeps;
  asked: string[];
  steps: string[];
  stored: string[];
  written: () => string | undefined;
  ended: () => string | undefined;
  errors: string[];
} {
  const asked: string[] = [];
  const steps: string[] = [];
  const errors: string[] = [];
  const stored: string[] = [];
  let written: string | undefined;
  let ended: string | undefined;
  const next = (): Answer =>
    answers.length === 0 ? null : (answers.shift() as Answer);
  const deps: SetupDeps = {
    out: () => {},
    logger: createLineLogger((line) =>
      errors.push(line.replace(/^error: /u, '')),
    ),

    interactive: true,
    ui: async () => ({
      intro: (title: string) => steps.push(`intro ${title}`),
      step: (message: string) => steps.push(message),
      select: async <T extends string>(
        message: string,
        choices: readonly SelectChoice<T>[],
        initial?: T,
      ) => {
        asked.push(
          `${message} [${choices.map((c) => c.value).join(',')}] ${initial ?? '-'}`,
        );
        return next() as T | null;
      },
      confirm: async (message: string) => {
        asked.push(`confirm ${message}`);
        return next() as boolean | null;
      },
      secret: async (message: string) => {
        asked.push(`secret ${message}`);
        return next() as string | null;
      },
      outro: (message: string) => {
        ended = `outro ${message}`;
      },
      cancel: (message: string) => {
        ended = `cancel ${message}`;
      },
    }),
    providers: [ANTHROPIC],
    keys: {
      place: 'the test keychain',
      providers: async () => [KEYLESS_ANTHROPIC, KEYLESS_OPENAI],
      store: (variable, key) => {
        stored.push(`${variable}=${key}`);
      },
    },
    configPath: '/home/me/.kubic/config.toml',
    readConfig: () => undefined,
    writeConfig: (text: string) => {
      written = text;
    },
    ...overrides,
  };
  return {
    deps,
    asked,
    steps,
    stored,
    written: () => written,
    ended: () => ended,
    errors,
  };
}

describe('kubic setup', () => {
  it("preselects the provider's suggested model when no model is current", async () => {
    const r = rig(['haiku', 'high'], {
      providers: [{ ...ANTHROPIC, suggested: 'haiku' }],
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked[0]).toBe('Default model [sonnet,haiku] haiku');
  });

  it('one detected provider: model and thinking, then saves [model]', async () => {
    const r = rig(['sonnet', 'high']);
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.steps).toEqual([
      'intro kubic setup',
      'Provider  anthropic — key from ANTHROPIC_API_KEY',
    ]);
    expect(r.asked).toEqual([
      'Default model [sonnet,haiku] -',
      'Thinking level [off,low,medium,high] medium',
    ]);
    expect(r.written()).toBe(
      '[model]\nprovider = "anthropic"\nid = "sonnet"\nthinking = "high"\n',
    );
    expect(r.ended()).toBe(
      'outro saved to /home/me/.kubic/config.toml — run kubic to start',
    );
  });

  it('several providers: asks which, preselects the current one', async () => {
    const r = rig(['openai', 'gpt-x', 'off'], {
      providers: [ANTHROPIC, OPENAI],
      current: 'openai/gpt-x',
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked[0]).toBe('Provider [anthropic,openai] openai');
    expect(r.asked[1]).toBe('Default model [gpt-x] gpt-x');
    expect(r.written()).toContain('provider = "openai"');
  });

  it('skips the thinking question for a model without thinking', async () => {
    const r = rig(['haiku']);
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked).toEqual(['Default model [sonnet,haiku] -']);
    expect(r.written()).toBe('[model]\nprovider = "anthropic"\nid = "haiku"\n');
  });

  it('updates an existing config instead of replacing it', async () => {
    const r = rig(['haiku'], {
      readConfig: () => '# mine\n[ui]\ntheme = "light"\n',
    });
    await runSetupCommand({}, r.deps);
    expect(r.written()).toBe(
      '# mine\n[ui]\ntheme = "light"\n\n[model]\nprovider = "anthropic"\nid = "haiku"\n',
    );
  });

  it('a cancelled question writes nothing and exits 130', async () => {
    const r = rig([null]);
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(EXIT_CANCELLED);
    expect(r.written()).toBeUndefined();
    expect(r.ended()).toMatch(/^cancel setup cancelled/);
  });

  it('no provider with a key: takes one, keeps it, then goes on', async () => {
    const r = rig(['openai', ' sk-typed ', 'gpt-x', 'high'], { providers: [] });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked).toEqual([
      'Provider [anthropic,openai,other] -',
      'secret Key for openai (OPENAI_API_KEY)',
      'Default model [gpt-x] -',
      'Thinking level [off,high] high',
    ]);
    expect(r.stored).toEqual(['OPENAI_API_KEY=sk-typed']);
    expect(r.written()).toContain('provider = "openai"');
    expect(JSON.stringify([r.steps, r.ended(), r.written()])).not.toContain(
      'sk-typed',
    );
  });

  it('a cancelled question keeps no key', async () => {
    for (const answers of [[null], ['openai', null], ['openai', 'key', null]]) {
      const r = rig(answers, { providers: [] });
      expect((await runSetupCommand({}, r.deps)).exitCode).toBe(EXIT_CANCELLED);
      expect(r.stored).toEqual([]);
      expect(r.written()).toBeUndefined();
      expect(r.ended()).toMatch(/^cancel setup cancelled/);
    }
  });

  it('names the other ways when a key is not one, and exits 6', async () => {
    const other = rig(['other'], { providers: [] });
    const empty = rig(['openai', '  '], { providers: [] });
    const nowhere = rig([], {
      providers: [],
      keys: {
        place: 'the test keychain',
        unavailable: 'secret-tool is not installed',
        providers: async () => [KEYLESS_OPENAI],
        store: () => {},
      },
    });
    for (const r of [other, empty, nowhere]) {
      expect((await runSetupCommand({}, r.deps)).exitCode).toBe(6);
      expect(r.stored).toEqual([]);
      expect(r.written()).toBeUndefined();
      expect(r.ended()).toContain('export ANTHROPIC_API_KEY=');
    }
    expect(empty.ended()).toContain('no key was given for openai');
    expect(nowhere.ended()).toContain('secret-tool is not installed');
  });

  it('an editor is told where its variables go, not to export them', async () => {
    const r = rig(['other'], { providers: [] });
    await runSetupCommand({ fromEditor: true }, r.deps);
    expect(r.ended()).toContain("`env` in the editor's settings for Kubic");
    expect(r.ended()).toContain('  AWS_PROFILE=… AWS_REGION=…');
    expect(r.ended()).not.toContain('export ');
  });

  it('a keychain that refuses the key leaves the config alone (exit 1)', async () => {
    const r = rig(['openai', 'key', 'gpt-x', 'off'], {
      providers: [],
      keys: {
        place: 'the test keychain',
        providers: async () => [KEYLESS_OPENAI],
        store: () => {
          throw new Error('the keychain is locked');
        },
      },
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(1);
    expect(r.errors).toEqual(['the keychain is locked']);
    expect(r.written()).toBeUndefined();
  });

  it('a frozen model without a key asks for the key of its provider', async () => {
    const r = rig(['key'], {
      providers: [],
      enterpriseModel: 'openai/gpt-x',
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked).toEqual(['secret Key for openai (OPENAI_API_KEY)']);
    expect(r.stored).toEqual(['OPENAI_API_KEY=key']);
    expect(r.written()).toBeUndefined();
  });

  it('ends with the way back to the editor when it was opened from one', async () => {
    const r = rig(['haiku']);
    await runSetupCommand({ fromEditor: true }, r.deps);
    expect(r.ended()).toBe(
      'outro saved to /home/me/.kubic/config.toml — go back to the editor',
    );
  });

  it('a frozen enterprise model asks no model question', async () => {
    const r = rig([], { enterpriseModel: 'corp/approved' });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked).toEqual([]);
    expect(r.steps).toContain(
      'Model  corp/approved — pinned by enterprise policy',
    );
    expect(r.written()).toBeUndefined();
  });

  it('asks the trust question when there is one, and records the answer', async () => {
    const decisions: (boolean | null)[] = [];
    const r = rig(['haiku', true], {
      trust: async (confirm) => {
        const answer = await confirm('Trust project /repo?');
        decisions.push(answer);
        return answer === null ? false : answer;
      },
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(0);
    expect(r.asked.at(-1)).toBe('confirm Trust project /repo?');
    expect(decisions).toEqual([true]);
    expect(r.steps).toContain('Project trusted');
  });

  it('a cancelled trust question cancels the setup', async () => {
    const r = rig(['haiku', null], {
      trust: async (confirm) => {
        await confirm('Trust?');
        return false;
      },
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(EXIT_CANCELLED);
    expect(r.written()).toBeUndefined();
  });

  it('refuses off a terminal with the manual alternative (exit 2)', async () => {
    const r = rig([], { interactive: false });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(2);
    expect(r.errors[0]).toMatch(/kubic setup is interactive/);
  });

  it('reports a config it cannot write (exit 1)', async () => {
    const r = rig(['haiku'], {
      writeConfig: () => {
        throw new Error('read-only file system');
      },
    });
    expect((await runSetupCommand({}, r.deps)).exitCode).toBe(1);
    expect(r.errors[0]).toMatch(/could not write .*read-only file system/);
  });
});
