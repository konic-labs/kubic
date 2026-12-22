// The production runner of `kubic update`: this process's own package, the
// user's npm, and the providers that are set up.

import { homedir } from 'node:os';
import { createSpinner } from '@kubic/core/cli/spinner';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import { runInstalled, runNpm } from '@kubic/exec/npm';
import { assembleModels, refreshModelLists } from '@kubic/host/models';
import { findInstall, runUpdateCommand } from '@kubic/host/update';
import { cliPackage, cliVersion } from '../version.js';
import type { ProdRunnerIo, ProdRunners } from './shared.js';
import { presentation, stderrTheme } from './shared.js';

export function updateRunner(io: ProdRunnerIo): ProdRunners['update'] {
  const { out, debug } = io;
  return (options, cliConfig) => {
    const own = cliPackage();
    if (own === undefined) throw new Error('no package.json names this kubic');
    const bridge = createNodeFileBridge('/');
    return runUpdateCommand(options, {
      ...presentation(out, debug, false),
      version: own.version,
      install: findInstall(own.root, process.platform, (path) =>
        bridge.exists(path),
      ),
      cwd: homedir(),
      npm: runNpm,
      installedVersion: cliVersion,
      // Built-in providers only, so a project's models.json has no say.
      refreshLists: async () => {
        const { home } = cliConfig.trust;
        const assembled = await assembleModels(home, process.env, { home });
        return refreshModelLists(assembled, { home });
      },
      refreshWithInstalled: () =>
        runInstalled(own.root, ['update', '--models']),
      progress: createSpinner(process.stderr, stderrTheme()),
    });
  };
}
