// Real feature helpers with a virtual filesystem and synthetic Discord/API boundaries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const discord = require('discord.js');
const root = path.resolve(__dirname, '..');
const guildId = '123456789012345678', channelId = '223456789012345678', messageId = '323456789012345678';
function load(file, deps, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, console: { error() {} }, ...globals, require(id) {
    if (id === '@bbc-bot/node/userErrors.cjs') return require(id);
    if (id === './economyResult' || id === '../economyResult') return load('packages/api/src/economyResult.ts', { 'node:zlib': require('node:zlib') });
    if (Object.hasOwn(deps, id)) return deps[id];
    if (id === '@bbc-bot/node/colorRoles.cjs') return require(id);
    throw Error('Unexpected offline dependency: ' + id);
  } });
  return exports;
}
test('preserved color-role delivery retries voucher consumption before confirming the claim and removes expired roles', async () => {
  const { colors, colorVouchers } = require('@bbc-bot/node/colorRoles.cjs');
  const roleId = colors[0].value, voucherRoleId = colorVouchers['Color Role'].roleId;
  const claim = { id: messageId, guildId, userDiscordId: channelId, roleId, voucherRoleId,
    delivered: false, deliveryStarted: true, expiresAt: new Date(Date.now() + 60000) };
  const held = new Set([roleId, voucherRoleId]); let rejectConsumption = true, confirmations = 0, closes = 0, adds = 0;
  const member = { roles: { cache: { has: id => held.has(id) },
    add: async () => { adds++; }, remove: async id => { if (id === voucherRoleId && rejectConsumption) throw Error('Temporary Discord error'); held.delete(id.id ?? id); } } };
  const roles = new Map([[roleId, { id: roleId, editable: true }], [voucherRoleId, { id: voucherRoleId, editable: true }]]);
  const guild = { id: guildId, roles: { fetch: async () => roles }, members: { fetch: async () => member } };
  const { processColorRoleClaims } = load('packages/bot/src/lib/colorRoleClaims.ts', {
    'discord.js': discord, '../trpc': { trpcNode: { colorRole: {
      due: { query: async () => [claim] }, markDelivered: { mutate: async () => { confirmations++; claim.delivered = true; } },
      close: { mutate: async () => { closes++; } }, startDelivery: { mutate: async () => { throw Error('Must not redeliver a present role'); } },
    } } },
  });
  await processColorRoleClaims(guild);
  assert.equal(confirmations, 0); assert.ok(held.has(voucherRoleId)); assert.equal(adds, 0);
  rejectConsumption = false;
  await processColorRoleClaims(guild);
  assert.equal(confirmations, 1); assert.ok(!held.has(voucherRoleId)); assert.ok(held.has(roleId)); assert.equal(adds, 0);
  claim.expiresAt = new Date(Date.now() - 1);
  await processColorRoleClaims(guild);
  assert.ok(!held.has(roleId)); assert.equal(closes, 1);
});

function virtualFiles(initial = {}) {
  const files = new Map(Object.entries(initial));
  let failedTarget;
  return { files, failRename: target => { failedTarget = target; }, fs: {
    mkdirSync() {}, existsSync: file => files.has(file),
    readFileSync: file => { if (!files.has(file)) throw Error('Missing fixture file'); return files.get(file); },
    writeFileSync: (file, text) => files.set(file, text),
    renameSync: (from, to) => { if (to === failedTarget) { failedTarget = undefined; throw Error('Injected rename failure'); }
      files.set(to, files.get(from)); files.delete(from); },
  } };
}
function topics(options = {}) {
  const v = virtualFiles({ '/topics': options.source ?? 'first\nsecond' });
  const sent = new discord.Collection(); let sends = 0;
  const channel = { client: { user: { id: 'bot' } }, messages: { fetch: async () => sent },
    send: async payload => { sends++; if (options.beforeSend) await options.beforeSend(payload);
      if (options.deliver !== false) sent.set(messageId, { author: { id: 'bot' }, nonce: payload.nonce });
      if (options.unknown) throw Error('Response lost'); return { id: messageId }; } };
  const helper = () => load('packages/bot/src/lib/topicDelivery.ts', { fs: v.fs, 'discord.js': discord,
    './topicState': { topicFile: () => '/topics' } }, { Math: Object.assign(Object.create(Math), { random: () => 0 }) }).sendScheduledTopic;
  return { ...v, helper, channel, sends: () => sends };
}
test('topics remain queued during send and the persisted deadline survives helper recreation', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = topics({ beforeSend: () => gate });
  const pending = f.helper()(f.channel, 1000);
  assert.equal(f.files.get('/topics'), 'first\nsecond');
  release(); await pending;
  assert.equal(f.files.get('/topics'), 'second');
  await f.helper()(f.channel, 2000);
  assert.equal(f.sends(), 1);
});
test('unknown topic sends reconcile the original nonce without sending or consuming twice', async () => {
  const f = topics({ unknown: true });
  await assert.rejects(f.helper()(f.channel, 1000));
  assert.equal(f.files.get('/topics'), 'first\nsecond');
  await f.helper()(f.channel, 2000);
  assert.equal(f.files.get('/topics'), 'second'); assert.equal(f.sends(), 1);
  const absent = topics({ unknown: true, deliver: false });
  await assert.rejects(absent.helper()(absent.channel, 1000));
  await assert.rejects(absent.helper()(absent.channel, 2000), /uncertain/);
  assert.equal(absent.sends(), 1); assert.equal(absent.files.get('/topics'), 'first\nsecond');
});
test('a failed queue commit recovers the same removal even with duplicate topic text', async () => {
  const f = topics({ source: 'repeat\nrepeat' }); f.failRename('/topics');
  await assert.rejects(f.helper()(f.channel, 1000));
  await f.helper()(f.channel, 2000);
  assert.equal(f.files.get('/topics'), 'repeat'); assert.equal(f.sends(), 1);
});
test('bulk staff changes wait for every target and report unconfirmed targets', async () => {
  const calls = []; let release, complete = false;
  const gate = new Promise(resolve => { release = resolve; });
  const { adjustStaffWallets } = load('packages/bot/src/lib/staffWallet.ts', { '../trpc': { trpcNode: {
    user: { adjustWallet: { mutate: async input => { calls.push(input); if (input.id === 'second') await gate;
      if (input.id === 'third') throw Error('unknown'); return { skipped: false }; } } },
  } } });
  const pending = adjustStaffWallets(['first', 'second', 'third'].map(id => ({ id, username: id })), 10, messageId, guildId, guildId)
    .then(result => { complete = true; return result; });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(calls.length, 2); assert.equal(complete, false);
  release(); const result = await pending;
  assert.equal(result.succeeded, 2); assert.deepEqual(Array.from(result.failed), ['third']);
});
test('restart recovery closes journaled lobbies without replaying game settlements', async () => {
  const v = virtualFiles(); let sent = 0;
  const { rememberLobby, cancelInterruptedLobbies } = load('packages/bot/src/lib/gameLobbies.ts', { fs: v.fs, path },
    { process: { env: { BOT_DATA_DIR: '/data' } } });
  rememberLobby({ id: messageId, kind: 'heist', guildId, channelId });
  const client = { channels: { fetch: async () => ({ guildId, isTextBased: () => true, send: async () => { sent++; } }) } };
  await cancelInterruptedLobbies(client); await cancelInterruptedLobbies(client);
  assert.equal(sent, 1);
});

test('restart recovery edits the saved lobby message and removes stale controls', async () => {
  const v = virtualFiles(); const edits = []; let sent = 0;
  const { rememberLobby, cancelInterruptedLobbies } = load('packages/bot/src/lib/gameLobbies.ts', { fs: v.fs, path },
    { process: { env: { BOT_DATA_DIR: '/data' } } });
  rememberLobby({ id: messageId, kind: 'roulette', guildId, channelId });
  rememberLobby({ id: messageId, kind: 'roulette', guildId, channelId, messageId });
  const client = { channels: { fetch: async () => ({ guildId, isTextBased: () => true,
    messages: { fetch: async id => { assert.equal(id, messageId); return { edit: async payload => edits.push(payload) }; } },
    send: async () => { sent++; },
  }) } };
  await cancelInterruptedLobbies(client); await cancelInterruptedLobbies(client);
  assert.equal(edits.length, 1); assert.equal(sent, 0);
  assert.deepEqual(Array.from(edits[0].components), []); assert.deepEqual(Array.from(edits[0].embeds), []);
  assert.match(edits[0].content, /Ask staff/); assert.doesNotMatch(edits[0].content, /coin history/);
});

test('restart recovery retains temporary Discord failures and falls back only for a deleted lobby', async () => {
  const v = virtualFiles(); let code = 503, sent = 0;
  const { rememberLobby, cancelInterruptedLobbies } = load('packages/bot/src/lib/gameLobbies.ts', { fs: v.fs, path },
    { process: { env: { BOT_DATA_DIR: '/data' } } });
  rememberLobby({ id: messageId, kind: 'heist', guildId, channelId, messageId });
  const client = { channels: { fetch: async () => ({ guildId, isTextBased: () => true,
    messages: { fetch: async () => { throw { code }; } }, send: async () => { sent++; },
  }) } };
  await cancelInterruptedLobbies(client); assert.equal(sent, 0);
  code = 10008;
  await cancelInterruptedLobbies(client); await cancelInterruptedLobbies(client); assert.equal(sent, 1);
});
test('the internal health endpoint authenticates before reading service state', () => {
  let snapshots = 0;
  const { healthHandler } = load('packages/bot/src/lib/health.ts', { 'node:crypto': require('node:crypto') });
  const handler = healthHandler(() => { snapshots++; return { ready: true, discord: true, redis: true, audio: false }; }, 's'.repeat(32));
  let code, body;
  const response = { writeHead: value => { code = value; }, end: value => { body = value; } };
  handler({ headers: {}, method: 'GET', url: '/health' }, response);
  assert.equal(code, 401); assert.equal(snapshots, 0);
  handler({ headers: { authorization: 'Bearer ' + 's'.repeat(32) }, method: 'GET', url: '/health' }, response);
  assert.equal(code, 200); assert.equal(JSON.parse(body).audio, false);
});

function requests({ unknown = false, deliver = true, reroll = false } = {}) {
  const request = { id: '00000000-0000-4000-8000-000000000001', guildId, action: reroll ? 'REROLL' : 'CREATE', status: 'PENDING',
    winners: [], messageId: null, payload: reroll ? { giveawayId: messageId } : {
      channelId, prize: 'Prize', entryFee: 0, endsAt: '2027-12-01T00:00:00.000Z', numOfWinners: 1, maxEntriesPerUser: 1,
    } };
  let sends = 0, creates = 0;
  const messages = new discord.Collection();
  const giveaways = new Map(reroll ? [[messageId, { giveawayId: messageId, messageId, guildId, channelId, ended: true, prize: 'Prize', numOfWinners: 1 }]] : []);
  function message(id, embeds) {
    return { id, author: { id: 'bot' }, embeds, edit: async payload => { if (payload.embeds) messages.get(id).embeds = payload.embeds.map(embed => embed.toJSON()); } };
  }
  if (reroll) messages.set(messageId, message(messageId, []));
  const api = { giveaway: {
    pendingRequests: { query: async () => request.status === 'DONE' ? [] : [structuredClone(request)] },
    requestProgress: { mutate: async input => { const { id, ...data } = input; Object.assign(request, data); return structuredClone(request); } },
    noteRequestError: { mutate: async ({ error }) => { request.error = error; } },
    getById: { mutate: async ({ giveawayId }) => giveaways.get(giveawayId) ?? null },
    create: { mutate: async input => { creates++; giveaways.set(input.giveawayId, input); } },
    getEntries: { mutate: async () => [{ userId: guildId }] },
  } };
  const channel = { type: discord.ChannelType.GuildText, guildId, messages: { fetch: async input => typeof input === 'string' ? messages.get(input) : messages },
    send: async payload => { sends++; const id = reroll ? '423456789012345678' : messageId;
      const posted = message(id, payload.embeds.map(embed => embed.toJSON()));
      if (deliver) messages.set(id, posted);
      if (unknown) { unknown = false; throw Error('Response lost'); }
      return posted; } };
  const { processGiveawayRequests } = load('packages/bot/src/lib/giveawayRequests.ts', {
    'node:crypto': require('node:crypto'), 'discord.js': discord, '../trpc': { trpcNode: api },
    './giveawayCompletion': { drawWinners: entries => entries.map(entry => entry.userId).slice(0, 1) },
  }, { process: { env: { GUILD_ID: guildId } } });
  const client = { user: { id: 'bot' }, channels: { fetch: async () => channel } };
  return { request, tick: () => processGiveawayRequests(client), sends: () => sends, creates: () => creates };
}
test('dashboard giveaway creation recovers a lost Discord response and creates payable buttons only once', async () => {
  const f = requests({ unknown: true });
  await f.tick(); assert.equal(f.request.status, 'SENDING'); assert.equal(f.creates(), 0);
  await f.tick(); await f.tick();
  assert.equal(f.request.status, 'DONE'); assert.equal(f.sends(), 1); assert.equal(f.creates(), 1);
});
test('an unconfirmed giveaway send is retained for review instead of automatically resent', async () => {
  const f = requests({ unknown: true, deliver: false });
  await f.tick(); await f.tick();
  assert.equal(f.request.status, 'SENDING'); assert.equal(f.sends(), 1); assert.equal(f.creates(), 0);
});
test('reroll requests persist the draw and recover an uncertain announcement without another draw', async () => {
  const f = requests({ unknown: true, reroll: true });
  await f.tick(); assert.equal(f.request.status, 'SENDING');
  const winners = [...f.request.winners];
  await f.tick(); await f.tick();
  assert.equal(f.request.status, 'DONE'); assert.deepEqual(f.request.winners, winners); assert.equal(f.sends(), 1);
});

test('occupied temporary rooms survive an owner leaving; the last guest removes the room and registration', async () => {
  for (const occupied of [true, false]) {
    const events = [];
    const channel = { members: { size: occupied ? 1 : 0 }, isVoiceBased: () => true, delete: async () => events.push('discord deleted') };
    const api = { guild: { getGuild: { query: async () => ({ guild: null }) } }, hub: {
      getTempChannelById: { query: async () => ({ tempChannel: { id: channelId } }) },
      getTempChannel: { query: async () => ({ tempChannel: occupied ? { id: channelId } : null }) },
      deleteTempChannel: { mutate: async () => events.push('registration deleted') },
    } };
    const { VoiceStateUpdateListener } = load('packages/bot/src/listeners/tempchannels/voiceStateUpdate.ts', {
      '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': { Listener: class {} },
      'discord.js': discord, '../../trpc': { trpcNode: api },
      '../../lib/roomControls': { transferRoom: async () => {} },
    });
    const guild = { id: guildId, channels: { fetch: async () => channel } };
    await new VoiceStateUpdateListener().run({ guild, member: { id: guildId }, channelId, channel }, { guild, channelId: null });
    assert.deepEqual(events, occupied ? [] : ['discord deleted', 'registration deleted']);
  }
});

test('paged command lists restrict controls to their requester and retain the last loaded page on failure', async () => {
  const handlers = new Map(), payloads = [], pages = [], notices = [];
  const collector = { on: (name, handler) => handlers.set(name, handler) };
  const message = { createMessageComponentCollector: () => collector, edit: async payload => payloads.push(payload) };
  const source = { id: messageId, author: { id: guildId }, reply: async payload => { payloads.push(payload); return message; } };
  const { pagedList } = load('packages/bot/src/lib/pagedList.ts', { 'discord.js': discord,
    './lifecycle': { trackCollector: value => value, isStopping: () => false } });
  await pagedList(source, 'Test', async page => { pages.push(page); if (page === 2) throw Error('Offline'); return { lines: ['Row ' + page], hasMore: true }; });
  const button = id => ({ user: { id }, customId: messageId + ':next', deferUpdate: async () => {},
    editReply: async payload => payloads.push(payload), followUp: async payload => notices.push(payload), reply: async payload => notices.push(payload) });
  await handlers.get('collect')(button('someone else'));
  assert.deepEqual(pages, [0]);
  await handlers.get('collect')(button(guildId));
  assert.equal(payloads.at(-1).embeds[0].toJSON().footer.text, 'Page 2');
  await handlers.get('collect')(button(guildId));
  assert.equal(payloads.at(-1).embeds[0].toJSON().description, 'Row 1');
  assert.equal(notices.length, 2);
  handlers.get('end')();
  assert.deepEqual(Array.from(payloads.at(-1).components), []);
});

test('leaderboard slash and text commands page large guilds using POST with member IDs in the body', async t => {
  const { EventEmitter } = require('node:events');
  const { PaginatedMessage } = require('@sapphire/discord.js-utilities');
  const { createHTTPServer } = require('@trpc/server/adapters/standalone');
  const { createTRPCProxyClient, httpLink } = require('@trpc/client');
  const superjson = require('superjson').default;
  const fetch = require('node-fetch');
  const trpc = load('packages/api/src/trpc.ts', { '@trpc/server': require('@trpc/server'), superjson: require('superjson') });
  const economy = load('packages/api/src/economy.ts', { '@trpc/server': require('@trpc/server'), zod: require('zod') });
  const gameplay = load('packages/api/src/gameplayResponse.ts', {});
  const { userRouter } = load('packages/api/src/routers/user.ts', {
    '../boundedArray': load('packages/api/src/boundedArray.ts', { zod: require('zod') }),
    '../trpc': trpc, '../economy': economy, '../gameplayResponse': gameplay,
    '@trpc/server': require('@trpc/server'), zod: require('zod'),
  });
  const memberIds = Array.from({ length: 1000 }, (_, index) => String(BigInt(guildId) + BigInt(index)));
  const entries = memberIds.slice(0, 21).map((discordId, index) => ({ discordId, cash: 100 - index, rank: index + 1, hasFakeId: index === 0 }));
  const requests = [], databaseCalls = [];
  let failPage = false;
  const { server } = createHTTPServer({ router: trpc.t.router({ user: userRouter }),
    createContext: () => ({ botAuthenticated: true, prisma: {
      $queryRaw: async (_sql, membership, offset, limit, viewer) => {
        assert.deepEqual(JSON.parse(membership), memberIds);
        assert.equal(viewer, memberIds[20]);
        databaseCalls.push({ offset, limit });
        return [{ entries: entries.slice(offset, offset + limit), userRank: 21, totalEntries: entries.length }];
      },
    } }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = createTRPCProxyClient({ transformer: superjson, links: [httpLink({
    url: `http://127.0.0.1:${server.address().port}`,
    fetch: async (url, options) => {
      const input = superjson.deserialize(JSON.parse(options.body));
      if (failPage && input.page === 1) throw Error('Offline');
      assert.deepEqual(input.memberIds, memberIds);
      assert.equal(options.method, 'POST');
      assert.ok(Buffer.byteLength(url) < 100);
      requests.push(input);
      return fetch(url, options);
    },
  })] });
  class OfflinePagination extends PaginatedMessage {
    setUpCollector(channel, user) {
      this.collector = new EventEmitter();
      this.collector.stop = () => this.collector.emit('end', null, 'user');
      this.collector.on('end', this.handleEnd.bind(this));
    }
  }
  const instance = (Type, values) => Object.create(Type.prototype, Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { value, writable: true, configurable: true }])));
  let coinEmoji;
  const { LeaderboardCommand } = load('packages/bot/src/commands/economy/leaderboard.ts', {
    '@sapphire/decorators': { ApplyOptions: () => value => value }, '@sapphire/framework': { Command: class {} },
    '@sapphire/discord.js-utilities': { PaginatedMessage: OfflinePagination }, 'discord.js': discord,
    '../../trpc': { trpcNode: { user: client.user, setting: { getByKey: { mutate: async ({ key }) => {
      assert.equal(key, 'coinEmoji'); return coinEmoji;
    } } } } },
    '../../lib/lifecycle': { trackCollector: value => value, isStopping: () => false },
  });
  for (const slash of [true, false]) {
    coinEmoji = slash ? '<:configured_coin:123456789012345678>' : '🪙';
    const payloads = [];
    const response = instance(discord.Message, { id: messageId, edit: async payload => payloads.push(payload) });
    const respond = async payload => { payloads.push(payload); return response; };
    const user = { id: memberIds[20], bot: false };
    const guild = { name: 'Test guild', iconURL: () => 'https://example.com/guild.png', members: { cache: new Map(memberIds.map(id => [id, {}])) } };
    const channel = { type: discord.ChannelType.GuildText, guild, send: respond };
    const source = instance(slash ? discord.ChatInputCommandInteraction : discord.Message, {
      id: messageId, guild, channel, user, author: user, deferred: false, replied: false,
      ...(slash ? { deferReply: async () => { source.deferred = true; }, editReply: respond } : {}),
    });
    if (!slash) delete source.user;
    const command = new LeaderboardCommand();
    const display = slash ? await command.chatInputRun(source) : await command.messageRun(source);
    const limit = slash ? 20 : 15;
    const first = payloads[0].embeds[0].toJSON();
    const firstLines = first.fields.map(field => field.value).join('\n');
    assert.equal(firstLines.split('\n').length, limit);
    assert.equal(first.color, 0xff0000);
    assert.equal(first.title, undefined); assert.equal(first.description, undefined);
    assert.equal(first.author.name, guild.name); assert.equal(first.author.icon_url, guild.iconURL());
    assert.equal(first.fields[0].name, 'Leaderboard');
    assert.match(firstLines, /^\*\*1\.\*\* \*\*[^\n]+\*\*・/);
    assert.ok(firstLines.split('\n')[0].endsWith('・' + coinEmoji + '100'));
    assert.ok(first.fields.every(field => field.value.length <= 1024));
    if (slash) assert.ok(first.fields.length > 1, 'Long custom emoji rows fit within Discord field limits');
    assert.ok(!firstLines.includes('<@' + memberIds[0] + '>'), 'Fake IDs remain anonymous');
    assert.equal(first.footer.text, '1 / 2 - Your leaderboard rank: 21');
    assert.equal(databaseCalls.at(-1).offset, 0, 'Later pages are not eagerly loaded');
    const controlIds = payloads[0].components.flatMap(row => row.components.map(component =>
      (typeof component.toJSON === 'function' ? component.toJSON() : component).custom_id));
    assert.deepEqual(controlIds.sort(), PaginatedMessage.defaultActions.map(action => action.customId).sort());
    const button = instance(discord.ButtonInteraction, { user, channel, customId: '@sapphire/paginated-messages.nextPage',
      deferred: false, deferUpdate: async () => { button.deferred = true; }, editReply: respond });
    await display.handleCollect(user, channel, button);
    const next = payloads[1].embeds[0].toJSON();
    const nextLines = next.fields.map(field => field.value).join('\n');
    assert.equal(nextLines.split('\n').length, 21 - limit);
    assert.ok(nextLines.startsWith('**' + (limit + 1) + '.**'));
    assert.equal(next.footer.text, '2 / 2 - Your leaderboard rank: 21');
    assert.deepEqual(databaseCalls.slice(-2), [{ offset: 0, limit: limit + 1 }, { offset: limit, limit: limit + 1 }]);
    assert.deepEqual(requests.slice(-2).map(({ page, limit }) => ({ page, limit })), [{ page: 0, limit }, { page: 1, limit }]);
    button.customId = '@sapphire/paginated-messages.previousPage';
    await display.handleCollect(user, channel, button);
    assert.equal(display.index, 0);
    display.messages[1] = null;
    button.customId = '@sapphire/paginated-messages.nextPage';
    const notices = [];
    button.followUp = async payload => notices.push(payload);
    failPage = true;
    const beforeFailure = payloads.length;
    await display.handleCollect(user, channel, button);
    failPage = false;
    assert.equal(display.index, 0); assert.equal(payloads.length, beforeFailure);
    assert.equal(notices[0].content, 'Botlog could not load this page. Try the page control again shortly, or rerun the command.');
    await display.handleEnd(null, 'idle');
    assert.deepEqual(Array.from(payloads.at(-1).components), []);
    PaginatedMessage.handlers.clear(); PaginatedMessage.messages.clear();
  }
  assert.equal(requests.length, 4);
});

test('command failure logs retain safe diagnostics and omit raw errors and request data', async () => {
  const { EventEmitter } = require('node:events');
  const client = new EventEmitter(), logs = [], replies = [];
  client.music = new EventEmitter();
  const { ErrorListeners } = load('packages/bot/src/lib/errorListeners.ts', {
    '@sapphire/framework': { container: { client } },
    './utils/logger': { default: { error: message => logs.push(message), warn: message => logs.push(message) } },
  });
  ErrorListeners();
  const privateData = 'Bearer private-token memberIds=' + guildId;
  const interaction = { isAutocomplete: () => false, isRepliable: () => true, deferred: true,
    editReply: async payload => replies.push(payload) };
  const command = { name: 'leaderboard' };
  client.emit('chatInputCommandError', { name: 'TRPCClientError', message: privateData, stack: privateData,
    meta: { response: { status: 431 }, request: privateData } }, { command, interaction });
  assert.deepEqual(JSON.parse(logs[0].slice(logs[0].indexOf('{'))), { command: 'leaderboard', errorType: 'TRPCClientError', httpStatus: 431 });
  const message = { content: privateData, reply: async payload => replies.push(payload) };
  client.emit('messageCommandError', { name: 'TRPCClientError', message: privateData,
    data: { code: 'UNAUTHORIZED', httpStatus: 401, input: privateData } }, { command, message });
  assert.deepEqual(JSON.parse(logs[1].slice(logs[1].indexOf('{'))), { command: 'leaderboard', errorType: 'TRPCClientError', code: 'UNAUTHORIZED', httpStatus: 401 });
  client.emit('messageCommandError', { name: 'TRPCClientError', cause: { code: 'ECONNREFUSED', message: privateData } }, { command, message });
  assert.equal(JSON.parse(logs[2].slice(logs[2].indexOf('{'))).code, 'ECONNREFUSED');
  for (const error of [null, privateData, { name: privateData, code: privateData, status: 123456789 }]) {
    client.emit('messageCommandError', error, { command, message });
    assert.deepEqual(JSON.parse(logs.at(-1).slice(logs.at(-1).indexOf('{'))), { command: 'leaderboard', errorType: 'Unknown' });
  }
  assert.ok(logs.every(log => !log.includes('private-token') && !log.includes(guildId) && !log.includes('memberIds')));
  assert.match(replies[0].content, /could not complete `leaderboard`/);
  assert.deepEqual(Array.from(replies[0].components), []);
  assert.match(replies[1], /could not authenticate with its application service/);
  assert.ok(replies.every(reply => !JSON.stringify(reply).includes('private-token')));
});

test('buy autocomplete returns every matching item up to the Discord limit and supports no matches', async () => {
  for (const count of [0, 4, 30]) {
    const { BuyCommand } = load('packages/bot/src/commands/economy/buy.ts', {
      '@sapphire/decorators': { ApplyOptions: () => value => value },
      '@sapphire/framework': { Command: class {}, container: {} }, 'discord.js': discord,
      '../../trpc': { trpcNode: { item: { search: { query: async ({ prefix }) => {
        assert.equal(prefix, 'item'); return Array.from({ length: count }, (_, index) => ({ name: 'Item ' + index }));
      } } } } },
    });
    let response;
    await new BuyCommand().autocompleteRun({ options: { getString: () => 'ITEM' }, respond: async value => { response = value; } });
    assert.equal(response.length, Math.min(count, 25));
    assert.ok(response.every((entry, index) => entry.name === 'Item ' + index && entry.value === entry.name));
  }
});

function shopFixture(options = {}) {
  const names = ['Bodyguard', 'Unstable Potion', 'Luck Potion', 'Refresher Orb', 'Color Role S',
    'Color Role', 'Sentry Ward', 'Fortune Amulet', 'Fake ID'];
  const ids = [80, 41, 20, 12, 70, 60, 90, 30, 50];
  const prices = [5, 100, 125, 300, 800, 1300, 3000, 10000, 25000];
  const f = {
    items: names.map((name, index) => ({ id: ids[index], name, description: name + ': ' + 'full description '.repeat(25),
      emoji: '🛍️', buyPrice: prices[index], percentage: index === 0, stock: index === 0 ? -1 : index === 1 ? 0 : 23 })),
    loads: [], messages: [], edits: [], notices: [], acknowledgements: [], handlers: new Map(),
    beforeLoad: null, beforeEdit: null, rejectLoad: false, rejectEdit: false, stopping: false, purchases: 0,
  };
  const plain = value => JSON.parse(JSON.stringify(value));
  const collector = { on(name, handler) { f.handlers.set(name, handler); return collector; } };
  const message = {
    createMessageComponentCollector(config) { f.filter = config.filter; f.duration = config.time; return collector; },
    async edit(value) {
      if (f.beforeEdit) await f.beforeEdit(value);
      if (f.rejectEdit) throw Error('Discord edit failed');
      const payload = plain(value);
      f.payload = { ...f.payload, ...payload }; f.edits.push(payload); return message;
    },
  };
  const publish = async value => { f.payload = plain(value); f.messages.push(f.payload); return message; };
  const { ShopCommand } = load('packages/bot/src/commands/economy/shop.ts', {
    '@sapphire/decorators': { ApplyOptions: () => value => value },
    '@sapphire/framework': { Command: class {} }, 'discord.js': discord,
    '../../lib/lifecycle': { isStopping: () => f.stopping, trackCollector: value => value, trackWork: value => value },
    '../../trpc': { trpcNode: {
      setting: { getByKey: { mutate: async ({ key }) => { assert.equal(key, 'coinEmoji'); return '🪙'; } } },
      item: {
        page: { query: async ({ page }) => {
          f.loads.push(page); if (f.beforeLoad) await f.beforeLoad(page);
          if (f.rejectLoad) throw Error('API read failed');
          const items = [...f.items].sort((a, b) => a.buyPrice - b.buyPrice || a.id - b.id);
          return { items: items.slice(page * 4, page * 4 + 4), hasMore: items.length > page * 4 + 4,
            ...(options.legacy ? {} : { total: items.length }) };
        } },
        purchase: { mutate: async () => { f.purchases++; throw Error('Shop must not purchase'); } },
      },
    } },
  }, { process: { env: { ...(options.prefix === null ? {} : { PREFIX: options.prefix ?? 'bbc' }) } } });
  f.show = async () => {
    const source = { id: messageId, author: { id: guildId }, reply: publish };
    const command = new ShopCommand();
    if (options.slash) await command.chatInputRun({ id: messageId, user: { id: guildId },
      deferReply: async () => f.acknowledgements.push('slash'), editReply: publish });
    else await command.messageRun(source);
  };
  f.component = (action, overrides = {}) => ({
    customId: 'shop:' + messageId + ':' + action, user: { id: guildId }, values: [String(overrides.value ?? 80)],
    isButton: () => action !== 'item', isStringSelectMenu: () => action === 'item',
    deferUpdate: async () => f.acknowledgements.push(action),
    reply: async value => f.notices.push(value), followUp: async value => f.notices.push(value),
    ...overrides,
  });
  f.click = async (action, overrides) => {
    const component = f.component(action, overrides);
    if (f.filter(component)) await f.handlers.get('collect')(component);
  };
  f.embed = () => f.payload.embeds[0];
  f.menu = () => f.payload.components.find(row => row.components[0].type === discord.ComponentType.StringSelect)?.components[0];
  f.buttons = () => f.payload.components.flatMap(row => row.components).filter(component => component.type === discord.ComponentType.Button);
  return f;
}

test('shop chat and slash commands browse every item in four-item pages using one message', async () => {
  for (const slash of [false, true]) {
    const f = shopFixture({ slash }); await f.show();
    assert.equal(f.embed().title, '🛍️ Botlog Shop');
    assert.equal(f.embed().footer.text, 'Page 1 of 3 · 9 items');
    assert.equal(f.buttons()[0].disabled, true); assert.equal(f.menu().options.length, 4);
    const seen = f.menu().options.map(item => item.value);
    await f.click('next'); seen.push(...f.menu().options.map(item => item.value));
    assert.equal(f.embed().footer.text, 'Page 2 of 3 · 9 items');
    await f.click('next'); seen.push(...f.menu().options.map(item => item.value));
    assert.equal(f.embed().footer.text, 'Page 3 of 3 · 9 items');
    assert.equal(f.buttons()[1].disabled, true); assert.equal(f.menu().options.length, 1);
    assert.match(f.embed().description, /9\. .*Fake ID/);
    assert.deepEqual(seen, f.items.map(item => String(item.id)));
    await f.click('previous'); assert.equal(f.embed().footer.text, 'Page 2 of 3 · 9 items');
    assert.equal(f.messages.length, 1); assert.equal(f.notices.length, 0); assert.equal(f.purchases, 0);
    assert.deepEqual(f.payload.allowedMentions.parse, []);
    if (slash) assert.equal(f.acknowledgements[0], 'slash');
  }
});

test('shop catalog shows compact inline prices and item descriptions', async () => {
  const f = shopFixture(); await f.show();
  const description = f.embed().description;
  for (const item of f.items.slice(0, 4)) {
    assert.ok(description.includes(item.description.replace(/\s+/g, ' ').trim()));
  }
  assert.match(description, /\*\*1\. [^\n]+\*\* \| 5% of your balance\n/);
  assert.doesNotMatch(description, /\n{3,}/);
  assert.ok(description.length <= 4096);
});

test('shop bounds long description previews but preserves the complete item detail', async () => {
  const f = shopFixture();
  for (const item of f.items) item.description = 'Long fixture description. '.repeat(80);
  await f.show();
  assert.ok(f.embed().description.length <= 4096);
  assert.match(f.embed().description, /…/);
  await f.click('item', { value: 80 });
  assert.equal(f.embed().description, f.items[0].description);
});

test('shop details refresh prices and stock, retain numbering, and direct purchases to spaced chat commands', async () => {
  const f = shopFixture(); await f.show();
  f.items[2].buyPrice = 50; f.items[2].stock = 7;
  await f.click('item', { value: 20 });
  assert.equal(f.embed().description, f.items[2].description);
  assert.deepEqual(f.embed().fields.find(field => field.name === 'Price'), { name: 'Price', value: '🪙50', inline: true });
  assert.equal(f.embed().fields.find(field => field.name === 'Stock').value, '7 in stock');
  const purchase = f.embed().fields.find(field => field.name === 'Purchase').value;
  assert.match(purchase, /bbc buy Luck Potion/); assert.match(purchase, /bbc buy 2/);
  assert.equal(f.buttons().length, 1); assert.equal(f.buttons()[0].label, 'Back to catalog');
  assert.doesNotMatch(JSON.stringify(f.payload), /data-action|Buy for|Purchase complete/);
  await f.click('back');
  assert.equal(f.embed().footer.text, 'Page 1 of 3 · 9 items');
  await f.click('next'); await f.click('item', { value: 60 }); await f.click('back');
  assert.equal(f.embed().footer.text, 'Page 2 of 3 · 9 items');
  assert.equal(f.notices.length, 0); assert.equal(f.purchases, 0);
});

test('unlimited stock is omitted in shop lists and details while sold-out items remain visible', async () => {
  const f = shopFixture(); await f.show();
  assert.doesNotMatch(f.embed().description, /Unlimited|-1/); assert.match(f.embed().description, /Sold out/);
  await f.click('item', { value: 80 });
  assert.equal(f.embed().fields.find(field => field.name === 'Stock'), undefined);
  assert.equal(f.embed().fields.find(field => field.name === 'Price').value, '5% of your balance');
  await f.click('back'); await f.click('item', { value: 41 });
  assert.equal(f.embed().fields.find(field => field.name === 'Stock').value, 'Sold out');
});

test('shop controls enforce requester, current page, successful acknowledgement, and read-only operations', async () => {
  const f = shopFixture(); await f.show();
  await f.click('next', { user: { id: 'someone-else' } });
  await f.click('item', { user: { id: 'someone-else' } });
  await f.click('item', { value: 50 });
  await f.click('next', { deferUpdate: async () => { throw Error('Already acknowledged'); } });
  await f.click('buy');
  assert.deepEqual(f.loads, [0]); assert.equal(f.purchases, 0);
  assert.equal(f.embed().footer.text, 'Page 1 of 3 · 9 items');
  assert.ok(f.notices.every(notice => notice.ephemeral));
  assert.match(f.notices[0].content, /bbc shop/);
});

test('failed shop page loads and failed Discord edits keep the last displayed page and allow retry', async () => {
  const f = shopFixture(); await f.show();
  f.rejectLoad = true; await f.click('next'); f.rejectLoad = false;
  assert.equal(f.embed().footer.text, 'Page 1 of 3 · 9 items');
  f.rejectEdit = true; await f.click('next'); f.rejectEdit = false;
  assert.equal(f.embed().footer.text, 'Page 1 of 3 · 9 items');
  await f.click('next');
  assert.equal(f.embed().footer.text, 'Page 2 of 3 · 9 items');
  assert.deepEqual(f.loads, [0, 1, 1, 1]);
  assert.equal(f.notices.length, 2);
});

test('shop expiry removes controls after a slow edit and prevents late reads from reopening controls', async () => {
  for (const phase of ['read', 'edit']) {
    const f = shopFixture(); await f.show(); assert.equal(f.duration, 120000);
    let release;
    const pause = async () => new Promise(resolve => { release = resolve; });
    if (phase === 'read') f.beforeLoad = pause;
    else f.beforeEdit = pause;
    const pending = f.click('next');
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const end = f.handlers.get('end')();
    f.beforeLoad = null; f.beforeEdit = null; release();
    await Promise.all([pending, end]);
    assert.deepEqual(f.payload.components, []); assert.equal(f.messages.length, 1);
    const loads = f.loads.length; await f.click('next'); assert.equal(f.loads.length, loads);
  }
});

test('shop handles an empty or shrinking catalog, deleted selections, and older APIs', async () => {
  const empty = shopFixture(); empty.items = []; await empty.show();
  assert.match(empty.embed().description, /No items/); assert.deepEqual(empty.payload.components, []);
  const shrinking = shopFixture(); await shrinking.show(); await shrinking.click('next');
  shrinking.items = shrinking.items.slice(0, 2);
  await shrinking.click('next');
  assert.equal(shrinking.embed().footer.text, 'Page 1 of 1 · 2 items');
  const stale = shopFixture(); await stale.show(); stale.items = stale.items.filter(item => item.id !== 80);
  await stale.click('item', { value: 80 });
  assert.match(stale.notices[0].content, /no longer on this page/);
  assert.equal(stale.embed().title, '🛍️ Botlog Shop');
  const legacy = shopFixture({ legacy: true, prefix: null }); await legacy.show();
  assert.equal(legacy.embed().footer.text, 'Page 1');
  await legacy.click('item', { value: 80 });
  assert.match(legacy.embed().fields.find(field => field.name === 'Purchase').value, /\/buy item:Bodyguard/);
});
