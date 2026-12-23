// Compiled release workers -> real HTTP API -> real PostgreSQL and Redis.
// Discord transport is synthetic; messages/roles are recorded in the test volume.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const crypto = require('node:crypto');
const { createTRPCProxyClient, httpLink } = require('/app/node_modules/@trpc/client');
const superjson = require('/app/node_modules/superjson');
const { PrismaClient } = require('/app/node_modules/@prisma/client');
const botRequire = require('node:module').createRequire('/app/packages/bot/dist/index.js');
const { Collection, ChannelType } = botRequire('discord.js');
assert.equal(process.versions.node.split('.')[0], '22');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
assert.equal(new URL(process.env.DATABASE_URL).pathname, '/release_fixture');
const guildId = '323456789012345678', owner = '123456789012345678';
const channelId = '823456789012345678', roleId = '723456789012345678';
const db = new PrismaClient({ log: [] });
const clientFor = kind => createTRPCProxyClient({ transformer: superjson.default || superjson, links: [httpLink({
  url: 'http://dashboard:3000/api/trpc', headers: kind === 'bot' ? { authorization: 'Bearer ' + process.env.BOT_API_SECRET }
    : { host: '127.0.0.1:3901', origin: 'http://127.0.0.1:3901', cookie: `next-auth.session-token=release-${kind}-session` },
})] });
const bot = clientFor('bot'), admin = clientFor('owner'), staff = clientFor('staff');
const file = process.env.BOT_DATA_DIR + '/release-journal.json';
let step = 'fixture initialization';
const journal = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { messages: [], roles: [] };
const save = value => fs.writeFileSync(file, JSON.stringify(value));
let loseResponse = false, sentenceAfterRemove;
function destination(id) {
  return { id, guildId, type: ChannelType.GuildText, isTextBased: () => true,
    messages: { fetch: async () => new Collection(journal().messages.filter(row => row.destination === id).map(row => [row.id, row])) },
    send: async payload => {
      assert.deepEqual(payload.allowedMentions.parse, []);
      const state = journal();
      const previous = state.messages.find(row => row.destination === id && row.nonce === payload.nonce);
      if (previous) return previous;
      const message = { id: String(900000000000000000n + BigInt(state.messages.length)), destination: id,
        content: payload.content, nonce: payload.nonce, author: { id: '923456789012345678' } };
      state.messages.push(message); save(state);
      if (loseResponse && id === channelId) { loseResponse = false; throw Error('Controlled lost response after send'); }
      return message;
    },
  };
}
const transport = {
  user: { id: '923456789012345678' }, isReady: () => true,
  channels: { fetch: async id => destination(id) },
  users: { fetch: async () => ({ createDM: async () => destination('fixture-dm') }) },
  guilds: { fetch: async id => {
    assert.equal(id, guildId);
    return { roles: { fetch: async id => ({ id, editable: true }) }, members: { fetch: async id => {
      assert.equal(id, owner);
      return { roles: {
        add: async role => { const state = journal(); if (!state.roles.includes(role.id)) state.roles.push(role.id); save(state); },
        remove: async role => { const state = journal(); state.roles = state.roles.filter(id => id !== role.id); save(state); if (sentenceAfterRemove) await sentenceAfterRemove(); },
      } };
    } } };
  } },
};
const { deliverScheduledPosts } = require('/app/packages/bot/dist/lib/scheduledPosts.js');
const { processRecoveryActions } = require('/app/packages/bot/dist/lib/recoveryActions.js');
const { checkOperatorHealth } = require('/app/packages/bot/dist/lib/healthMonitor.js');
const { runWorker } = require('/app/packages/bot/dist/lib/workerHealth.js');
const healthy = { discord: true, redis: true, audio: true };
async function heartbeats() {
  for (const name of ['schedules', 'giveaways', 'recovery', 'rooms', 'color_roles'])
    await bot.operations.heartbeat.mutate({ guildId, name, phase: 'success' });
}
async function prepare() {
  step = 'staff access and revocation';
  await assert.rejects(staff.schedule.announcements.query({ guildId }), error => error.data?.code === 'FORBIDDEN');
  await admin.staff.save.mutate({ guildId, roleId, capabilities: ['ANNOUNCEMENTS'] });
  assert.deepEqual((await staff.staff.available.query()).capabilities, ['ANNOUNCEMENTS']);
  await assert.rejects(staff.item.catalog.query({ guildId }), error => error.data?.code === 'FORBIDDEN');
  fs.writeFileSync(process.env.BOT_DATA_DIR + '/discord-state.json', JSON.stringify({ staffRole: false }));
  await assert.rejects(staff.schedule.announcements.query({ guildId }), error => error.data?.code === 'FORBIDDEN');
  fs.writeFileSync(process.env.BOT_DATA_DIR + '/discord-state.json', JSON.stringify({ staffRole: true }));
  await admin.staff.save.mutate({ guildId, roleId, capabilities: [] });
  await assert.rejects(staff.schedule.announcements.query({ guildId }), error => error.data?.code === 'FORBIDDEN');
  console.log('PASS: packaged API enforces delegated capability scope, role revocation and grant revocation');
  step = 'scheduled delivery';
  const common = { requestId: crypto.randomUUID(), title: 'Release fixture', content: 'Synthetic message only',
    nextAt: new Date(Date.now() + 3600000), timeZone: 'UTC', repeatMinutes: null, enabled: true };
  const announcement = await admin.schedule.saveAnnouncement.mutate({ ...common, guildId, channelId });
  const reminder = await admin.schedule.saveReminder.mutate({ ...common, requestId: crypto.randomUUID() });
  await db.scheduledPost.updateMany({ where: { id: { in: [announcement.id, reminder.id] } }, data: { nextAt: new Date(Date.now() - 1000) } });
  loseResponse = true;
  await runWorker('schedules', () => deliverScheduledPosts(transport));
  assert.equal(journal().messages.length, 2);
  assert.equal(await db.scheduledDelivery.count({ where: { scheduleId: announcement.id, status: 'UNCERTAIN' } }), 1);
  assert.equal(await db.scheduledDelivery.count({ where: { scheduleId: reminder.id, status: 'SENT' } }), 1);
  await admin.operations.saveSettings.mutate({ guildId, alertsEnabled: true, alertChannelId: channelId });
  await heartbeats(); await checkOperatorHealth(transport, healthy);
  fs.writeFileSync(process.env.BOT_DATA_DIR + '/topics.txt', 'Retained release fixture topic');
  console.log('PASS: packaged workers delivered a DM and announcement and retained an uncertain send for restart reconciliation');
}
async function outage() {
  const now = Date.now();
  await checkOperatorHealth(transport, { ...healthy, redis: false }, now);
  await checkOperatorHealth(transport, { ...healthy, redis: false }, now + 91000);
  const failures = journal().messages.filter(row => row.content.includes('unavailable for at least 90 seconds'));
  assert.equal(failures.length, 3);
  await checkOperatorHealth(transport, { ...healthy, redis: false }, now + 92000);
  assert.equal(journal().messages.filter(row => row.content.includes('unavailable for at least 90 seconds')).length, 3);
  console.log('PASS: real API/Redis outage produced one sustained-failure alert per incident using cached settings');
}
async function resumed() {
  await db.scheduledDelivery.updateMany({ where: { status: 'UNCERTAIN' }, data: { updatedAt: new Date(Date.now() - 60000) } });
  const count = journal().messages.length;
  await runWorker('schedules', () => deliverScheduledPosts(transport));
  assert.equal(journal().messages.length, count);
  assert.equal(await db.scheduledDelivery.count({ where: { status: 'UNCERTAIN' } }), 0);
  await heartbeats(); await checkOperatorHealth(transport, healthy);
  await checkOperatorHealth(transport, healthy);
  assert.equal(journal().messages.filter(row => row.content.includes('has recovered')).length, 3);
  assert.equal(fs.readFileSync(process.env.BOT_DATA_DIR + '/topics.txt', 'utf8'), 'Retained release fixture topic');
  console.log('PASS: restart preserved topics/incident state, reconciled without resending and sent one recovery alert per incident');
  const jailRole = '623456789012345678';
  const started = new Date(Date.now() - 60000), deadline = new Date(started.getTime() + 1000);
  await db.user.update({ where: { discordId: owner }, data: { lastHeistAt: started, jailDurationSeconds: 1 } });
  const input = { guildId, userId: owner, roleId: jailRole, expectedReleaseAt: deadline };
  assert.equal((await bot.recovery.queueJailRelease.mutate(input)).queued, true);
  const state = journal(); state.roles.push(jailRole); save(state);
  sentenceAfterRemove = async () => {
    const lastHeistAt = new Date(), expiresAt = new Date(lastHeistAt.getTime() + 600000);
    await db.user.update({ where: { discordId: owner }, data: { lastHeistAt, jailDurationSeconds: 600 } });
    await db.recoveryAction.create({ data: { id: 'release-new-sentence', guildId, userDiscordId: owner,
      kind: 'JAIL_ROLE', roleId: jailRole, expiresAt, status: 'DONE' } });
  };
  await processRecoveryActions(transport);
  assert.ok(journal().roles.includes(jailRole));
  assert.equal((await bot.recovery.queueJailRelease.mutate(input)).queued, false);
  console.log('PASS: compiled expiry worker and packaged API preserve a newer sentence during removal');
}
async function main() {
  fs.mkdirSync(process.env.BOT_DATA_DIR, { recursive: true });
  const phase = process.argv[2];
  if (phase === 'outage') return outage();
  step = 'native client and Redis initialization';
  const { ExtendedClient } = require('/app/packages/bot/dist/structures/ExtendedClient.js');
  const native = new ExtendedClient(), redis = native.music.queues.redis;
  try {
    if (redis.status !== 'ready') await once(redis, 'ready');
    assert.equal(await redis.ping(), 'PONG');
    if (phase === 'prepare') await redis.set('release-persistence', 'retained');
    else assert.equal(await redis.get('release-persistence'), 'retained');
    botRequire('@napi-rs/canvas').createCanvas(4, 4).toBuffer('image/png');
    await botRequire('sharp')('src/images/cookie.png').resize(4, 4).png().toBuffer();
    await require('/app/docker/runtime.cjs').requestReady('http://dashboard:3000');
    if (phase === 'prepare') await prepare(); else if (phase === 'resume') await resumed(); else throw Error('Unknown worker phase');
    console.log('PASS: Node 22, native assets, Redis and dashboard readiness');
  } finally { await redis.quit(); await native.destroy(); }
}
main().catch(error => { console.error('Release worker check failed: ' + step + ': ' + (error.code || error.message)); process.exitCode = 1; }).finally(() => db.$disconnect());
