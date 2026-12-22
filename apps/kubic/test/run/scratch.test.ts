// The session's folder for temporary files on `kubic run`: commands find it as
// `$TMPDIR`, writing there needs no approval, and it is gone after the run.
import { existsSync } from 'node:fs';
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@kubic/agent/pi-boundary';
import { fauxToolUse } from '@kubic/agent/test-support/lane-harness';
import { NodeExecutionEnv } from '@kubic/exec/env';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tempDir } from '../../../../test/temp-dir.js';
import { runHeadlessPrompt } from '../../src/run/command.js';

beforeEach(() => {
  vi.stubEnv('KUBIC_NO_NOTICE', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it('takes the temporary files of a run and goes away with it', async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seen: string[] = [];
  let prompt = '';
  faux.setResponses([
    (context) => {
      prompt = JSON.stringify(context.messages[0]);
      return fauxToolUse([
        fauxToolCall('bash', {
          command:
            'echo one > "$TMPDIR/a.txt" && T=$(mktemp -d) && cd "$T" && echo two > b.txt && cat "$TMPDIR/a.txt" b.txt && echo "at=$T"',
        }),
      ]);
    },
    (context) => {
      seen.push(JSON.stringify(context.messages.at(-1)));
      return fauxAssistantMessage('done');
    },
  ]);
  const result = await runHeadlessPrompt(
    'try it',
    {},
    {
      sessionsRoot: tempDir('scratch-sessions-'),
      models,
      env: new NodeExecutionEnv(tempDir('scratch-ws-')),
    },
  );
  expect(result.terminus).toBe('completed');
  expect(prompt).toContain('Temporary files go in $TMPDIR');
  const output = seen.join('');
  expect(output).toContain('one\\ntwo');
  const made = /at=(\/[^\\"\s]+)/.exec(output)?.[1] ?? '';
  expect(made).toMatch(/\/kubic-\w+\/[^/]+$/);
  expect(existsSync(made)).toBe(false);
  expect(existsSync(made.replace(/\/[^/]+$/, ''))).toBe(false);
});
