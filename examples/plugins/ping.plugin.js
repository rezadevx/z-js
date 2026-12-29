/**
 * Example plugin: adds a /ping command to whatever router it receives.
 * File name and default export shape are entirely up to the plugin.
 */
export default function pingPlugin({ router }) {
  router.command('ping', async (ctx) => {
    await ctx.reply('pong 🏓');
  });
}
