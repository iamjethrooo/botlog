// New workers and command flows with synthetic Discord, clock, files and API boundaries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript'), discord = require('discord.js');
const crypto = require('node:crypto');
const guildId = '123456789012345678', userId = '223456789012345678', channelId = '323456789012345678', messageId = '423456789012345678';
function load(file, dependencies = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, Date, Intl, URL, console: { error() {} }, process: { env: { GUILD_ID: guildId, BOT_DATA_DIR: '/synthetic-data' } },
    ...globals, require(id) {
    if (id === '@bbc-bot/node/userErrors.cjs') return require(id);
      if (Object.hasOwn(dependencies, id)) return dependencies[id];
      if (id === 'discord.js') return discord;
      if (id === 'node:crypto' || id === 'crypto') return crypto;
      if (id === 'path') return path;
      throw Error('Unexpected synthetic dependency: ' + id);
    } });
  return exports;
}

test('schedule times respect the chosen zone and reject nonexistent or repeated clock times', () => {
  const { zonedScheduleTime } = load('packages/api/src/scheduleTime.ts');
  assert.equal(zonedScheduleTime('2026-12-02T09:30', 'Asia/Manila').toISOString(), '2026-12-02T01:30:00.000Z');
  assert.equal(zonedScheduleTime('2026-12-02T09:30', 'UTC').toISOString(), '2026-12-02T09:30:00.000Z');
  assert.throws(() => zonedScheduleTime('2026-03-08T02:30', 'America/New_York'), /does not exist/);
  assert.throws(() => zonedScheduleTime('2026-11-01T01:30', 'America/New_York'), /occurs twice/);
  assert.throws(() => zonedScheduleTime('2026-12-02T09:30', 'not-a-zone'));
});

test('server rule reads coalesce, expire, and refuse stale rules after a failed refresh', async () => {
  let now = 1000, reads = 0, failed = false;
  class Clock extends Date { static now() { return now; } }
  const value = { restrictCommands: false, commandChannelIds: [] };
  const { getServerRules } = load('packages/bot/src/lib/serverRules.ts', {
    '../trpc': { trpcNode: { rules: { forBot: { query: async () => { reads++; if (failed) throw Error('API down'); return { ...value }; } } } } },
  }, { Date: Clock });
  await Promise.all([getServerRules(guildId), getServerRules(guildId)]);
  assert.equal(reads, 1);
  await getServerRules(guildId); assert.equal(reads, 1);
  now += 30001; failed = true;
  await assert.rejects(getServerRules(guildId), /API down/);
  failed = false; value.restrictCommands = true;
  assert.equal((await getServerRules(guildId)).restrictCommands, true);
  assert.equal(reads, 3);
});

test('worker monitoring reports outcomes and cannot stop work when reporting fails', async () => {
  const phases = [];
  let unavailable = false, ran = 0;
  const { runWorker } = load('packages/bot/src/lib/workerHealth.ts', {
    '../trpc': { trpcNode: { operations: { heartbeat: { mutate: async ({ phase }) => { phases.push(phase); if (unavailable) throw Error('Down'); } } } } },
  });
  await runWorker('schedules', async () => { ran++; });
  assert.deepEqual(phases, ['start','success']);
  await assert.rejects(runWorker('schedules', async () => { throw Error('Work failed'); }), /Work failed/);
  assert.deepEqual(phases.slice(-2), ['start','failure']);
  unavailable = true;
  await runWorker('schedules', async () => { ran++; });
  assert.equal(ran, 2);
});

test('jail-role recovery skips expired terms and compensates for bail during delivery', async () => {
  for (const initiallyEligible of [false, true]) {
    let checks = 0, adds = 0, removes = 0;
    const action = { id: 'jail-fixture', guildId, userDiscordId: userId, roleId: channelId, kind: 'JAIL_ROLE' };
    const api = { recovery: { expireAttempts: { mutate: async () => {} }, pending: { query: async () => [action] },
      jailEligible: { query: async () => initiallyEligible && ++checks === 1 }, progress: { mutate: async () => {} } } };
    api.recovery.jailRoleRequired = { query: async () => false };
    const role = { editable: true };
    const member = { roles: { add: async () => { adds++; }, remove: async () => { removes++; } } };
    const client = { guilds: { fetch: async () => ({ roles: { fetch: async () => role }, members: { fetch: async () => member } }) } };
    const { processRecoveryActions } = load('packages/bot/src/lib/recoveryActions.ts', { '../trpc': { trpcNode: api } });
    await processRecoveryActions(client);
    assert.equal(adds, initiallyEligible ? 1 : 0);
    assert.equal(removes, 1, 'An already stale assignment must also clean up any role delivered before interruption');
  }
});

test('a superseded jail delivery preserves the role required by a newer sentence', async () => {
  let checks = 0, removes = 0, adds = 0;
  const action = { id: 'old-sentence', guildId, userDiscordId: userId, roleId: channelId, kind: 'JAIL_ROLE' };
  const api = { recovery: { expireAttempts: { mutate: async () => {} }, pending: { query: async () => [action] },
    jailEligible: { query: async () => ++checks === 1 }, jailRoleRequired: { query: async () => true }, progress: { mutate: async () => {} } } };
  const member = { roles: { add: async () => { adds++; }, remove: async () => { removes++; } } };
  const client = { guilds: { fetch: async () => ({ roles: { fetch: async () => ({ editable: true }) }, members: { fetch: async () => member } }) } };
  const { processRecoveryActions } = load('packages/bot/src/lib/recoveryActions.ts', { '../trpc': { trpcNode: api } });
  await processRecoveryActions(client);
  assert.equal(adds, 1);
  assert.equal(removes, 0);
});

test('old bail recovery skips a newer sentence and restores a role if the sentence starts during removal', async () => {
  for(const activeBefore of [true,false]) {
    let checks=0,adds=0,removes=0;const states=[];
    const action={id:'old-bail',guildId,userDiscordId:userId,roleId:channelId,kind:'BAIL_ROLE'};
    const api={recovery:{expireAttempts:{mutate:async()=>{}},pending:{query:async()=>[action]},
      jailRoleRequired:{query:async()=>activeBefore||++checks>1},progress:{mutate:async value=>states.push(value)}}};
    const member={roles:{add:async()=>{adds++;},remove:async()=>{removes++;}}};
    const client={guilds:{fetch:async()=>({members:{fetch:async()=>member},roles:{fetch:async()=>({editable:true})}})}};
    const {processRecoveryActions}=load('packages/bot/src/lib/recoveryActions.ts',{'../trpc':{trpcNode:api}});
    await processRecoveryActions(client);
    assert.equal(removes,activeBefore?0:1);assert.equal(adds,1);
    assert.equal(states.at(-1).status,'DONE');
  }
});

test('release recovery restores the role after an unavailable post-removal sentence check', async () => {
  let checks=0,adds=0,removes=0;const states=[];
  const action={id:'expiry',guildId,userDiscordId:userId,roleId:channelId,kind:'BAIL_ROLE'};
  const api={recovery:{expireAttempts:{mutate:async()=>{}},pending:{query:async()=>[action]},
    jailRoleRequired:{query:async()=>{if(++checks>1)throw Error('API unavailable');return false;}},
    progress:{mutate:async value=>states.push(value)}}};
  const member={roles:{add:async()=>{adds++;},remove:async()=>{removes++;}}};
  const client={guilds:{fetch:async()=>({members:{fetch:async()=>member},roles:{fetch:async()=>({editable:true})}})}};
  const {processRecoveryActions}=load('packages/bot/src/lib/recoveryActions.ts',{'../trpc':{trpcNode:api}});
  await processRecoveryActions(client);
  assert.equal(removes,1);assert.equal(adds,1);assert.equal(states.at(-1).status,'FAILED');
});

test('stale jail recovery preserves a newer sentence and compensates for uncertain removal', async () => {
  for (const scenario of ['newer-before', 'newer-during', 'check-unavailable']) {
    let adds = 0, removes = 0, checks = 0; const states = [];
    const action = { id: 'stale-jail', guildId, userDiscordId: userId, roleId: channelId, kind: 'JAIL_ROLE' };
    const api = { recovery: { expireAttempts: { mutate: async () => {} }, pending: { query: async () => [action] },
      jailEligible: { query: async () => false }, jailRoleRequired: { query: async () => {
        checks++;
        if (scenario === 'check-unavailable' && checks > 1) throw Error('Sentence check unavailable');
        return scenario === 'newer-before' || (scenario === 'newer-during' && checks > 1);
      } }, progress: { mutate: async value => states.push(value) } } };
    const member = { roles: { add: async () => { adds++; }, remove: async () => { removes++; } } };
    const client = { guilds: { fetch: async () => ({ members: { fetch: async () => member }, roles: { fetch: async () => ({ editable: true }) } }) } };
    const { processRecoveryActions } = load('packages/bot/src/lib/recoveryActions.ts', { '../trpc': { trpcNode: api } });
    await processRecoveryActions(client);
    assert.equal(adds, 1); assert.equal(removes, scenario === 'newer-before' ? 0 : 1);
    assert.equal(states.at(-1).status, scenario === 'check-unavailable' ? 'FAILED' : 'DONE');
  }
});

test('a lost bail-role removal response restores the role and retains a failed recovery', async () => {
  let adds = 0, removes = 0; const states = [];
  const action = { id: 'lost-bail-delete', guildId, userDiscordId: userId, roleId: channelId, kind: 'BAIL_ROLE' };
  const api = { recovery: { expireAttempts: { mutate: async () => {} }, pending: { query: async () => [action] },
    jailRoleRequired: { query: async () => false }, progress: { mutate: async value => states.push(value) } } };
  const member = { roles: { add: async () => { adds++; }, remove: async () => { removes++; throw Error('Response lost after DELETE'); } } };
  const client = { guilds: { fetch: async () => ({ members: { fetch: async () => member }, roles: { fetch: async () => ({ editable: true }) } }) } };
  const { processRecoveryActions } = load('packages/bot/src/lib/recoveryActions.ts', { '../trpc': { trpcNode: api } });
  await processRecoveryActions(client);
  assert.equal(removes, 1); assert.equal(adds, 1); assert.equal(states.at(-1).status, 'FAILED');
});

function deliveryFixture({ unknown = false, delivered = true, claimed = true, wrongGuild = false, rejected = false } = {}) {
  const delivery = { id: 'delivery-fixture', status: 'PENDING', schedule: { guildId: wrongGuild ? userId : guildId, channelId,
    kind: 'ANNOUNCEMENT', title: 'Title', content: '@everyone reminder' } };
  const messages = new discord.Collection(); let sends = 0;
  const api = { schedule: {
    prepareDue: { mutate: async () => {} }, pending: { query: async () => ['SENT', 'FAILED'].includes(delivery.status) ? [] : [structuredClone(delivery)] },
    begin: { mutate: async () => { if (claimed) delivery.status = 'SENDING'; return { claimed }; } },
    progress: { mutate: async ({ id, ...data }) => Object.assign(delivery, data) },
  } };
  const channel = { type: discord.ChannelType.GuildText, guildId, isTextBased: () => true,
    messages: { fetch: async () => messages }, send: async payload => {
      sends++; assert.equal(payload.allowedMentions.parse.length, 0);
      if (rejected) throw new discord.DiscordAPIError({ message: 'Denied', code: 50013 }, 50013, 403, 'POST', 'https://discord.invalid', {});
      const message = { id: messageId, author: { id: 'bot' }, nonce: payload.nonce };
      if (delivered) messages.set(message.id, message);
      if (unknown) { unknown = false; throw Error('Response lost'); }
      return message;
    } };
  const client = { user: { id: 'bot' }, channels: { fetch: async () => channel } };
  const { deliverScheduledPosts } = load('packages/bot/src/lib/scheduledPosts.ts', { '../trpc': { trpcNode: api } });
  return { delivery, api, client, channel, messages, tick: () => deliverScheduledPosts(client), sends: () => sends };
}

test('destination lookup failures advance saved work without retrying an uncertain send', async () => {
  const missing = () => new discord.DiscordAPIError({ message: 'Unknown Channel', code: 10003 }, 10003, 404, 'GET', 'https://discord.invalid', {});
  const permanent = deliveryFixture();
  permanent.client.channels.fetch = async () => { throw missing(); };
  await permanent.tick();
  assert.equal(permanent.delivery.status, 'FAILED');
  assert.match(permanent.delivery.error, /destination is unavailable/);
  assert.equal(permanent.sends(), 0);

  const temporary = deliveryFixture();
  temporary.client.channels.fetch = async () => { throw Error('Network unavailable'); };
  await temporary.tick();
  assert.equal(temporary.delivery.status, 'PENDING');
  assert.match(temporary.delivery.error, /retried/);
  temporary.client.channels.fetch = async () => temporary.channel;
  await temporary.tick();
  assert.equal(temporary.delivery.status, 'SENT');
  assert.equal(temporary.sends(), 1);

  const uncertain = deliveryFixture({ unknown: true });
  await uncertain.tick();
  uncertain.client.channels.fetch = async () => { throw missing(); };
  await uncertain.tick();
  assert.equal(uncertain.delivery.status, 'UNCERTAIN');
  uncertain.client.channels.fetch = async () => uncertain.channel;
  await uncertain.tick();
  assert.equal(uncertain.delivery.status, 'SENT');
  assert.equal(uncertain.sends(), 1);
});

test('a lost confirmation response cannot cause a second scheduled send', async () => {
  const f = deliveryFixture();
  let first = true;
  const save = f.api.schedule.progress.mutate;
  f.api.schedule.progress.mutate = async input => {
    if (input.status === 'SENT' && first) { first = false; throw Error('API reply lost'); }
    return save(input);
  };
  await f.tick();
  assert.equal(f.delivery.status, 'UNCERTAIN');
  await f.tick();
  assert.equal(f.delivery.status, 'SENT');
  assert.equal(f.sends(), 1);
});
test('scheduled sends recover a lost reply without posting again', async () => {
  const f = deliveryFixture({ unknown: true }); await f.tick(); assert.equal(f.delivery.status, 'UNCERTAIN');
  await f.tick(); await f.tick(); assert.equal(f.sends(), 1); assert.equal(f.delivery.status, 'SENT');
});
test('unconfirmed scheduled sends stop automatic resend; rejected sends fail explicitly', async () => {
  const f = deliveryFixture({ unknown: true, delivered: false }); await f.tick(); await f.tick();
  assert.equal(f.sends(), 1); assert.equal(f.delivery.status, 'UNCERTAIN');
  const rejected = deliveryFixture({ rejected: true }); await rejected.tick(); await rejected.tick();
  assert.equal(rejected.sends(), 1); assert.equal(rejected.delivery.status, 'FAILED');
});
test('cancelled claims and another-server destinations cannot send scheduled messages', async () => {
  for (const options of [{ claimed: false }, { wrongGuild: true }]) {
    const f = deliveryFixture(options); await f.tick(); assert.equal(f.sends(), 0);
  }
});

function monitorFixture({ unknown = false, env = {}, destinationGuildId = guildId,
  settings = { guildId, alertChannelId: channelId, alertsEnabled: true }, channelType = discord.ChannelType.GuildText,
  webhookChannelId = env.OPERATOR_ALERT_CHANNEL_ID, webhookAvailable = true, ready = true } = {}) {
  const files = new Map(), messages = new discord.Collection(), payloads = [], fetchedChannels = [], webhookRequests = [];
  let sends = 0, database = true, settingsAvailable = true;
  const filesystem = { mkdirSync() {}, existsSync: file => files.has(file), readFileSync: file => files.get(file),
    writeFileSync: (file, text) => files.set(file, text), renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); } };
  const api = { operations: { botSettings: { query: async () => { if (!settingsAvailable) throw Error('API down'); return settings; } },
    databaseProbe: { query: async () => { if (!database) throw Error('Down'); return { database: true }; } },
    workerProbe: { query: async () => ({ healthy: true }) } } };
  const send = async payload => {
    sends++; payloads.push(payload); messages.set(String(sends), { author: { id: 'bot' }, nonce: payload.nonce });
    if (unknown) { unknown = false; throw Error('Response lost'); } return { id: messageId };
  };
  const channel = { type: channelType, guildId: destinationGuildId, messages: { fetch: async () => messages }, send };
  const client = { user: { id: 'bot' }, isReady: () => ready, channels: { fetch: async id => { fetchedChannels.push(id); return channel; } } };
  const fetch = async (url, options) => {
    webhookRequests.push({ url, options });
    assert.equal(options.redirect, 'error');
    if (!webhookAvailable) throw Error('Private URL must not be exposed: ' + url);
    if (options.method === 'POST') {
      const message = await send(JSON.parse(options.body));
      return { ok: true, json: async () => message };
    }
    return { ok: true, json: async () => ({ channel_id: webhookChannelId }) };
  };
  const helper = () => load('packages/bot/src/lib/healthMonitor.ts', { fs: filesystem, '../trpc': { trpcNode: api } },
    { process: { env: { GUILD_ID: guildId, BOT_DATA_DIR: '/synthetic-data', ...env } }, fetch, AbortSignal }).checkOperatorHealth;
  return { helper, client, payloads, fetchedChannels, webhookRequests, sends: () => sends, setDatabase: value => { database = value; },
    setSettingsAvailable: value => { settingsAvailable = value; } };
}
test('operator monitoring sends one delayed outage notice and one recovery notice across restarts', async () => {
  const f = monitorFixture(); const up = { discord: true, redis: true, audio: true };
  f.setDatabase(false); await f.helper()(f.client, up, 1000); await f.helper()(f.client, up, 90000); assert.equal(f.sends(), 0);
  await f.helper()(f.client, up, 91000); await f.helper()(f.client, up, 120000); assert.equal(f.sends(), 1);
  f.setDatabase(true); await f.helper()(f.client, up, 150000); await f.helper()(f.client, up, 180000); assert.equal(f.sends(), 2);
});
test('an uncertain operator alert is reconciled instead of resent', async () => {
  const f = monitorFixture({ unknown: true }); const down = { discord: true, redis: false, audio: true };
  await f.helper()(f.client, down, 1000); await f.helper()(f.client, down, 91000); await f.helper()(f.client, down, 120000);
  assert.equal(f.sends(), 1);
});

const devAlertGuildId = '523456789012345678', devAlertChannelId = '1578025546175086684';
const alertRoute = { OPERATOR_ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/synthetic', OPERATOR_ALERT_CHANNEL_ID: devAlertChannelId };

test('live service failures and recovery go only to the configured dev channel, including during API outages', async () => {
  const f = monitorFixture({ env: alertRoute, destinationGuildId: devAlertGuildId });
  const down = { discord: true, redis: false, audio: true }, up = { ...down, redis: true };
  await f.helper()(f.client, down, 1000);
  f.setSettingsAvailable(false);
  await f.helper()(f.client, down, 91000);
  await f.helper()(f.client, down, 120000);
  f.setSettingsAvailable(true);
  await f.helper()(f.client, up, 150000);
  await f.helper()(f.client, up, 180000);
  assert.equal(f.sends(), 2);
  assert.equal(f.fetchedChannels.length, 0);
  const posts = f.webhookRequests.filter(request => request.options.method === 'POST');
  assert.equal(posts.length, 2);
  assert.ok(posts.every(request => request.url === alertRoute.OPERATOR_ALERT_WEBHOOK_URL + '?wait=true'));
  assert.match(f.payloads[0].content, new RegExp('server ' + guildId));
  assert.match(f.payloads[0].content, /redis has been unavailable/);
  assert.match(f.payloads[1].content, /redis has recovered/);
  assert.deepEqual(Array.from(f.payloads[0].allowed_mentions.parse), []);
});

test('the explicit alert route preserves enablement, source scope and destination checks', async () => {
  for (const options of [
    { settings: { guildId, alertsEnabled: false, alertChannelId: channelId } },
    { settings: { guildId: devAlertGuildId, alertsEnabled: true, alertChannelId: channelId } },
    { settings: null },
  ]) {
    const f = monitorFixture({ env: alertRoute, destinationGuildId: devAlertGuildId, ...options });
    await f.helper()(f.client, { discord: true, redis: false, audio: true }, 1000);
    await f.helper()(f.client, { discord: true, redis: false, audio: true }, 91000);
    assert.equal(f.sends(), 0);
  }
});

test('incomplete or malformed alert routes refuse delivery rather than falling back', async () => {
  for (const env of [
    { OPERATOR_ALERT_WEBHOOK_URL: alertRoute.OPERATOR_ALERT_WEBHOOK_URL },
    { OPERATOR_ALERT_CHANNEL_ID: devAlertChannelId },
    { ...alertRoute, OPERATOR_ALERT_CHANNEL_ID: 'invalid' },
    { ...alertRoute, OPERATOR_ALERT_WEBHOOK_URL: 'https://untrusted.invalid/webhook' },
  ]) {
    const f = monitorFixture({ env });
    await assert.rejects(f.helper()(f.client, { discord: true, redis: false, audio: true }, 1000), /Set OPERATOR_ALERT_WEBHOOK_URL/);
    assert.equal(f.sends(), 0);
  }
});

test('uncertain webhook alerts wait for review after restart without a second send or recovery', async () => {
  const f = monitorFixture({ env: alertRoute, destinationGuildId: devAlertGuildId, unknown: true });
  const down = { discord: true, redis: false, audio: true };
  await f.helper()(f.client, down, 1000);
  await f.helper()(f.client, down, 91000);
  await f.helper()(f.client, down, 120000);
  await f.helper()(f.client, { ...down, redis: true }, 150000);
  assert.equal(f.sends(), 1);
});

test('webhook destination failures never fall back to the live channel or expose credentials', async () => {
  for (const options of [{ webhookChannelId: channelId }, { webhookAvailable: false }]) {
    const f = monitorFixture({ env: alertRoute, ...options });
    const down = { discord: true, redis: false, audio: true };
    await f.helper()(f.client, down, 1000);
    await assert.rejects(f.helper()(f.client, down, 91000), error => {
      assert.equal(error.message, 'Operator alert webhook destination could not be verified.');
      assert.ok(!error.message.includes('synthetic'));
      return true;
    });
    assert.equal(f.sends(), 0);
    assert.equal(f.fetchedChannels.length, 0);
  }
});

test('webhook alerts need neither live-bot channel access nor a Discord gateway connection', async () => {
  const f = monitorFixture({ env: alertRoute, ready: false,
    settings: { guildId, alertsEnabled: true, alertChannelId: null } });
  const down = { discord: false, redis: true, audio: true };
  await f.helper()(f.client, down, 1000);
  await f.helper()(f.client, down, 91000);
  assert.equal(f.sends(), 1);
  assert.match(f.payloads[0].content, /discord has been unavailable/);
  assert.equal(f.fetchedChannels.length, 0);
});

test('direct bot-channel alerts still refuse another server or a voice channel', async () => {
  for (const options of [{ destinationGuildId: devAlertGuildId }, { channelType: discord.ChannelType.GuildVoice }]) {
    const f = monitorFixture(options), down = { discord: true, redis: false, audio: true };
    await f.helper()(f.client, down, 1000);
    await f.helper()(f.client, down, 91000);
    assert.equal(f.sends(), 0);
  }
});

test('a forged room control cannot change a room owned by someone else', async () => {
  let edits = 0, reply;
  const { handleRoomControl } = load('packages/bot/src/lib/roomControls.ts', { '../trpc': { trpcNode: { hub: { getTempChannelById: { query: async () => ({ tempChannel: { id: channelId, guildId, ownerId: userId } }) } } } } });
  const handled = await handleRoomControl({ isButton: () => true, isModalSubmit: () => false, inCachedGuild: () => true,
    customId: 'room:' + channelId + ':lock', user: { id: 'intruder' }, guildId, deferReply: async () => {}, editReply: async value => { reply = value; },
    guild: { channels: { fetch: async () => { edits++; } } } });
  assert.equal(handled, true); assert.equal(edits, 0); assert.match(reply, /Only the current room owner/);
});
test('room ownership synchronization grants the new owner before clearing the old grants and checkpoint', async () => {
  const events = [];
  const { syncRoomOwnership } = load('packages/bot/src/lib/roomControls.ts', { '../trpc': { trpcNode: { hub: {
    pendingOwnership: { query: async () => [{ id: channelId, guildId, ownerDiscordId: userId, previousOwnerDiscordId: guildId }] },
    finishOwnership: { mutate: async () => events.push('saved') },
  } } } });
  const channel = { type: discord.ChannelType.GuildVoice, guildId, permissionOverwrites: { edit: async (id, permissions) => {
    events.push(id); assert.equal(permissions.ManageChannels, id === userId ? true : null);
  } } };
  await syncRoomOwnership({ channels: { fetch: async () => channel } });
  assert.deepEqual(events, [userId, guildId, 'saved']);
});
test('role recovery repeats only idempotent role delivery, without any payment call', async () => {
  let grants = 0; const states = [];
  const api = { recovery: { expireAttempts: { mutate: async () => {} }, pending: { query: async () => [{ id: 'role', kind: 'ROLE_DELIVERY', guildId, userDiscordId: userId, roleId: channelId }] },
    progress: { mutate: async ({ status }) => states.push(status) } } };
  const { processRecoveryActions } = load('packages/bot/src/lib/recoveryActions.ts', { '../trpc': { trpcNode: api } });
  const client = { guilds: { fetch: async () => ({ members: { fetch: async () => ({ roles: { add: async () => { grants++; } } }) }, roles: { fetch: async () => ({ editable: true }) } }) } };
  await processRecoveryActions(client); assert.equal(grants, 1); assert.deepEqual(states, ['SENDING', 'DONE']);
});

test('legacy date readiness recognizes sentinels and catches mismatches without changing rows', async () => {
  const { inspectLegacyRows, compareDate } = require('./legacy-date-readiness.cjs');
  assert.equal(compareDate('0', null), true); assert.equal(compareDate('invalid', null), false);
  assert.equal(compareDate('1700000000', new Date(1700000000000), 1000), true);
  const user = { id: 'synthetic', lastMessageDate: '0', lastMessageRewardAt: null, lastRobDate: 'bad', lastRobAt: null,
    lastHeistDate: '0', lastHeistAt: null, lastCoinFlipDate: '0', lastCoinFlipAt: null, lastBodyguardDate: '0', lastBodyguardAt: null, jailTime: '0', jailDurationSeconds: null };
  const report = inspectLegacyRows('User', [user]);
  assert.deepEqual(report.issues, { 'User.lastRobDate': 1 });
});

test('all formerly text-only slash handlers acknowledge first and reach their shared command logic with options', async () => {
  const context = load('packages/bot/src/lib/commandContext.ts');
  const commands = [
    ['economy/add-bank.ts', 'AddBankCommand', 25], ['economy/take-bank.ts', 'TakeBankCommand', 25],
    ['economy/econstats.ts', 'EconStatsCommand', undefined], ['economy/heist.ts', 'HeistCommand', ''],
    ['economy/holdup.ts', 'HoldupCommand', ''], ['economy/russian-roulette.ts', 'RussianRouletteCommand', '25'],
    ['economy/superstarboard.ts', 'SuperStarboardCommand', undefined], ['guild/snipe.ts', 'SnipeCommand', 25],
    ['guild/change-avatar.ts', 'ChangeAvatarCommand', undefined], ['fun/opticrat.ts', 'OpticRatCommand', undefined],
    ['fun/horo.ts', 'HoroCommand', 'daily, aries'], ['fun/tarot.ts', 'TarotCommand', 'reading'], ['fun/tsujiura.ts', 'TsujiuraCommand', undefined],
  ];
  for (const [file, name, expected] of commands) {
    const events = [];
    const exports = load('packages/bot/src/commands/' + file, {
      '../../lib/commandContext': context, '../../lib/gameLobbies': {}, '../../lib/lifecycle': {},
      '../../lib/gameLobby': {}, '../../lib/rouletteReveal': {},
      '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': { Command: class {}, container: {} },
      '../../trpc': {}, 'node-fetch': { default: async () => { throw Error('External service must not run in this routing test'); } },
      sharp: {}, 'node-html-parser': {},
    }, { Buffer });
    const Constructor = exports[name] ?? Object.values(exports).find(value => typeof value === 'function');
    assert.ok(Constructor, file);
    const command = new Constructor();
    command.execute = async (source, argument) => {
      assert.equal(events[0], 'deferred', file); assert.equal(source.id, messageId); assert.equal(source.author.id, userId);
      assert.equal(argument, expected, file); events.push('executed');
    };
    await command.chatInputRun({ id: messageId, user: { id: userId }, guildId, channelId, createdAt: new Date(),
      inCachedGuild: () => true, guild: { members: { fetch: async () => ({ id: userId }) } }, channel: { send: async () => {} },
      deferReply: async () => events.push('deferred'), editReply: async () => events.push('replied'),
      deleteReply: async () => events.push('deleted'),
      options: { getUser: () => null, getAttachment: () => null, getInteger: () => 25,
        getString: name => ({ action: 'create', style: 'daily', sign: 'aries', reading: 'reading' })[name] ?? null },
    });
    const silent = ['economy/heist.ts', 'economy/holdup.ts', 'economy/russian-roulette.ts'].includes(file);
    assert.deepEqual(events, ['deferred', 'executed', silent ? 'deleted' : 'replied'], file);
  }
});

test('say posts the supplied text with mentions disabled after acknowledging the command', async () => {
  const events = [], payloads = [];
  const { SayCommand } = load('packages/bot/src/commands/guild/say.ts', {
    '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': { Command: class {} },
    '../../lib/commandContext': load('packages/bot/src/lib/commandContext.ts'),
  });
  await new SayCommand().chatInputRun({ id: messageId, guildId, channelId, user: { id: userId }, createdAt: new Date(), inCachedGuild: () => true,
    guild: { members: { fetch: async () => ({ id: userId }) } }, channel: { send: async payload => { assert.equal(events[0], 'deferred'); payloads.push(payload); } },
    deferReply: async () => events.push('deferred'), editReply: async () => events.push('replied'),
    options: { getUser: () => null, getAttachment: () => null, getString: () => '@everyone test' },
  });
  assert.equal(payloads[0].content, '@everyone test'); assert.equal(payloads[0].allowedMentions.parse.length, 0);
});

test('playback tests refuse an occupied player and clean up their own short sample', async () => {
  const { EventEmitter } = require('node:events');
  for (const occupied of [true, false]) {
    const gate = new Set(), players = new Map(), responses = [];
    players.resolve = players.get.bind(players);
    let loads = 0, disconnected = 0;
    if (occupied) players.set(guildId, {});
    const music = { players, queues: { get: () => ({ getCurrentTrack: async () => null, tracks: async () => [] }) },
      loadTracks: async () => { loads++; return { loadType: 'TRACK_LOADED', tracks: [{ track: 'fixture', info: { length: 1000, isStream: false } }] }; },
      createPlayer: () => {
        const player = new EventEmitter(); Object.assign(player, { voice: { connect: async () => {}, disconnect: () => { disconnected++; } }, setVolume: async () => {},
          play: async () => { player.emit('trackStart'); player.emit('trackEnd', {}, 'finished'); } });
        players.set(guildId, player); return player;
      }, destroyPlayer: () => players.delete(guildId),
    };
    const { MusicTestCommand } = load('packages/bot/src/commands/music/music-test.ts', {
      '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': { Command: class {}, container: { client: { music } } },
      '../../lib/musicTest': { musicTests: gate },
    }, { setTimeout, clearTimeout });
    players.create = music.createPlayer; players.destroy = music.destroyPlayer;
    await new MusicTestCommand().chatInputRun({ guildId, user: { id: userId }, guild: { members: { fetch: async () => ({ voice: { channel: { id: channelId } } }) } },
      deferReply: async () => {}, editReply: async message => responses.push(message), options: { getString: () => 'https://audio.example.invalid/test.wav' } });
    assert.equal(loads, occupied ? 0 : 1); assert.equal(disconnected, occupied ? 0 : 1); assert.equal(gate.size, 0);
    assert.match(responses.at(-1), occupied ? /in use/ : /started and ended/);
  }
});
