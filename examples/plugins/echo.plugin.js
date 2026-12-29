/**
 * Example plugin using the object shape: { name, register(api) }.
 */
export const name = 'echo';

export function register({ router }) {
  router.command('echo', async (ctx) => {
    await ctx.reply(ctx.argString || '(nothing to echo)');
  });
}
