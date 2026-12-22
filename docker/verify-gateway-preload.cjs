// Test-only safety boundary, mounted at runtime, excluded from image builds.
// Real gateway, compiled entrypoint and ready listener; no Discord REST writes.
if (process.argv[1] !== '/app/docker/bot-start.cjs') return;
const fs = require('node:fs');
const assert = require('node:assert/strict');
const botRequire = require('node:module').createRequire('/app/packages/bot/dist/index.js');
const { REST } = botRequire('discord.js');
const framework = botRequire('@sapphire/framework');
const expectedApp = '734333321231859847', expectedGuild = '1223433266237935818';
assert.equal(process.env.GUILD_ID, expectedGuild);
assert.equal(Buffer.from(process.env.DISCORD_TOKEN.split('.')[0], 'base64').toString(), expectedApp);
assert.equal(process.env.REDIS_HOST, 'redis');
assert.equal(process.env.API_INTERNAL_URL, 'http://dashboard:3000');
assert.equal(process.env.LAVA_HOST, '127.0.0.1');
assert.equal(process.env.LAVA_PORT, '1');
const evidence = { gatewayReady: false, coreReady: false, blockedDiscordWrites: 0,
  discordReadRequests: 0 };
const save = () => fs.writeFileSync('/tmp/bbc21-gateway-evidence.json', JSON.stringify(evidence));
const queueRequest = REST.prototype.queueRequest;
REST.prototype.queueRequest = function(options) {
  if (String(options.method).toUpperCase() !== 'GET') {
    evidence.blockedDiscordWrites++; save();
    return Promise.reject(new Error('BBC-21 read-only smoke blocks Discord REST writes'));
  }
  evidence.discordReadRequests++;
  return queueRequest.call(this, options);
};
const timer = setInterval(() => {
  const client = framework.container.client;
  if (!client?.isReady()) return;
  assert.equal(client.user.id, expectedApp);
  assert.deepEqual([...client.guilds.cache.keys()], [expectedGuild]);
  evidence.gatewayReady = true;
  if (client.startupReady && client.music.queues.redis.status === 'ready' && !evidence.coreReady) {
    evidence.coreReady = true;
    console.log('BBC-21 actual development gateway and core readiness verified');
  }
  save();
}, 1000);
timer.unref();
process.on('exit', save);
save();
