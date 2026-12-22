// The boot's scratch step: the session gets a folder for temporary files, as
// `$TMPDIR` of the bash tool. Writes into it need no approval, and it is
// deleted when the boot closes. Without one (the temporary folder cannot be
// written, or Windows, whose shells spell the path another way) commands keep
// the environment they have.

import type { ExecutionEnv } from '@kubic/exec/env';
import { configuredEnv } from '@kubic/exec/env';
import { createScratchDir } from '@kubic/exec/scratch';
import type { SessionBoot } from './bootstrap.js';

export const SCRATCH_SECTION =
  'Temporary files go in $TMPDIR, not in /tmp: it belongs to this session and is deleted with it.';

export function bootScratch(
  boot: SessionBoot,
  env: ExecutionEnv,
): ExecutionEnv {
  if (process.platform === 'win32') return env;
  try {
    boot.scratch = createScratchDir();
  } catch (error) {
    boot.sinks.debug?.(
      `scratch: no folder for temporary files: ${error instanceof Error ? error.message : String(error)}`,
    );
    return env;
  }
  return configuredEnv(env, { toolEnv: { TMPDIR: boot.scratch.path } });
}
