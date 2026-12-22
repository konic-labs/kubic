// What the model is told when a gate fails after it said it was done.
import { redactSecrets } from '@kubic/core/secret-shapes';

export interface FailedGate {
  readonly gate: string;
  readonly command: string;
  readonly end: string;
  readonly output: string;
}

const OUTPUT_LINES = 60;
const OUTPUT_CHARS = 4_000;

/** The prompt that gives failed gates back to the model. */
export function repairPrompt(failed: readonly FailedGate[]): string {
  const many = failed.length > 1;
  return [
    `Not done yet: ${many ? 'these checks of the project fail' : 'a check of the project fails'} on your work.`,
    ...failed.map(({ gate, command, end, output }) => {
      const tail = outputTail(output);
      return `${gate}: \`${redactSecrets(command)}\` ended with ${end}.${tail === '' ? ' It printed nothing.' : ` The end of its output:\n\n${tail}`}`;
    }),
    `Find the cause and fix the work, not the check. ${many ? 'They run' : 'It runs'} again when you are done. If a failure has nothing to do with your change, leave it and say so.`,
  ].join('\n\n');
}

function outputTail(output: string): string {
  const lines = redactSecrets(output.trim()).split('\n').slice(-OUTPUT_LINES);
  const text = lines.join('\n');
  return text.length > OUTPUT_CHARS ? `…${text.slice(-OUTPUT_CHARS)}` : text;
}
