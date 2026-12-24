// The end-to-end trust flow at the
// composition-root seam: `kubic trust` records, `kubic run` loads the
// project layer with no env var set, `kubic trust --revoke` brings the
// refusal back. The binary drives exactly these two halves (`runTrustCommand`
// and `loadCliConfig`); no process is spawned, no network is touched.

import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ProjectTrustStore,
  projectTrustStorePath,
  runTrustCommand,
} from '@kubic/host/config';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { loadCliConfig } from '../../src/config/load.js';

describe('kubic trust → kubic run → kubic trust --revoke', () => {
  it('makes a committed .kubic/config.toml usable, then refuses it again', () => {
    const home = tempDir('kubic-trust-flow-home-');
    const project = tempDir('kubic-trust-flow-repo-');
    mkdirSync(join(project, '.kubic'), { recursive: true });
    writeFileSync(
      join(project, '.kubic', 'config.toml'),
      '[journal]\nretentionDays = 5\n[model]\nprovider = "faux"\nid = "echo"\n',
    );
    const store = new ProjectTrustStore(projectTrustStorePath(home));
    const lines: string[] = [];
    const deps = {
      out: (line: string) => {
        lines.push(line);
      },
      store,
      cwd: project,
    };

    // Before trust: the project layer is refused by path, naming the
    // remedies — reported, never silently ignored.
    const before = loadCliConfig({ cwd: project, home, env: {} });
    expect(before.runtime).toBeUndefined();
    expect(before.error).toContain('refused pre-trust');
    expect(before.error).toContain('kubic trust');
    expect(before.error).toContain('KUBIC_TRUST_PROJECT=1');
    expect(before.trust.present).toBe(true);
    expect(before.trust.decision).toBe(null);

    // `kubic trust` in the repo…
    expect(runTrustCommand({}, deps).exitCode).toBe(0);
    expect(store.get(project)).toBe(true);

    // …then `kubic run` there loads the project layer with NO env var.
    const after = loadCliConfig({ cwd: project, home, env: {} });
    expect(after.error).toBeUndefined();
    expect(after.runtime?.projectTrusted).toBe(true);
    expect(after.runtime?.journal.retentionDays).toBe(5);
    expect(after.runtime?.model).toEqual({ provider: 'faux', id: 'echo' });
    expect(after.trust.decision).toBe(true);

    // `kubic trust --revoke` brings the refusal back.
    expect(runTrustCommand({ revoke: true }, deps).exitCode).toBe(0);
    const revoked = loadCliConfig({ cwd: project, home, env: {} });
    expect(revoked.runtime).toBeUndefined();
    expect(revoked.error).toContain('refused pre-trust');
    expect(revoked.trust.decision).toBe(null);
  });

  it('trusting one directory never trusts a sibling', () => {
    const home = tempDir('kubic-trust-flow-home-');
    const root = tempDir('kubic-trust-flow-root-');
    const a = join(root, 'a');
    const sibling = join(root, 'a-sibling');
    for (const dir of [a, sibling]) {
      mkdirSync(join(dir, '.kubic'), { recursive: true });
      writeFileSync(
        join(dir, '.kubic', 'config.toml'),
        '[journal]\nretentionDays = 5\n',
      );
    }
    const store = new ProjectTrustStore(projectTrustStorePath(home));
    runTrustCommand({ path: a }, { out: () => undefined, store, cwd: root });
    expect(loadCliConfig({ cwd: a, home, env: {} }).error).toBeUndefined();
    const other = loadCliConfig({ cwd: sibling, home, env: {} });
    expect(other.runtime).toBeUndefined();
    expect(other.error).toContain('refused pre-trust');
  });
});

describe('the home directory as the project root', () => {
  function homeWithConfig(): { home: string; config: string } {
    const home = tempDir('kubic-trust-flow-home-');
    const config = join(home, '.kubic', 'config.toml');
    mkdirSync(join(home, '.kubic'));
    writeFileSync(config, '[journal]\nretentionDays = 5\n');
    return { home, config };
  }

  it('loads the global config there without a trust decision', () => {
    const { home } = homeWithConfig();
    const loaded = loadCliConfig({ cwd: home, home, env: {} });
    expect(loaded.error).toBeUndefined();
    expect(loaded.runtime?.journal.retentionDays).toBe(5);
    expect(loaded.trust.present).toBe(false);
  });

  it('loads it in a plain folder of a home that is a git repository', () => {
    const { home } = homeWithConfig();
    const folder = join(home, 'notes');
    mkdirSync(join(home, '.git'));
    mkdirSync(folder);
    const loaded = loadCliConfig({ cwd: folder, home, env: {} });
    expect(loaded.projectRoot).toBe(home);
    expect(loaded.error).toBeUndefined();
  });

  it('loads it where the global config is a link into a dotfiles repository', () => {
    const { home } = homeWithConfig();
    const dotfiles = tempDir('kubic-trust-flow-dotfiles-');
    symlinkSync(join(home, '.kubic'), join(dotfiles, '.kubic'));
    expect(
      loadCliConfig({ cwd: dotfiles, home, env: {} }).error,
    ).toBeUndefined();
    // A project's own file next to it is still refused.
    const project = join(home, 'project');
    mkdirSync(join(project, '.kubic'), { recursive: true });
    writeFileSync(join(project, '.kubic', 'config.toml'), '[journal]\n');
    expect(loadCliConfig({ cwd: project, home, env: {} }).error).toContain(
      'refused pre-trust',
    );
  });

  it('keeps a grant for home when Kubic writes its own state there', () => {
    const { home, config } = homeWithConfig();
    writeFileSync(join(home, 'AGENTS.md'), 'Be brief.\n');
    const lines: string[] = [];
    const grant = () =>
      runTrustCommand(
        {},
        {
          out: (line) => lines.push(line),
          store: new ProjectTrustStore(projectTrustStorePath(home)),
          cwd: home,
        },
      );
    const decision = () =>
      new ProjectTrustStore(projectTrustStorePath(home)).get(home);
    expect(grant().exitCode).toBe(0);
    expect(lines).toContain(
      `${config} is your global config: it loads everywhere and needs no trust`,
    );
    appendFileSync(config, '[ui]\nfoldTurns = true\n');
    expect(decision()).toBe(true);
    // What the grant lets take effect there still ends it.
    writeFileSync(join(home, '.kubic', 'models.json'), '{}\n');
    expect(decision()).toBe(null);
    grant();
    expect(decision()).toBe(true);
    writeFileSync(join(home, 'AGENTS.md'), 'Something else.\n');
    expect(decision()).toBe(null);
  });
});
