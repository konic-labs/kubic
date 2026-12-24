// The production runner of `kubic acp`: the process's own streams, and each
// project folder opened on its own config the way `kubic tui` would open it.
import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@kubic/exec/env';
import { createNodeFileBridge } from '@kubic/exec/file-bridge';
import {
  ensureRuntimeExcludeRules,
  RUNTIME_EXCLUDE_ENTRIES,
} from '@kubic/exec/runtime-exclude';
import { auditLedgerDirFor } from '@kubic/host/audit';
import { refreshManagedPolicy } from '@kubic/host/config';
import { emitNoIsolationNotice, shouldEmitNotice } from '@kubic/host/doctor';
import { defaultSessionsRoot, StoredSessions } from '@kubic/host/sessions';
import type { TelemetryTarget } from '@kubic/host/telemetry';
import { runAcpCommand } from '../acp/command.js';
import type { AcpFolder } from '../acp/sessions.js';
import { installAuditSinks } from '../audit-sinks.js';
import type { AcpCommandOptions } from '../cli/context.js';
import { liveConfigOptions } from '../config/live-config.js';
import { type CliConfigResult, loadCliConfig } from '../config/load.js';
import { runtimeSpendDeps } from '../config/projections.js';
import { bootLiveSession } from '../session/live.js';
import {
  type LiveSessionOptions,
  liveBootFlags,
  liveBootOptions,
} from '../session/live-options.js';
import { openSpendWatch } from '../session/spend.js';
import { applySystemCertificates } from '../system-ca.js';
import type { ProdRunnerIo, ProdRunners } from './shared.js';
import { noteOverriddenModelPins, telemetryFor } from './shared.js';

// How long a question waits in an editor when the config does not say: the
// person may be in another window, and nothing on a screen counts down.
const EDITOR_PENDING_MS = 600_000;

// A reopened session goes on with the model and the level it had: they were
// picked in its own menus, and nobody types the command an editor starts. What
// the organization fixes still holds, and so does the model of a role.
function ownChoices({
  modelPinFrozen,
  thinking,
}: Pick<LiveSessionOptions, 'modelPinFrozen' | 'thinking'>): Pick<
  LiveSessionOptions,
  'keepsModel' | 'thinking'
> {
  const started = thinking?.source === 'cli' || thinking?.source === 'env';
  return {
    keepsModel: modelPinFrozen !== true,
    ...(started ? { thinking: undefined } : {}),
  };
}

/**
 * The boot options of a session in `cwd`: what the folder's config gives any
 * live session, with every folder it reads from named. `sessionId` is the
 * stored session it opens, if it is not a new one.
 */
/** @internal */
export function acpBootOptions(
  cliConfig: CliConfigResult,
  options: AcpCommandOptions,
  cwd: string,
  answer: LiveSessionOptions['answer'],
  sessionId?: string,
): LiveSessionOptions {
  const config = liveConfigOptions(cliConfig);
  return liveBootOptions<LiveSessionOptions>(
    {
      ...config,
      ...(sessionId === undefined ? {} : ownChoices(config)),
      command: 'acp',
      env: new NodeExecutionEnv(cwd),
      modelsCwd: cwd,
      skills: { ...config.skills, cwd },
      roles: { ...config.roles, cwd },
      approvals: {
        ...config.approvals,
        maxPendingMs:
          cliConfig.runtime?.config.approvals?.maxPendingMs ??
          EDITOR_PENDING_MS,
      },
    },
    liveBootFlags(options),
    answer,
  );
}

/**
 * Opens the project in `cwd`: its config, its audit sinks, and the boot of a
 * session there. Rejects with the reason when the config is refused.
 */
/** @internal */
export async function openAcpFolder(
  io: ProdRunnerIo,
  options: AcpCommandOptions,
  cwd: string,
  // A test's scripted model, its own sessions root and a small context.
  seams: Pick<
    LiveSessionOptions,
    'models' | 'sessionsRoot' | 'compaction'
  > = {},
): Promise<AcpFolder> {
  const warnings: string[] = [];
  const warn = (line: string): void => {
    warnings.push(line);
  };
  for (const line of await refreshManagedPolicy({ home: homedir() })) {
    warn(`warning: ${line}`);
  }
  const cliConfig = loadCliConfig({
    cwd,
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.thinking === undefined ? {} : { thinking: options.thinking }),
  });
  if (cliConfig.runtime === undefined) {
    throw new Error(cliConfig.error ?? 'config refused');
  }
  installAuditSinks(cliConfig, warn, auditLedgerDirFor(cwd));
  applySystemCertificates(cliConfig, process.env, warn);
  ensureRuntimeExcludeRules({ cwd, entries: RUNTIME_EXCLUDE_ENTRIES });
  noteOverriddenModelPins(io, cliConfig);
  const telemetry: { telemetry?: TelemetryTarget } = telemetryFor(
    io,
    cliConfig,
  );
  return {
    files: createNodeFileBridge(cwd),
    warnings,
    spend: await openSpendWatch(runtimeSpendDeps(cliConfig).spend),
    boot: (answer, sessionId) =>
      bootLiveSession(sessionId, {
        ...acpBootOptions(cliConfig, options, cwd, answer, sessionId),
        ...telemetry,
        ...seams,
      }),
  };
}

function isDirectory(path: string): boolean {
  const files = createNodeFileBridge(path);
  try {
    // The folder may be opened through a link.
    return files.fileInfo(files.realPath?.(path) ?? path).isDirectory;
  } catch {
    return false;
  }
}

export function acpRunner(io: ProdRunnerIo): ProdRunners['acp'] {
  return (options) => {
    if (shouldEmitNotice(process.env)) emitNoIsolationNotice(io.debug);
    if (process.stdin.isTTY === true) {
      io.debug(
        'kubic acp talks to an editor over standard input and output; set it as an agent there (Ctrl-C ends it)',
      );
    }
    return runAcpCommand({
      version: io.version?.() ?? '',
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
      events: process,
      log: io.debug,
      isDirectory,
      stored: new StoredSessions(defaultSessionsRoot()),
      openFolder: (cwd) => openAcpFolder(io, options, cwd),
    });
  };
}
