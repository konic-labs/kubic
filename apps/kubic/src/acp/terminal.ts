// A command's card as a terminal the agent fills itself. Zed shows the output
// of a command only that way: text on such a card is never drawn. The fields
// are no part of the protocol, so they go only to an editor that names them
// (`_meta.terminal_output` in its capabilities).
import type {
  ClientCapabilities,
  ToolCallContent,
} from '@agentclientprotocol/sdk';
import { parseShellText } from '@kubic/tui/tool-card';
import { boundedOutput } from './tool-call.js';

export function drawsTerminals(capabilities: ClientCapabilities): boolean {
  return capabilities._meta?.terminal_output === true;
}

// One terminal per call, so the call's id names it.
export function terminalContent(toolCallId: string): ToolCallContent[] {
  return [{ type: 'terminal', terminalId: toolCallId }];
}

/** The fields that open the terminal. Editors read them on a new card only. */
export function terminalOpened(toolCallId: string, cwd: string) {
  return { _meta: { terminal_info: { terminal_id: toolCallId, cwd } } };
}

/**
 * The fields that fill the terminal and end it. Every card needs them, a
 * cancelled one too: without an end the editor shows the command as running.
 */
export function terminalEnded(toolCallId: string, result: string) {
  const { exitCode, output } = shellOutput(result);
  return {
    _meta: {
      ...(output === ''
        ? {}
        : { terminal_output: { terminal_id: toolCallId, data: output } }),
      terminal_exit: {
        terminal_id: toolCallId,
        exit_code: exitCode ?? null,
        signal: null,
      },
    },
  };
}

// What the command printed, without the head and the marks written for the
// model. Any other text (a refusal, a git tool's answer) stays as it is.
function shellOutput(result: string): {
  readonly exitCode?: number | undefined;
  readonly output: string;
} {
  const shell = parseShellText(boundedOutput(result));
  if (shell === undefined) return { output: boundedOutput(result) };
  const notes = [
    ...shell.flags,
    ...shell.spillPaths.map((path) => `full output: ${path}`),
  ].map((note) => `[${note}]`);
  return {
    exitCode: shell.exitCode,
    output: [...shell.stdout, ...shell.stderr, ...notes].join('\n'),
  };
}
