// `kubic update`: which installs it updates, what it asks npm for, and what
// it says when npm fails.
import type { NpmResult, NpmRun } from '@kubic/exec/npm';
import { describe, expect, it } from 'vitest';
import type { RefreshedList } from '../models/index.js';
import { findInstall } from './install.js';
import { compareVersions, runUpdateCommand } from './update-cli.js';

const never = () => false;

describe('findInstall', () => {
  const GLOBAL = '/home/me/.nvm/versions/node/v24/lib/node_modules/kubic';
  const LINK = '/home/me/.nvm/versions/node/v24/bin/kubic';

  it('knows a global npm install by the command npm linked beside it', () => {
    expect(findInstall(GLOBAL, 'linux', (path) => path === LINK)).toEqual({
      kind: 'npm',
      prefix: '/home/me/.nvm/versions/node/v24',
    });
    expect(findInstall(GLOBAL, 'linux', never).kind).toBe('other');
  });

  it.each([
    ['/home/me/app/node_modules/kubic', 'npm install kubic@latest'],
    ['/home/me/lib/node_modules/kubic', 'npm install kubic@latest'],
    ['/home/me/.npm/_npx/ab12/node_modules/kubic', 'npx kubic@latest'],
    [
      '/home/me/.local/share/pnpm/global/5/.pnpm/kubic@0.3.0/node_modules/kubic',
      'pnpm add -g kubic@latest',
    ],
    [
      '/Users/me/Library/pnpm/global/5/node_modules/kubic',
      'pnpm add -g kubic@latest',
    ],
    [
      '/home/me/.bun/install/global/node_modules/kubic',
      'bun add -g kubic@latest',
    ],
    [
      '/home/me/.config/yarn/global/node_modules/kubic',
      'yarn global add kubic@latest',
    ],
    [
      '/home/me/.volta/tools/image/packages/kubic/lib/node_modules/kubic',
      'volta install kubic@latest',
    ],
    ['/home/me/src/kubic', 'git pull && npm ci && npm run build'],
  ])('leaves %s to the tool that made it', (root, command) => {
    expect(findInstall(root, 'linux', never)).toMatchObject({
      kind: 'other',
      command,
    });
  });
});

describe('compareVersions', () => {
  it('orders by number, not by text, and a pre-release before its release', () => {
    expect(compareVersions('0.3.0', '0.3.0')).toBe(0);
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '0.99.9')).toBeGreaterThan(0);
    expect(compareVersions('0.4.0-rc.1', '0.4.0')).toBeLessThan(0);
    expect(compareVersions('0.4.0-rc.1', '0.3.9')).toBeGreaterThan(0);
  });
});

const DONE: NpmResult = { status: 0, stdout: '', stderr: '' };

function setup(
  latest: Partial<NpmResult>,
  install: Partial<NpmResult> = {},
  after = '0.4.0',
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { args: readonly string[]; cwd: string }[] = [];
  let onDisk = '0.3.0';
  let refreshed = 0;
  let handedOver = 0;
  const npm: NpmRun = async (args, options) => {
    calls.push({ args, cwd: options.cwd });
    if (args[0] === 'view') return { ...DONE, ...latest };
    onDisk = after;
    return { ...DONE, ...install };
  };
  const say = (line: string) => err.push(line);
  return {
    out,
    err,
    calls,
    refreshed: () => ({ here: refreshed, installed: handedOver }),
    deps: {
      out: (line: string) => out.push(line),
      logger: { error: say, warn: say, info: say, success: say },
      version: '0.3.0',
      install: { kind: 'npm', prefix: '/opt/node' } as const,
      cwd: '/home/me',
      npm,
      installedVersion: () => onDisk,
      refreshLists: async (): Promise<readonly RefreshedList[]> => {
        refreshed += 1;
        return [{ provider: 'groq', added: [] }];
      },
      refreshWithInstalled: async () => {
        handedOver += 1;
      },
    },
  };
}

describe('kubic update', () => {
  it('installs exactly the latest version, where this one is installed', async () => {
    const { out, err, calls, refreshed, deps } = setup({ stdout: '0.4.0\n' });
    expect(await runUpdateCommand({}, deps)).toEqual({ exitCode: 0 });
    // This process still is the old Kubic: the new one fetches its lists.
    expect(refreshed()).toEqual({ here: 0, installed: 1 });
    expect(calls.map((call) => call.args[0])).toEqual(['view', 'install']);
    const args = calls[1]?.args ?? [];
    expect(args).toContain('kubic@0.4.0');
    expect(args.slice(1, 5)).toEqual([
      '--global',
      '--prefix',
      '/opt/node',
      '--engine-strict',
    ]);
    // Never in the working directory, whose .npmrc a stranger may have written.
    expect(calls.map((call) => call.cwd)).toEqual(['/home/me', '/home/me']);
    expect(out[0]).toBe('updated kubic 0.3.0 to 0.4.0');
    expect(out[1]).toContain('/releases/tag/v0.4.0');
    expect(err).toEqual([]);
  });

  it.each([
    ['0.3.0', 'kubic 0.3.0 is the latest version'],
    ['0.2.9', 'kubic 0.3.0 is newer than the latest release, 0.2.9'],
  ])('installs nothing when the latest is %s', async (latest, line) => {
    const { out, calls, refreshed, deps } = setup({ stdout: latest });
    expect(await runUpdateCommand({}, deps)).toEqual({ exitCode: 0 });
    expect(calls).toHaveLength(1);
    expect(out).toEqual([line, 'no new models: groq']);
    expect(refreshed()).toEqual({ here: 1, installed: 0 });
  });

  it('only says what is available under --check, for any install', async () => {
    const { out, calls, refreshed, deps } = setup({ stdout: '0.4.0' });
    expect(await runUpdateCommand({ check: true }, deps)).toEqual({
      exitCode: 0,
    });
    expect(out).toEqual([
      'kubic 0.4.0 is available, this is 0.3.0',
      '  update kubic update',
    ]);
    out.length = 0;
    await runUpdateCommand(
      { check: true },
      {
        ...deps,
        install: {
          kind: 'other',
          reason: 'bun installed it',
          command: 'bun x',
        },
      },
    );
    expect(out[1]).toBe('  update bun x');
    expect(calls.every((call) => call.args[0] === 'view')).toBe(true);
    expect(refreshed()).toEqual({ here: 0, installed: 0 });
  });

  it('names the right command for an install it must not touch', async () => {
    const { err, calls, deps } = setup({ stdout: '0.4.0' });
    const result = await runUpdateCommand(
      {},
      {
        ...deps,
        install: {
          kind: 'other',
          reason: 'pnpm installed it',
          command: 'pnpm add -g kubic@latest',
        },
      },
    );
    expect(result).toEqual({ exitCode: 1 });
    expect(calls).toHaveLength(1);
    expect(err.join('\n')).toContain('pnpm installed it');
    expect(err.join('\n')).toContain('pnpm add -g kubic@latest');
  });

  it('prints what npm says when the install fails, and what is still there', async () => {
    const stderr = [
      'npm error code EACCES',
      'npm error',
      'npm error Your cache folder contains root-owned files',
      'npm error   sudo chown -R 501:20 "/home/me/.npm"',
      'npm error errno EACCES',
      'npm error path /home/me/.npm/_cacache',
      'npm error Error: EACCES: permission denied, rename',
      'npm error     at async Object.rename (node:internal/fs/promises:1491:10)',
      'npm error     at async Install.exec (/x/install.js:158:5) {',
      'npm error   errno: -13,',
      "npm error   type: 'system'",
      'npm error }',
      'npm error A complete log of this run can be found in: /home/me/x.log',
      '',
    ].join('\n');
    const { out, err, deps } = setup(
      { stdout: '0.4.0' },
      { status: 243, stderr },
      '0.3.0',
    );
    expect(await runUpdateCommand({}, deps)).toEqual({ exitCode: 1 });
    expect(out).toEqual([]);
    expect(err).toEqual([
      'kubic was not updated: 0.3.0 is still installed',
      'npm: code EACCES',
      'npm: Your cache folder contains root-owned files',
      'npm:   sudo chown -R 501:20 "/home/me/.npm"',
      'npm: Error: EACCES: permission denied, rename',
    ]);
  });

  it('never claims a version that is not on disk', async () => {
    const kept = setup({ stdout: '0.4.0' }, {}, '0.3.0');
    expect((await runUpdateCommand({}, kept.deps)).exitCode).toBe(1);
    const broken = setup({ stdout: '0.4.0' }, { status: 1 }, '0.0.0');
    expect((await runUpdateCommand({}, broken.deps)).exitCode).toBe(1);
    expect(broken.err[0]).toBe('the update to kubic 0.4.0 did not finish');
  });

  it.each([
    [{ status: 1, problem: 'missing' }, 'npm was not found'],
    [{ status: 1, problem: 'timeout' }, 'npm took too long'],
    [{ status: 1, stderr: 'npm error code ENOTFOUND' }, 'ENOTFOUND'],
    [{ stdout: '' }, 'names no latest version'],
    [{ stdout: '0.4.0; rm -rf ~' }, 'names no latest version'],
  ] as const)(
    'installs nothing when the lookup gives %o',
    async (latest, said) => {
      const { err, calls, deps } = setup(latest);
      expect(await runUpdateCommand({}, deps)).toEqual({ exitCode: 1 });
      expect(calls).toHaveLength(1);
      expect(err[0]).toBe('could not ask npm for the latest version');
      expect(err.join('\n')).toContain(said);
    },
  );
});

describe('kubic update --models', () => {
  const update = async (lists: readonly RefreshedList[], models = true) => {
    const { out, err, calls, deps } = setup({ stdout: '0.3.0' });
    const { exitCode } = await runUpdateCommand(models ? { models } : {}, {
      ...deps,
      refreshLists: async () => lists,
    });
    return { exitCode, out, err, asked: calls.length };
  };

  it('names the new models and leaves npm alone', async () => {
    const added = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(
      await update([
        { provider: 'anthropic', added },
        { provider: 'openai', added: ['x'] },
        { provider: 'groq', added: [] },
        { provider: 'xai', added: [] },
      ]),
    ).toEqual({
      exitCode: 0,
      out: [
        'anthropic: 6 new models, a, b, c, d and 2 more',
        'openai: 1 new model, x',
        'no new models: groq, xai',
      ],
      err: [],
      asked: 0,
    });
  });

  it('says a shared cause once, and fails only when it was the whole job', async () => {
    const lists = [
      { provider: 'anthropic', failed: 'pi.dev answered 503' },
      { provider: 'groq', failed: 'pi.dev answered 503' },
    ];
    const err = [
      'the model list was not updated for anthropic, groq: pi.dev answered 503',
    ];
    expect(await update(lists)).toMatchObject({ exitCode: 1, err });
    expect(await update(lists, false)).toMatchObject({ exitCode: 0, err });
  });

  it('points to setup when no provider is ready', async () => {
    const { exitCode, out } = await update([]);
    expect(exitCode).toBe(0);
    expect(out[0]).toBe('no model lists to fetch: no provider is set up');
    expect(out[1]).toContain('kubic setup');
  });
});
