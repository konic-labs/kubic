// The first-run rule for a bare `kubic`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCliTheme } from '@kubic/core/cli/theme';
import { afterEach, describe, expect, it } from 'vitest';
import {
  globalConfigPath,
  needsFirstRunSetup,
  prodSetupDeps,
} from './setup-prod.js';

describe('needsFirstRunSetup', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });
  function home(withConfig: boolean): string {
    const dir = mkdtempSync(join(tmpdir(), 'first-run-'));
    made.push(dir);
    if (withConfig) {
      mkdirSync(join(dir, '.kubic'));
      writeFileSync(globalConfigPath(dir), '# set up\n');
    }
    return dir;
  }

  it('asks only without a global config and without a pinned model', () => {
    expect(needsFirstRunSetup({}, home(false))).toBe(true);
    expect(needsFirstRunSetup({}, home(true))).toBe(false);
    expect(needsFirstRunSetup({ KUBIC_MODEL: 'a/b' }, home(false))).toBe(false);
    expect(needsFirstRunSetup({ KUBIC_PROVIDER: 'faux' }, home(false))).toBe(
      false,
    );
    expect(needsFirstRunSetup({ KUBIC_SKIP_SETUP: '1' }, home(false))).toBe(
      false,
    );
  });
});

describe('the providers a typed key is enough for', () => {
  it('are the ones it makes usable, by the variable it is kept under', async () => {
    const home = mkdtempSync(join(tmpdir(), 'setup-keys-'));
    try {
      const deps = await prodSetupDeps({
        out: () => {},
        err: () => {},
        errTheme: createCliTheme('none'),
        env: {},
        cwd: home,
        home,
      });
      expect(deps.providers).toEqual([]);
      const offered = new Map(
        (await deps.keys.providers()).map((choice) => [choice.id, choice]),
      );
      expect([...offered.keys()].slice(0, 4)).toEqual([
        'anthropic',
        'openai',
        'google',
        'openrouter',
      ]);
      expect(offered.get('google')?.auth).toBe('GEMINI_API_KEY');
      expect(offered.get('openai')?.models.length).toBeGreaterThan(0);
      // A resource or an account is needed too.
      expect(offered.has('azure')).toBe(false);
      expect(offered.has('amazon-bedrock')).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
