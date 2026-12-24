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
    .option(
      '--setup',
      'run `kubic setup` in this terminal and exit; what an editor opens when no provider has a key',
    )
    .addHelpText(
      'after',
      examples(['kubic acp', 'kubic acp --model anthropic/claude-sonnet-5-5']),
    )
    .action(async (opts) => {
      if (opts.setup === true) {
        ctx.finish(await ctx.runners.setup({ fromEditor: true }, ctx.config));
        return;
      }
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
