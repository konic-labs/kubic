// A session's folder for temporary files. The bash tool gets it as `$TMPDIR`,
// so `mktemp` and the programs a command runs use it by themselves, and it
// goes away with the session.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ScratchDir {
  readonly path: string;
  /** Deletes the folder and what is in it; never throws. */
  remove(): void;
}

/** A new folder only this user can open, in the system's temporary folder. */
export function createScratchDir(): ScratchDir {
  const path = mkdtempSync(join(realpathSync(tmpdir()), 'kubic-'));
  return {
    path,
    remove: () => {
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        // The system clears its temporary folder in time.
      }
    },
  };
}
