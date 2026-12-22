// Synthetic storage/rollback probe only. Never logs into Discord or Lavalink.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { ExtendedClient } = require('/app/packages/bot/dist/structures/ExtendedClient.js');
const { topicFile } = require('/app/packages/bot/dist/lib/topicState.js');
(async () => {
  assert.equal(process.env.REDIS_HOST, 'redis');
  const client = new ExtendedClient(), redis = client.music.queues.redis;
  if (redis.status !== 'ready') await once(redis, 'ready');
  const value = process.env.BBC22_SENTINEL;
  assert.ok(['isolated-a', 'isolated-b'].includes(value));
  if (process.env.BBC22_INITIALIZE === 'yes') {
    assert.equal(await redis.get('bbc22:sentinel'), null);
    await redis.set('bbc22:sentinel', value);
    // Only exclusive creation on fresh test storage; never replace retained state.
    fs.writeFileSync(require('node:path').join(process.env.BOT_DATA_DIR, 'topics.txt'), value, { flag: 'wx' });
  }
  assert.equal(await redis.get('bbc22:sentinel'), value);
  assert.equal(fs.readFileSync(topicFile(), 'utf8'), value);
  fs.writeFileSync('/tmp/bbc22-ready', 'ready');
  console.log('BBC-22 synthetic storage verified');
  const timer = setInterval(() => {}, 1000);
  process.once('SIGTERM', async () => { clearInterval(timer); await redis.quit(); await client.destroy(); process.exit(0); });
})().catch(() => { console.error('BBC-22 storage check failed'); process.exitCode = 1; });
