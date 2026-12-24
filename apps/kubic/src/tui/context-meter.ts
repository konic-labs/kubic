// The context gauge of the screen, over whichever boot is on it.
import { ContextMeter } from '../session/context-meter.js';
import type { TuiContext } from './context.js';

// The meter over the CURRENT boot's lane, built once per screen. A reading
// that resolves after `/new`, `/resume` or `/fork` replaced the boot belongs
// to the session that was left, so it is dropped.
export function contextMeter(ctx: TuiContext): ContextMeter {
  return new ContextMeter({
    read: async () => {
      const boot = ctx.boot;
      const loop = boot.loop;
      if (loop?.contextTokens === undefined) return undefined;
      const tokens = await loop.contextTokens(loop.context);
      return ctx.boot === boot ? tokens : undefined;
    },
    apply: (tokens) => {
      ctx.app.setContextTokens(tokens);
      if (!ctx.stopped) ctx.screen?.update();
    },
  });
}
