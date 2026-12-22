// The production runner of `kubic update`: this process's own package, and
// the user's npm.

import { homedir } from 'node:os';
import { createSpinner } from '@kubic/core/cli/spinner';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import { runNpm } from '@kubic/exec/npm';
import { findInstall, runUpdateCommand } from '@kubic/host/update';
import { cliPackage, cliVersion } from '../version.js';
import type { ProdRunnerIo, ProdRunners } from './shared.js';
import { presentation, stderrTheme } from './shared.js';

export function updateRunner(io: ProdRunnerIo): ProdRunners['update'] {
  const { out, debug } = io;
  return (options) => {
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
      progress: createSpinner(process.stderr, stderrTheme()),
    });
  };
}
