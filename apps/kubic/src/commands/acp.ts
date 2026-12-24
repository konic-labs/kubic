// `kubic acp`: the Agent Client Protocol server an editor starts.
import { examples } from '../cli/argv.js';
import type { CommandRegistrar } from '../cli/context.js';
import { liveCommandOptions, withLiveFlags } from './live-flags.js';

export const registerAcpCommand: CommandRegistrar = (program, ctx) => {
  withLiveFlags(
    program
      .command('acp')
      .description(
        'serve an editor over the Agent Client Protocol on stdin and stdout (Kubic has no isolation)',
      ),
  )
    .addHelpText(
      'after',
      examples(['kubic acp', 'kubic acp --model anthropic/claude-sonnet-4-5']),
    )
    .action(async (opts) => {
      ctx.finish(
        await ctx.runners.acp(
          {
            ...liveCommandOptions(opts, ctx.rest),
            ...(opts.thinking === undefined ? {} : { thinking: opts.thinking }),
          },
          ctx.config,
        ),
      );
    });
};
