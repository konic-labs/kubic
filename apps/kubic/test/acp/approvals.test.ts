// The approval questions of `kubic acp`: asked in the editor, answered there,
// and remembered exactly as long as the button says.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxToolCall } from '@kubic/agent/pi-boundary';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type Answer,
  choose,
  dismiss,
  Editor,
  folder,
} from '../fixtures/acp-editor.js';

const REMOVE = 'rm -rf a.txt';
let editor: Editor;
let cwd: string;
afterEach(() => editor.close());

// A session whose model runs the same risky command `times` times.
async function risky(
  answer: Answer,
  times = 1,
  capabilities = {},
): Promise<string> {
  cwd = folder('risky');
  writeFileSync(join(cwd, 'a.txt'), 'keep me');
  editor = new Editor({
    answer,
    capabilities,
    steps: [
      ...Array.from({ length: times }, () => [
        fauxToolCall('bash', { command: REMOVE }),
      ]),
      'done',
    ],
  });
  return editor.open(cwd);
}

describe('a risky command', () => {
  it('is asked about with its card already on screen, and runs once allowed', async () => {
    const id = await risky(choose('Allow once'));
    expect(await editor.prompt(id, 'remove it')).toBe('end_turn');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(false);
    const [ask] = editor.asks;
    const call = ask?.toolCall.toolCallId;
    expect(ask).toMatchObject({
      sessionId: id,
      toolCall: { title: REMOVE, kind: 'execute', status: 'pending' },
    });
    expect(JSON.stringify(ask?.toolCall.content)).toContain(
      'Kubic asks first: it can delete or overwrite files (destructive-shell)',
    );
    expect(editor.conversation).toEqual([
      'session_info_update',
      `tool_call ${call} pending`,
      `ask ${call}`,
      `tool_call_update ${call} in_progress`,
      `tool_call_update ${call} completed`,
      'agent_message_chunk',
      'answered end_turn',
    ]);
  });

  it('is a terminal again after the question, in an editor that draws them', async () => {
    const drawn = { _meta: { terminal_output: true } };
    const id = await risky(choose('Allow once'), 1, drawn);
    await editor.prompt(id, 'remove it');
    const [card] = editor.cards(id);
    const terminalId = card?.toolCallId;
    expect(card).toMatchObject({
      status: 'completed',
      content: [{ type: 'terminal', terminalId }],
      _meta: { terminal_exit: { terminal_id: terminalId, exit_code: 0 } },
    });
  });

  it('names how long each answer lasts', async () => {
    const id = await risky(choose('Allow once'));
    await editor.prompt(id, 'remove it');
    expect(editor.asks[0]?.options).toEqual([
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      {
        optionId: 'allow-session',
        name: 'Allow this command for this session',
        kind: 'allow_always',
      },
      {
        optionId: 'deny',
        name: 'Deny this command for this session',
        kind: 'reject_always',
      },
    ]);
  });

  it('asks again after an allow once', async () => {
    const id = await risky(choose('Allow once'), 2);
    await editor.prompt(id, 'remove it');
    expect(editor.asks).toHaveLength(2);
  });

  it('is not asked about again once allowed for the session', async () => {
    const id = await risky(choose('Allow this command'), 2);
    await editor.prompt(id, 'remove it');
    expect(editor.asks).toHaveLength(1);
    expect(editor.cards(id).map(({ status }) => status)).toEqual([
      'completed',
      'completed',
    ]);
  });

  it('does not run when denied, and is not asked about again', async () => {
    const id = await risky(choose('Deny'), 2);
    expect(await editor.prompt(id, 'remove it')).toBe('end_turn');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(true);
    expect(editor.asks).toHaveLength(1);
    expect(editor.cards(id).map(({ status }) => status)).toEqual([
      'failed',
      'failed',
    ]);
  });

  it('does not run when the question is dismissed, and is asked about again', async () => {
    const id = await risky(dismiss, 2);
    await editor.prompt(id, 'remove it');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(true);
    expect(editor.asks).toHaveLength(2);
  });

  it('does not run on an answer nobody offered', async () => {
    const id = await risky(() => ({
      outcome: { outcome: 'selected', optionId: 'allow-everything' },
    }));
    await editor.prompt(id, 'remove it');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(true);
  });

  it('does not run when the editor cannot ask', async () => {
    const id = await risky(() => {
      throw new Error('no window');
    });
    expect(await editor.prompt(id, 'remove it')).toBe('end_turn');
    expect(existsSync(join(cwd, 'a.txt'))).toBe(true);
    expect(editor.agentLog.join('\n')).toContain('approval question failed');
  });
});
