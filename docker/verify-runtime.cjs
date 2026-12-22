// Mounted into the test bot container only. Never logs in to Discord/Lavalink.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { ExtendedClient } = require('/app/packages/bot/dist/structures/ExtendedClient.js');
const { topicFile } = require('/app/packages/bot/dist/lib/topicState.js');
async function main() {
  assert.equal(process.env.API_INTERNAL_URL, 'http://dashboard:3000');
  assert.equal(process.env.REDIS_HOST, 'redis');
  assert.notEqual(process.getuid(), 0);
  const client = new ExtendedClient(); // Constructors/assets/Lua, no gateway login.
  const redis = client.music.queues.redis;
  if (redis.status !== 'ready') await once(redis, 'ready');
  assert.equal(await redis.ping(), 'PONG');
  const key = 'bbc21:synthetic:persistence';
  const previous = await redis.get(key);
  if (previous === null) await redis.set(key, 'retained');
  else assert.equal(previous, 'retained');
  await redis.rpush('bbc21:synthetic:lua-source', 'fixture');
  assert.equal(await redis.rpopset('bbc21:synthetic:lua-source', 'bbc21:synthetic:lua-target'), 'fixture');
  const file = topicFile();
  if (previous === null) fs.writeFileSync(file, 'remaining synthetic topic');
  else assert.equal(fs.readFileSync(file, 'utf8'), 'remaining synthetic topic');
  const { requestReady } = require('/app/docker/runtime.cjs');
  await requestReady(process.env.API_INTERNAL_URL);
  require('@napi-rs/canvas').createCanvas(10, 10).toBuffer('image/png');
  const botRequire = require('node:module').createRequire('/app/packages/bot/package.json');
  await botRequire('sharp')('src/images/cookie.png').resize(10, 10).png().toBuffer();
  console.log(JSON.stringify({ ready: true, redis: previous ? 'retained' : 'initialized', topics: previous ? 'retained' : 'initialized', nativeAssets: true }));
  const timer = setInterval(() => {}, 1000);
  process.once('SIGTERM', async () => {
    clearInterval(timer); await redis.quit(); await client.destroy();
    console.log('Synthetic probe stopped cleanly'); process.exit(0);
  });
}
main().catch(error => { console.error(error.message); process.exit(1); });
