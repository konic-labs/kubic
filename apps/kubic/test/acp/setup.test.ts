// `kubic acp` where no provider has a key, or not the one that is needed. The
// catalog is the real one; no request leaves, since none has a key.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Editor,
  type EditorOptions,
  errorOf,
  folder,
} from '../fixtures/acp-editor.js';

let editor: Editor;
const start = (options: EditorOptions = {}): Editor => {
  editor = new Editor({ models: 'catalog', ...options });
  return editor;
};
const TERMINAL = { auth: { terminal: true } };
// Its own home: the one of the other tests has no config.
let home: string;

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (/_API_KEY$|^AWS_|_TOKEN/u.test(name)) vi.stubEnv(name, undefined);
  }
  home = folder('home');
  vi.stubEnv('HOME', home);
});
afterEach(async () => {
  await editor.close();
  vi.unstubAllEnvs();
});

function pin(provider: string, id: string): void {
  mkdirSync(join(home, '.kubic'));
  writeFileSync(
    join(home, '.kubic', 'config.toml'),
    `[model]\nprovider = "${provider}"\nid = "${id}"\n`,
  );
}

describe('without a key', () => {
  it('an editor with a terminal is offered the setup', async () => {
    start({ capabilities: TERMINAL });
    expect((await editor.initialize()).authMethods).toEqual([
      {
        type: 'terminal',
        id: 'setup',
        name: 'Set up Kubic',
        description: expect.any(String),
        args: ['--setup'],
      },
    ]);
    const refused = await errorOf(editor.open(folder('keyless')));
    expect(refused.code).toBe(-32000);
    expect(refused.message).toContain('no model provider has a key');
  });

  it('another editor is told what to run', async () => {
    start();
    const refused = await errorOf(editor.open(folder('keyless')));
    expect(refused.code).toBe(-31000);
    expect(refused.message).toContain('Run `kubic setup` in a terminal');
  });

  it('a session opens as soon as there is one, on the same connection', async () => {
    start({ capabilities: TERMINAL });
    const cwd = folder('recovered');
    expect((await errorOf(editor.open(cwd))).code).toBe(-32000);
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    const id = await editor.open(cwd);
    expect(editor.menu(id, 'model').value).toMatch(/^anthropic\//u);
  });

  it('a configured model does not hide it', async () => {
    pin('anthropic', 'claude-sonnet-5-5');
    start({ capabilities: TERMINAL });
    const refused = await errorOf(editor.open(folder('pinned')));
    expect(refused.code).toBe(-32000);
  });
});

describe('without the key of the configured model', () => {
  it('the session opens on it, and a prompt says what is missing', async () => {
    pin('anthropic', 'claude-sonnet-5-5');
    vi.stubEnv('GROQ_API_KEY', 'not-a-real-key');
    start({ capabilities: TERMINAL });
    const id = await editor.open(folder('other'));
    const { value, offers } = editor.menu(id, 'model');
    expect(value).toBe('anthropic/claude-sonnet-5-5');
    expect(offers.some((offer) => offer.startsWith('groq/'))).toBe(true);
    for (const text of ['hi', '/compact']) {
      const refused = await errorOf(editor.prompt(id, text));
      expect(refused.code).toBe(-31000);
      expect(refused.message).toContain(
        'anthropic has no key: store one with `kubic keys set anthropic`',
      );
    }
    expect((await editor.list()).sessions).toEqual([]);
  });

  it('a cloud account is asked for its variables, where the editor keeps them', async () => {
    pin('amazon-bedrock', 'anthropic.claude-sonnet-4-5-20250929-v1:0');
    const where = "go in `env`, in the editor's settings";
    start({ capabilities: TERMINAL });
    // The setup could not give it what it needs, so it is not offered.
    const nothing = await errorOf(editor.open(folder('cloud')));
    expect(nothing.code).toBe(-31000);
    expect(nothing.message).toContain(
      'amazon-bedrock has no credentials: set AWS_PROFILE and AWS_REGION',
    );
    expect(nothing.message).toContain(where);

    vi.stubEnv('AWS_PROFILE', 'work');
    const half = await errorOf(editor.open(folder('cloud')));
    expect(half.message).toContain('no AWS region: set AWS_REGION');
    expect(half.message).toContain(where);

    vi.stubEnv('GROQ_API_KEY', 'not-a-real-key');
    const id = await editor.open(folder('cloud'));
    const refused = await errorOf(editor.prompt(id, 'hi'));
    expect(refused.message).toContain(where);
    expect(refused.message).toContain('Or pick another model');
  });
});
