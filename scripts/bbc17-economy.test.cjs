// Offline fixtures: actual routers/commands, optimistic serializable mock storage.
// Run: node --test scripts/bbc17-economy.test.cjs
// No env files, application entrypoints, Prisma engines or network are loaded.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { EmbedBuilder, Collection, ApplicationCommandOptionType, DiscordAPIError, TextChannel } = require('discord.js');
const root = path.resolve(__dirname, '..');
const clone = x => structuredClone(x);
const container = { client: { intervals: {} } };

function load(file, trpc) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText;
  vm.runInNewContext(source, {
    exports, console: { error() {}, log() {} }, Date, Number, AbortSignal,
    require(id) {
      if (id === '../trpc' && file.includes('/api/')) return apiTrpc;
      if (id === '../../trpc' && file.includes('/bot/')) return { trpcNode: trpc };
      if (['@trpc/server', 'zod', 'discord-api-types/v10', 'superjson', 'node:crypto', '@bbc-bot/node/colorRoles.cjs'].includes(id)) return require(id);
      if (id === '@trpc/client') return { getFetch: () => () => { throw Error('Network forbidden'); } };
      if (id === './economyResult' || id === '../economyResult') return load('packages/api/src/economyResult.ts');
      if (id === 'node:zlib') return require(id);
      if (id === '../economy') return load('packages/api/src/economy.ts');
      if (id === '../boundedArray') return load('packages/api/src/boundedArray.ts');
      if (id === '../gameplayResponse') return load('packages/api/src/gameplayResponse.ts');
      // Load the actual error boundary; this suite must never send a Discord request.
      if (id === '../discord') return load('packages/api/src/discord.ts');
      if (id === '../guildAccess') return load('packages/api/src/guildAccess.ts');
      if (id === '../dashboardActivity') return load('packages/api/src/dashboardActivity.ts');
      if (id === './discord') return load('packages/api/src/discord.ts');
      if (id === '../guildFeatureHealth') return load('packages/api/src/guildFeatureHealth.ts');
      if (id === '@sapphire/decorators') return { ApplyOptions: () => x => x };
      if (id === '@sapphire/framework') return { Command: class {}, container };
      if (id === 'discord.js') return require('discord.js');
      if (id === '../../lib/commandContext') return load('packages/bot/src/lib/commandContext.ts', trpc);
      if (id === '../../lib/lifecycle') return { setTimeout() {} };
      throw Error('Offline fixture forbids dependency: ' + id);
    },
  }, { filename: file });
  return exports;
}
const apiTrpc = load('packages/api/src/trpc.ts');
const { isBotRequest } = load('packages/api/src/botAuth.ts');
const userRouter = load('packages/api/src/routers/user.ts').userRouter;
const itemRouter = load('packages/api/src/routers/item.ts').itemRouter;
const inventoryRouter = load('packages/api/src/routers/inventory.ts').inventoryRouter;
const guildRouter = load('packages/api/src/routers/guild.ts').guildRouter;
const gameRouter = load('packages/api/src/routers/economyGame.ts').economyGameRouter;
const paymentRouter = load('packages/api/src/routers/economyPayment.ts').economyPaymentRouter;
const starboardRouter = load('packages/api/src/routers/starboardMessage.ts').starboardMessageRouter;

test('shop pages retain buy ordering, bounded reads, totals, and bot authentication', async () => {
  const calls = [];
  const rows = Array.from({ length: 9 }, (_, index) => ({ id: index + 1, name: 'Item ' + index, buyPrice: 100 }));
  const prisma = { item: {
    findMany: async args => { calls.push({ method: 'findMany', args: clone(args) }); return rows.slice(args.skip, args.skip + args.take); },
    count: async () => { calls.push({ method: 'count' }); return rows.length; },
  } };
  const caller = itemRouter.createCaller({ prisma, botAuthenticated: true });
  const middle = await caller.page({ page: 1 });
  assert.deepEqual(clone(middle.items).map(item => item.id), [5, 6, 7, 8]);
  assert.equal(middle.total, 9); assert.equal(middle.hasMore, true);
  assert.deepEqual(calls[0].args, { orderBy: [{ buyPrice: 'asc' }, { id: 'asc' }], skip: 4, take: 5 });
  const last = await caller.page({ page: 2 });
  assert.deepEqual(clone(last.items).map(item => item.id), [9]); assert.equal(last.hasMore, false);
  const before = calls.length;
  await assert.rejects(itemRouter.createCaller({ prisma, botAuthenticated: false }).page({ page: 0 }));
  await assert.rejects(caller.page({ page: -1 }));
  assert.equal(calls.length, before);
});

function fixture(overrides = {}) {
  let state = {
    user: [{ discordId: 'sender', id: 'internal-sender', name: 'Sender', cash: 100, lastRobAt: null, lastBodyguardAt: null },
      { discordId: 'recipient', id: 'internal-recipient', name: 'Recipient', cash: 10, lastRobAt: null, lastBodyguardAt: null }],
    guild: [{ id: 'guild', bank: 0, thievesBank: 0 }],
    item: [{ id: 1, name: 'Apple', buyPrice: 20, stock: 5, percentage: false, stackable: true, roleGiven: null }],
    inventory: [],
    recoveryAction: [], itemPurchase: [], economyPolicy: [], dailyStreak: [],
    economyOperation: [],
    economyFlow: [],
    holdupLog: [],
    starboardMessage: [],
    setting: [{ settingKey: 'startingCash', settingValue: '15000' },
      { settingKey: 'robCooldown', settingValue: '3600' }, { settingKey: 'bodyguardDuration', settingValue: '3600' }],
    ...overrides,
  };
  let version = 0, attempts = 0, fail, commitError;
  const calls = [];
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => {
    if (key === 'userDiscordId_itemId' || key === 'kind_eventId') return matches(row, value);
    if (key === 'OR') return value.some(filter => matches(row, filter));
    if (value && typeof value === 'object') return Object.entries(value).every(([op, n]) => {
      if (op === 'gte') return row[key] >= n;
      if (op === 'gt') return row[key] > n;
      if (op === 'in') return n.includes(row[key]);
      if (op === 'array_contains') return n.every(item => row[key].includes(item));
      if (op === 'equals') return value.mode === 'insensitive' ? String(row[key]).toLowerCase() === String(n).toLowerCase() : row[key] === n;
      if (op === 'startsWith') return value.mode === 'insensitive' ? String(row[key]).toLowerCase().startsWith(String(n).toLowerCase()) : String(row[key]).startsWith(n);
      if (op === 'mode') return true;
      throw Error('Unhandled filter ' + op);
    });
    return row[key] === value;
  });
  const apply = (row, data) => {
    for (const [key, value] of Object.entries(data)) {
      row[key] = value && typeof value === 'object' && ('increment' in value || 'decrement' in value)
        ? row[key] + (value.increment ?? -value.decrement) : value;
    }
  };
  function client(getState, write) {
    return Object.fromEntries(Object.keys(state).map(entity => [entity,
      Object.fromEntries(['findUnique', 'findFirst', 'findMany', 'update', 'updateMany', 'create', 'upsert'].map(method => [method, async (args = {}) => {
        const route = `${entity}.${method}`;
        calls.push({ route, args: clone(args) });
        if (fail?.route === route && fail.remaining-- > 0) throw Object.assign(Error('Injected write failure'), { code: fail.code });
        const rows = getState()[entity];
        const row = rows.find(r => matches(r, args.where));
        if (method === 'findUnique' || method === 'findFirst') return clone(row ?? null);
        if (method === 'findMany') return clone(rows.filter(r => matches(r, args.where)));
        if (method === 'updateMany') {
          const matched = rows.filter(r => matches(r, args.where));
          matched.forEach(r => apply(r, args.data));
          if (matched.length) write();
          return { count: matched.length };
        }
        if (method === 'update') {
          if (!row) throw Object.assign(Error('Missing row'), { code: 'P2025' });
          apply(row, args.data); write(); return clone(row);
        }
        if (method === 'upsert' && row) { apply(row, args.update); write(); return clone(row); }
        const created = clone(method === 'upsert' ? args.create : args.data);
        if (entity === 'user') Object.assign(created, { id: 'new-id', lastRobAt: null, lastBodyguardAt: null });
        if (entity === 'holdupLog') created.timestamp = new Date();
        rows.push(created); write(); return clone(created);
      }]))]));
  }
  const prisma = client(() => state, () => version++);
  prisma.$transaction = async (operation, options) => {
    assert.equal(options.isolationLevel, 'Serializable');
    attempts++;
    const snapshotVersion = version;
    const snapshot = clone(state);
    let dirty = false;
    const tx = client(() => snapshot, () => { dirty = true; });
    tx.$executeRaw = async (sql, context) => {
      assert.match(sql.join('?'), /SELECT set_config\('botlog.wallet_context'/);
      assert.equal(typeof JSON.parse(context).kind, 'string');
      return 1;
    };
    const result = await operation(tx);
    if (version !== snapshotVersion) throw Object.assign(Error('Write conflict'), { code: 'P2034' });
    if (dirty) { state = snapshot; version++; }
    if (commitError) throw Object.assign(Error('Commit outcome unknown'), { code: commitError });
    return result;
  };
  const caller = (router, botAuthenticated = true) => router.createCaller({ prisma, session: null, botAuthenticated });
  return {
    user: caller(userRouter), item: caller(itemRouter), inventory: caller(inventoryRouter), guild: caller(guildRouter),
    game: caller(gameRouter), payment: caller(paymentRouter), starboard: caller(starboardRouter),
    anonymous: { user: caller(userRouter, false), guild: caller(guildRouter, false), item: caller(itemRouter, false) },
    state: () => clone(state), calls, attempts: () => attempts,
    fail: (route, code = 'FAIL', remaining = 1) => { fail = { route, code, remaining }; },
    unknownCommit: code => { commitError = code; },
  };
}
let transferEvent = 10000000000000000n;
const transfer = (f, overrides = {}) => f.user.transfer({ eventId: String(++transferEvent), sourceId: 'sender', recipientId: 'recipient', recipientName: 'Recipient', amount: 20, ...overrides });
const purchase = (f, overrides = {}) => f.item.purchase({ userId: 'sender', guildId: 'guild', itemId: 1, roleGiven: null, ...overrides });

const guildId = '10000000000000001';
const leaderId = '10000000000000002';
const secondId = '10000000000000003';
const thirdId = '10000000000000004';
const targetId = '10000000000000005';
const eventId = '10000000000000006';
const game = { eventId, guildId, leaderId, playerIds: [leaderId, secondId, thirdId] };

function settlementFixture(settings = {}, overrides = {}) {
  return fixture({
    user: [leaderId, secondId, thirdId, targetId].map(discordId => ({
      discordId, cash: 100, lastHeistAt: null, lastCoinFlipAt: null, jailDurationSeconds: 0,
    })),
    guild: [{ id: guildId, bank: 100 }],
    setting: Object.entries({
      holdupBaseRate: 1, holdupAdditionalRate: 0, holdupBaseChance: 0, holdupAdditionalChance: 0,
      holdupCooldown: 3600, holdupMaxMembers: 5,
      heistBaseRate: 1, heistAdditionalRate: 0, heistBaseChance: 1, heistAdditionalChance: 0,
      heistCooldown: 3600, heistMaxMembers: 10, heistJailTime: 3600, heistReducedJailTime: 600,
      roleIdInmate: 'inmate-role',
      rrMinBet: 1, rrMaxBet: 100, rrMaxPlayers: 5, coinflipCooldown: 3600,
      heistBailRate: 0.5, snipeCost: 150, singleSnipeCost: 25,
      ...settings,
    }).map(([settingKey, value]) => ({ settingKey, settingValue: String(value) })),
    ...overrides,
  });
}

test('economy writes require bot authentication before touching storage', async () => {
  const f = fixture();
  const secret = 'a synthetic bot API secret of sufficient length';
  assert.equal(isBotRequest('Bearer ' + secret, secret), true);
  assert.equal(isBotRequest('Bearer ' + secret + '!', secret), false);
  assert.equal(isBotRequest('Bearer ' + secret, undefined), false);
  assert.equal(isBotRequest('Bearer short', 'short'), false);
  await assert.rejects(f.anonymous.user.addCash({ id: 'sender', cash: 10 }), { code: 'UNAUTHORIZED' });
  await assert.rejects(f.anonymous.guild.setBankBalance({ id: 'guild', amount: 100 }), { code: 'UNAUTHORIZED' });
  await assert.rejects(f.anonymous.item.buyItem({ id: 1 }), { code: 'UNAUTHORIZED' });
  assert.deepEqual(f.calls, []);
});

test('failed holdup debits all participants and credits exactly what the victim receives', async () => {
  const f = settlementFixture({ holdupBaseRate: 0.2 });
  const input = { ...game, victimId: targetId };
  f.fail('holdupLog.create');
  await assert.rejects(f.game.settleHoldup(input), /Injected write failure/);
  assert.deepEqual(f.state().user.map(player => player.cash), [100, 100, 100, 100]);

  const result = await f.game.settleHoldup(input);
  assert.equal(result.success, false);
  assert.equal(result.total, 60);
  assert.deepEqual(f.state().user.map(player => player.cash), [80, 80, 80, 160]);
  assert.deepEqual(clone(await f.game.settleHoldup(input)), clone(result));
  assert.equal(f.state().holdupLog.length, 1);
  assert.equal(f.state().economyOperation.length, 1);
});

test('successful holdup divides the exact total and logs the full amount taken', async () => {
  const f = settlementFixture({ holdupBaseChance: 1 });
  const result = await f.game.settleHoldup({ ...game, victimId: targetId });
  assert.equal(result.total, 100);
  assert.deepEqual(f.state().user.map(player => player.cash), [134, 133, 133, 0]);
  assert.equal(f.state().holdupLog[0].totalLoot, 100);
});

test('crew receipts retain submitted order and reject changed or reordered replay participants', async () => {
  for (const kind of ['heist', 'holdup']) {
    const f = settlementFixture();
    const input = { ...game, playerIds: [thirdId, leaderId, secondId], ...(kind === 'holdup' && { victimId: targetId }) };
    const settle = value => kind === 'heist' ? f.game.settleHeist(value) : f.game.settleHoldup(value);
    const result = await settle(input);
    assert.deepEqual(Array.from(result.playerIds), input.playerIds);
    assert.deepEqual(Array.from(result.shares, share => share.id), input.playerIds);
    const before = f.state();
    await assert.rejects(settle({ ...input, playerIds: [leaderId, thirdId, secondId] }), { code: 'CONFLICT' });
    await assert.rejects(settle({ ...input, playerIds: [leaderId, secondId] }), { code: 'CONFLICT' });
    assert.deepEqual(f.state(), before);
    assert.deepEqual(clone(await settle(input)), clone(result));
  }
});

test('pre-integration crew receipts replay without inventing an original ordering', async () => {
  const oldResult = { guildId, victimId: targetId, success: false, total: 60,
    shares: [secondId, thirdId, leaderId].map(id => ({ id, amount: 20 })) };
  const f = settlementFixture({}, { economyOperation: [{ kind: 'holdup', eventId, userDiscordId: leaderId, result: oldResult }] });
  assert.deepEqual(clone(await f.game.settleHoldup({ ...game, victimId: targetId })), oldResult);
  await assert.rejects(f.game.settleHoldup({ ...game, victimId: targetId, playerIds: [leaderId, secondId] }), { code: 'CONFLICT' });
  assert.equal(f.state().holdupLog.length, 0);
});

test('settlement rechecks typed jail state even when the Discord role is missing', async () => {
  for (const kind of ['heist', 'holdup', 'coinflip', 'roulette']) {
    const users = [leaderId, secondId, thirdId, targetId].map(discordId => ({ discordId, cash: 100,
      lastCoinFlipAt: null, lastHeistAt: discordId === secondId ? new Date() : null,
      jailDurationSeconds: discordId === secondId ? 3600 : 0 }));
    const f = settlementFixture({ heistCooldown: 0, coinflipCooldown: 0 }, { user: users });
    const before = f.state();
    const request = kind === 'heist' ? f.game.settleHeist(game) : kind === 'holdup'
      ? f.game.settleHoldup({ ...game, victimId: targetId })
      : f.game.settleWager({ ...game, kind, playerIds: [leaderId, secondId], loserId: secondId, bet: 10 });
    await assert.rejects(request, /still serving jail/);
    assert.deepEqual(f.state(), before);
  }
});

test('heist reads current bank funds, rolls back on payout failure and settles a replay once', async () => {
  const f = settlementFixture();
  await f.guild.setBankBalance({ id: guildId, amount: 7 });
  f.fail('user.update');
  await assert.rejects(f.game.settleHeist(game), /Injected write failure/);
  assert.equal(f.state().guild[0].bank, 7);
  assert.equal(f.state().user[0].lastHeistAt, null);

  const [first, replay] = await Promise.all([f.game.settleHeist(game), f.game.settleHeist(game)]);
  assert.deepEqual(clone(first), clone(replay));
  assert.equal(first.total, 7);
  assert.deepEqual(f.state().user.map(player => player.cash), [103, 102, 102, 100]);
  assert.equal(f.state().guild[0].bank, 0);
  assert.ok(f.state().user.slice(0, 3).every(player => player.lastHeistAt));
});

test('wagers recheck all balances and settle coin flips and roulette exactly once', async () => {
  const f = settlementFixture();
  const coinflip = { ...game, kind: 'coinflip', bet: 20, playerIds: [leaderId, secondId], loserId: secondId };
  await f.user.subtractCash({ id: secondId, cash: 81 });
  assert.equal((await f.game.settleWager(coinflip)).status, 'funds');
  assert.deepEqual(f.state().user.map(player => player.cash), [100, 19, 100, 100]);

  const newFlip = { ...coinflip, bet: 5, eventId: '10000000000000007' };
  f.fail('economyOperation.create');
  await assert.rejects(f.game.settleWager(newFlip), /Injected write failure/);
  assert.deepEqual(f.state().user.map(player => player.cash), [100, 19, 100, 100]);
  assert.equal((await f.game.settleWager(newFlip)).status, 'settled');
  assert.equal((await f.game.settleWager({ ...newFlip, loserId: leaderId })).loserId, secondId);
  assert.equal((await f.game.settleWager({ ...newFlip, eventId: '10000000000000008' })).status, 'cooldown');
  const roulette = { ...game, kind: 'roulette', bet: 5, loserId: thirdId };
  assert.equal((await f.game.settleWager(roulette)).status, 'settled');
  assert.deepEqual(f.state().user.map(player => player.cash), [108, 16, 95, 100]);
});

test('bail rolls back when the bank write fails and a second attempt recovers the paid release', async () => {
  const f = settlementFixture({ heistBaseChance: 0 });
  await f.game.settleHeist(game);
  const payment = { userId: leaderId, guildId };
  f.fail('guild.update');
  await assert.rejects(f.payment.payBail(payment), /Injected write failure/);
  assert.equal(f.state().user[0].cash, 100);
  assert.ok(f.state().user[0].jailDurationSeconds > 0);
  const [first, second] = await Promise.all([f.payment.payBail(payment), f.payment.payBail(payment)]);
  assert.equal(first.status, 'paid');
  assert.equal(first.amount, 50);
  assert.deepEqual(first, second);
  assert.equal(f.state().user[0].cash, 50);
  assert.equal(f.state().user[0].jailDurationSeconds, 0);
  assert.equal(f.state().guild[0].bank, 150);
});

test('bail reports pending delivery after a Discord failure and retries without taking more coins', async () => {
  const f = settlementFixture({ heistBaseChance: 0 });
  await f.game.settleHeist(game);
  const { BailCommand } = load('packages/bot/src/commands/economy/bail.ts', {
    setting: { getByKey: { mutate: async ({ key }) => ({
      roleIdInmate: 'inmate', coinEmoji: '', greenColor: '00ff00', redColor: 'ff0000',
    })[key] } },
    economyPayment: { payBail: { mutate: input => f.payment.payBail(input) } },
    recovery: { progress: { mutate: async () => {} }, jailRoleRequired: { query: async () => false } },
  });
  let attempts = 0;
  const prisoner = {
    id: leaderId, guild: { id: guildId, roles: { fetch: async () => ({ editable: true }) } },
    user: { username: 'Player', displayAvatarURL: () => 'https://example.invalid/avatar.png' },
    roles: { remove: async () => { if (++attempts === 1) throw Error('Discord unavailable'); } },
  };
  const messages = [];
  const message = { member: prisoner, channel: { send: async ({ embeds }) => messages.push(embeds[0].data.description) } };
  const command = new BailCommand();
  await command.messageRun(message);
  assert.match(messages[0], /payment was recorded/);
  await command.messageRun(message);
  assert.match(messages[1], /released from jail/);
  assert.equal(f.state().user[0].cash, 50);
  assert.equal(f.state().guild[0].bank, 150);
});

test('bail command preserves a newer jail sentence before and during its Discord removal', async () => {
  for(const activeBefore of [true,false]) {
    let checks=0,adds=0,removes=0;const states=[],messages=[];
    const {BailCommand}=load('packages/bot/src/commands/economy/bail.ts',{
      setting:{getByKey:{mutate:async({key})=>({roleIdInmate:'inmate',coinEmoji:'',greenColor:'00ff00',redColor:'ff0000'})[key]}},
      economyPayment:{payBail:{mutate:async()=>({status:'paid',amount:50,deliveryId:'old-bail'})}},
      recovery:{progress:{mutate:async value=>states.push(value)},jailRoleRequired:{query:async()=>activeBefore||++checks>1}},
    });
    const prisoner={id:leaderId,guild:{id:guildId,roles:{fetch:async()=>({editable:true})}},
      user:{username:'Player',displayAvatarURL:()=> 'https://example.invalid/avatar.png'},
      roles:{remove:async()=>{removes++;},add:async()=>{adds++;}}};
    await new BailCommand().messageRun({member:prisoner,channel:{send:async({embeds})=>messages.push(embeds[0].data.description)}});
    assert.equal(removes,activeBefore?0:1);assert.equal(adds,1);
    assert.match(messages[0],/newer jail sentence is active/);assert.equal(states.at(-1).status,'DONE');
  }
});

test('expired bail uses the saved release guard before and after Discord removal', async () => {
  for(const activeBefore of [true,false]) {
    let checks=0,adds=0,removes=0;const states=[],messages=[];
    const {BailCommand}=load('packages/bot/src/commands/economy/bail.ts',{
      setting:{getByKey:{mutate:async({key})=>({roleIdInmate:'inmate',coinEmoji:'',greenColor:'00ff00',redColor:'ff0000'})[key]}},
      economyPayment:{payBail:{mutate:async()=>({status:'expired',deliveryId:'expired-release'})}},
      recovery:{progress:{mutate:async value=>states.push(value)},jailRoleRequired:{query:async()=>activeBefore||++checks>1}},
    });
    const prisoner={id:leaderId,guild:{id:guildId,roles:{fetch:async()=>({editable:true})}},
      user:{username:'Player',displayAvatarURL:()=> 'https://example.invalid/avatar.png'},
      roles:{remove:async()=>{removes++;},add:async()=>{adds++;}}};
    await new BailCommand().messageRun({member:prisoner,channel:{send:async({embeds})=>messages.push(embeds[0].data.description)}});
    assert.equal(removes,activeBefore?0:1);assert.equal(adds,1);
    assert.match(messages[0],/newer jail sentence is active/i);assert.equal(states.at(-1).status,'DONE');
  }
});

test('expired bail restores the role and reports uncertainty when its post-removal check fails', async () => {
  let checks=0,adds=0,removes=0;const states=[],messages=[];
  const {BailCommand}=load('packages/bot/src/commands/economy/bail.ts',{
    setting:{getByKey:{mutate:async({key})=>({roleIdInmate:'inmate',coinEmoji:'',greenColor:'00ff00',redColor:'ff0000'})[key]}},
    economyPayment:{payBail:{mutate:async()=>({status:'expired',deliveryId:'expired-release'})}},
    recovery:{progress:{mutate:async value=>states.push(value)},jailRoleRequired:{query:async()=>{if(++checks>1)throw Error('API unavailable');return false;}}},
  });
  const prisoner={id:leaderId,guild:{id:guildId,roles:{fetch:async()=>({editable:true})}},
    user:{username:'Player',displayAvatarURL:()=> 'https://example.invalid/avatar.png'},
    roles:{remove:async()=>{removes++;},add:async()=>{adds++;}}};
  await new BailCommand().messageRun({member:prisoner,channel:{send:async({embeds})=>messages.push(embeds[0].data.description)}});
  assert.equal(removes,1);assert.equal(adds,1);assert.equal(states.at(-1).status,'UNCERTAIN');
  assert.ok(!messages[0].includes('have been released'));
});

test('snipe charges only affordable fees and refunds the saved amount only once', async () => {
  const f = settlementFixture();
  const input = { eventId, userId: leaderId, single: true, guildId };
  assert.equal((await f.payment.chargeSnipe({ ...input, eventId: '10000000000000009', single: false })).paid, false);
  await f.payment.chargeSnipe(input);
  await f.payment.chargeSnipe(input);
  assert.equal(f.state().user[0].cash, 75);
  await Promise.all([f.payment.refundSnipe(input), f.payment.refundSnipe(input)]);
  assert.equal(f.state().user[0].cash, 100);
  assert.equal((await f.payment.chargeSnipe(input)).refunded, true);
  assert.deepEqual(f.state().economyFlow.map(row => [row.guildId, row.kind, row.supplyDelta]), [
    [guildId, 'snipe', -25n], [guildId, 'snipe_refund', 25n],
  ]);
});

test('snipe of an unavailable message replies without charging', async () => {
  const { SnipeCommand } = load('packages/bot/src/commands/guild/snipe.ts', {
    get economyPayment() { assert.fail('An absent message cannot be charged'); },
  });
  container.client.snipes = new Map([['channel', [{ content: 'old message' }]]]);
  const replies = [];
  const message = { guild: {}, channel: { id: 'channel' }, reply: async reply => { replies.push(reply); } };
  try {
    await new SnipeCommand().messageRun(message, { pick: async () => 2 });
    assert.deepEqual(replies, ["There's nothing to snipe!"]);
  } finally {
    delete container.client.snipes;
  }
});

test('starboard credit and marker both roll back, and competing awards pay only once', async () => {
  const f = settlementFixture();
  const input = { messageId: eventId, channelId: guildId, userId: leaderId, guildId };
  f.fail('starboardMessage.create');
  await assert.rejects(f.starboard.award(input), /Injected write failure/);
  assert.equal(f.state().user[0].cash, 100);
  assert.equal(f.state().starboardMessage.length, 0);
  const results = await Promise.all([f.starboard.award(input), f.starboard.award(input)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['awarded', 'recorded']);
  assert.equal(f.state().user[0].cash, 300);
  assert.equal(f.state().starboardMessage.length, 1);
  assert.deepEqual(f.state().economyFlow.map(row => row.supplyDelta), [200n]);
});

test('concurrent cash, guild-bank and inventory arithmetic preserves every delta and identities', async () => {
  const f = fixture({ inventory: [{ userDiscordId: 'sender', itemId: 1, amount: 2 }] });
  await Promise.all([f.user.addCash({ id: 'sender', cash: 10 }), f.user.addCash({ id: 'sender', cash: 20 }), f.user.subtractCash({ id: 'sender', cash: 5 })]);
  await Promise.all([f.guild.addToBank({ id: 'guild', amount: 10 }), f.guild.addToBank({ id: 'guild', amount: 20 }), f.guild.subtractFromBank({ id: 'guild', amount: 5 })]);
  await Promise.all([f.guild.addToThievesBank({ id: 'guild', amount: 10 }), f.guild.addToThievesBank({ id: 'guild', amount: 20 })]);
  await Promise.all([f.inventory.incrementUserItemAmount({ userId: 'sender', itemId: 1 }), f.inventory.incrementUserItemAmount({ userId: 'sender', itemId: 1 })]);
  assert.equal(f.state().user[0].cash, 125);
  assert.equal(f.state().user[0].id, 'internal-sender');
  assert.equal(f.state().guild[0].bank, 25);
  assert.equal(f.state().guild[0].thievesBank, 30);
  assert.equal(f.state().inventory[0].amount, 4);
});

test('reporting failures roll back their balance changes and successful activity records the right direction', async () => {
  const f = settlementFixture();
  const input = { id: leaderId, guildId, cash: 25 };
  f.fail('economyFlow.create');
  await assert.rejects(f.user.addCash(input), /Injected write failure/);
  assert.equal(f.state().user[0].cash, 100);
  await f.user.addCash(input);
  await f.guild.subtractFromBank({ id: guildId, amount: 10 });
  assert.deepEqual(f.state().economyFlow.map(row => [row.kind, row.supplyDelta, row.bankDelta]), [
    ['wallet_adjustment', 25n, 0n], ['bank_adjustment', -10n, -10n],
  ]);
});

test('economy inputs preserve signed adjustments and unlimited stock but reject invalid quantities', async () => {
  const f = fixture();
  await f.user.subtractCash({ id: 'sender', cash: 101 });
  await f.guild.subtractFromBank({ id: 'guild', amount: 1 });
  assert.equal(f.state().user[0].cash, -1);
  assert.equal(f.state().guild[0].bank, -1);
  const item = { name: 'New item', emoji: '', description: '', buyPrice: 0, stock: -2,
    stackable: true, consumable: true, roleGiven: '' };
  await f.item.create(item);
  await f.inventory.create({ userId: 'sender', itemId: 1, amount: 0 });
  for (const invalid of [-1, 0.5, 2147483648]) {
    await assert.rejects(f.inventory.create({ userId: 'sender', itemId: 1, amount: invalid }), { code: 'BAD_REQUEST' });
    await assert.rejects(f.item.create({ ...item, buyPrice: invalid }), { code: 'BAD_REQUEST' });
  }
  await assert.rejects(f.user.addCash({ id: 'sender', cash: 0.5 }), { code: 'BAD_REQUEST' });
  await assert.rejects(f.guild.addToBank({ id: 'guild', amount: 2147483648 }), { code: 'BAD_REQUEST' });
});

test('existing/new recipients receive funds, sender is debited, starting cash is applied once', async () => {
  const f = fixture();
  await transfer(f);
  assert.equal(f.state().user[0].cash, 80);
  assert.equal(f.state().user[1].cash, 30);
  await Promise.all([transfer(f, { recipientId: 'new', recipientName: 'New User' }), transfer(f, { recipientId: 'new', recipientName: 'New User' })]);
  assert.equal(f.state().user[0].cash, 40);
  assert.equal(f.state().user.find(u => u.discordId === 'new').cash, 15040);
  assert.equal(f.state().user.find(u => u.discordId === 'new').name, 'New User');
});

test('invalid/self transfers and insufficient funds leave storage untouched', async () => {
  for (const input of [{ amount: 0 }, { amount: -1 }, { amount: NaN }, { amount: Infinity }, { amount: 1.5 }, { amount: 2147483648 }, { recipientId: 'sender' }, { amount: 101, recipientId: 'new' }]) {
    const f = fixture(), before = f.state();
    await assert.rejects(transfer(f, input));
    assert.deepEqual(f.state(), before);
  }
});

test('recipient write failure rolls back sender; competing transfers cannot overspend', async () => {
  const f = fixture(), before = f.state();
  f.fail('user.upsert');
  await assert.rejects(transfer(f, { recipientId: 'new' }));
  assert.deepEqual(f.state(), before);
  const outcomes = await Promise.allSettled([transfer(f, { amount: 80 }), transfer(f, { amount: 80, recipientId: 'new' })]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.equal(f.state().user[0].cash, 20);
});

test('purchase rollback covers stock, inventory, bank, cash and special-item dates', async () => {
  for (const name of ['Apple', 'Bodyguard', 'Refresher Orb', 'Role']) {
    for (const failure of ['item.updateMany', 'inventory.upsert', 'guild.update']) {
      if (['Bodyguard', 'Refresher Orb'].includes(name) && failure === 'inventory.upsert') continue;
      const f = fixture();
      const item = f.state().item[0];
      item.name = name;
      if (name === 'Bodyguard') item.systemKey = 'BODYGUARD';
      if (name === 'Refresher Orb') item.systemKey = 'REFRESHER_ORB';
      if (name === 'Role') item.roleGiven = 'role';
      const users = f.state().user;
      users[0].lastRobAt = new Date();
      const g = fixture({ item: [item], user: users });
      const before = g.state();
      g.fail(failure);
      await assert.rejects(purchase(g, { roleGiven: item.roleGiven }));
      assert.deepEqual(g.state(), before, `${name}: ${failure}`);
    }
  }
});

test('concurrent stackable purchases preserve cash, bank, stock and inventory', async () => {
  const f = fixture();
  await Promise.all([purchase(f), purchase(f)]);
  assert.equal(f.state().user[0].cash, 60);
  assert.equal(f.state().guild[0].bank, 40);
  assert.equal(f.state().item[0].stock, 3);
  assert.equal(f.state().inventory[0].amount, 2);
  assert.ok(f.attempts() > 2, 'optimistic mock forces a rolled-back serialization conflict');
});

test('concurrent purchase and transfer share the funds guard', async () => {
  const f = fixture();
  const outcomes = await Promise.allSettled([purchase(f), transfer(f, { amount: 90 })]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  const s = f.state();
  assert.equal(s.user[0].cash + s.user[1].cash + s.guild[0].bank, 110);
});

test('last stock unit sells once; zero rejects; negative stock remains unlimited', async () => {
  const limited = fixture();
  const item = limited.state().item[0]; item.stock = 1;
  const users = limited.state().user; users[1].cash = 100;
  const f = fixture({ item: [item], user: users });
  const outcomes = await Promise.allSettled([purchase(f), purchase(f, { userId: 'recipient' })]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.equal(f.state().item[0].stock, 0);
  const before = f.state();
  await assert.rejects(purchase(f));
  assert.deepEqual(f.state(), before);
  item.stock = -1;
  const g = fixture({ item: [item] });
  await Promise.all([purchase(g), purchase(g)]);
  assert.equal(g.state().item[0].stock, -1);
});

test('legacy stock operation also guards limited stock atomically', async () => {
  const item = fixture().state().item[0]; item.stock = 1;
  const f = fixture({ item: [item] });
  const outcomes = await Promise.allSettled([f.item.buyItem({ id: 1 }), f.item.buyItem({ id: 1 })]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.equal(f.state().item[0].stock, 0);
});

test('non-stackable ownership and insufficient funds reject without partial state', async () => {
  const item = fixture().state().item[0]; item.stackable = false;
  const f = fixture({ item: [item] });
  const outcomes = await Promise.allSettled([purchase(f), purchase(f)]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.equal(f.state().inventory[0].amount, 1);
  assert.equal(f.state().user[0].cash, 80);
  const before = f.state();
  await assert.rejects(purchase(f, { userId: 'recipient' }));
  assert.deepEqual(f.state(), before);
});

test('percentage pricing uses the transactional balance and preserves bodyguard cooldown', async () => {
  const item = fixture().state().item[0]; Object.assign(item, { percentage: true, buyPrice: 10 });
  const f = fixture({ item: [item] });
  await Promise.all([purchase(f), purchase(f)]);
  assert.equal(f.state().user[0].cash, 81);
  assert.equal(f.state().guild[0].bank, 19);
  item.name = 'Bodyguard'; item.systemKey = 'BODYGUARD';
  const g = fixture({ item: [item] });
  await purchase(g);
  assert.equal(g.state().inventory.length, 0);
  assert.ok(Number(g.state().user[0].lastBodyguardAt) > 0);
  const before = g.state();
  await assert.rejects(purchase(g), /already have/);
  assert.deepEqual(g.state(), before);
  const users = g.state().user;
  users[0].lastBodyguardAt = new Date(Date.now() - 2 * 86400000);
  users[0].lastBodyguardDate = String(users[0].lastBodyguardAt.getTime());
  const h = fixture({ item: [item], user: users });
  await assert.rejects(purchase(h), /every 5 days/);
});

test('refresher orb only resets an active rob cooldown as part of payment', async () => {
  const item = fixture().state().item[0]; item.name = 'Refresher Orb'; item.systemKey = 'REFRESHER_ORB';
  const f = fixture({ item: [item] });
  await assert.rejects(purchase(f), /on cooldown/);
  const users = f.state().user; users[0].lastRobAt = new Date();
  const g = fixture({ item: [item], user: users });
  await purchase(g);
  assert.equal(g.state().user[0].lastRobAt, null);
  assert.equal(g.state().user[0].cash, 80);
  assert.equal(g.state().guild[0].bank, 20);
  assert.equal(g.state().inventory.length, 0);
});

test('role entitlement survives delivery failure/restart and concurrent retry charges once', async () => {
  const item = fixture().state().item[0]; item.roleGiven = 'role';
  const f = fixture({ item: [item] });
  const outcomes = await Promise.all([purchase(f, { roleGiven: 'role' }), purchase(f, { roleGiven: 'role' })]);
  assert.equal(outcomes.filter(o => o.recovery).length, 1);
  assert.equal(f.state().user[0].cash, 80);
  assert.equal(f.state().guild[0].bank, 20);
  assert.equal(f.state().item[0].stock, 4);
  assert.equal(f.state().inventory[0].amount, 1);
  const restarted = fixture(f.state()), before = restarted.state();
  assert.equal((await purchase(restarted, { roleGiven: 'role' })).recovery, true);
  assert.deepEqual(restarted.state(), before);
});

test('catalog role drift fails before payment', async () => {
  const f = fixture(), before = f.state();
  await assert.rejects(purchase(f, { roleGiven: 'wrong-role' }), /role reward changed/);
  assert.deepEqual(f.state(), before);
});

test('only rolled-back conflicts retry; retry limit and unknown commit outcome are explicit', async () => {
  for (const code of ['P2034', 'P2002']) {
    const f = fixture(); f.fail('guild.update', code);
    await purchase(f);
    assert.equal(f.attempts(), 2);
    assert.equal(f.state().user[0].cash, 80);
    assert.equal(f.state().inventory[0].amount, 1);
  }
  const f = fixture(), before = f.state(); f.fail('guild.update', 'P2034', 10);
  await assert.rejects(purchase(f));
  assert.equal(f.attempts(), 3);
  assert.deepEqual(f.state(), before);
  const g = fixture(); g.unknownCommit('TRANSPORT');
  await assert.rejects(purchase(g));
  assert.equal(g.attempts(), 1);
  assert.equal(g.state().user[0].cash, 80);
});

function commandApi(f) {
  const api = {};
  const invoke = (router, method) => async input => {
    try { return await f[router][method](input); }
    catch (error) { throw { message: error.message, data: { code: error.code } }; }
  };
  for (const router of ['user', 'item', 'inventory']) api[router] = new Proxy({}, { get: (_, method) => ({ mutate: invoke(router, method), query: invoke(router, method) }) });
  api.setting = { getByKey: { mutate: async ({ key }) => ({ coinEmoji: 'coin', redColor: 'ff0000', greenColor: '00ff00' })[key] } };
  api.recovery = { progress: { mutate: async input => { const row = f.state().recoveryAction.find(row => row.id === input.id); assert.ok(row); return { ...row, ...input }; } } };
  return api;
}
const discordUser = id => ({ id, username: id, displayAvatarURL: () => 'https://example.com/avatar.png' });

test('message and slash transfer commands invoke the same atomic operation and reply truthfully', async () => {
  const f = fixture(), api = commandApi(f);
  const { TransferCommand } = load('packages/bot/src/commands/economy/transfer.ts', api);
  const command = new TransferCommand();
  let response;
  const message = { id: '12345678901234567', author: discordUser('sender'), member: { displayHexColor: '#123456' }, mentions: { users: new Collection([['recipient', discordUser('recipient')]]) }, reply: async x => { response = x; } };
  await command.messageRun(message, { pick: async () => 20 });
  assert.match(response.embeds[0].data.description, /Gave/);
  await command.chatInputRun({ id: '22345678901234567', user: message.author, member: message.member, deferReply: async () => {}, editReply: message.reply,
    options: { getUser: () => discordUser('new'), getInteger: () => 30 } });
  assert.equal(f.state().user[0].cash, 50);
  assert.equal(f.state().user.find(u => u.discordId === 'new').cash, 15030);
  await command.messageRun(message, { pick: async () => -1 });
  assert.match(response.embeds[0].data.description, /positive whole/);
  await command.messageRun({ ...message, id: '32345678901234567' }, { pick: async () => 100 });
  assert.match(response.embeds[0].data.description, /current balance/);
});

test('buy command awaits failed role delivery and retry grants one role without another payment', async () => {
  const item = fixture().state().item[0]; item.roleGiven = 'role';
  const f = fixture({ item: [item] }), api = commandApi(f);
  const { BuyCommand } = load('packages/bot/src/commands/economy/buy.ts', api);
  const command = new BuyCommand();
  let response, deliveries = 0;
  const roles = new Set();
  const member = { id: 'sender', user: discordUser('sender'), roles: { add: async role => { deliveries++; if (deliveries === 1) throw Error('Discord failed'); roles.add(role); } },
    guild: { id: 'guild', roles: { fetch: async () => ({ id: 'role' }) }, members: { fetch: async () => ({ roles: { cache: roles } }) } } };
  const message = { member, channel: { send: async x => { response = x; } } };
  await command.messageRun(message, { rest: async () => 'Apple' });
  assert.match(response.embeds[0].data.description, /is paid.*Retry/);
  assert.equal(f.state().user[0].cash, 80);
  await command.chatInputRun({ member, deferReply: async () => {}, options: { getString: () => 'Apple' }, editReply: message.channel.send });
  assert.match(response.embeds[0].data.description, /You bought/);
  assert.equal(roles.size, 1);
  assert.equal(f.state().user[0].cash, 80);
  assert.equal(f.state().guild[0].bank, 20);
  await command.messageRun(message, { rest: async () => 'Apple' });
  assert.match(response.embeds[0].data.description, /already have/);
  assert.equal(deliveries, 2);
});

test('buy command preserves holdup protection and refuses unavailable roles before payment', async () => {
  const item = fixture().state().item[0]; item.roleGiven = 'role';
  const f = fixture({ item: [item] }), api = commandApi(f), before = f.state();
  const { BuyCommand } = load('packages/bot/src/commands/economy/buy.ts', api);
  let response;
  const member = { id: 'sender', user: discordUser('sender'),
    guild: { id: 'guild', roles: { fetch: async () => null } } };
  const message = { member, channel: { send: async x => { response = x; } } };
  container.client.intervals.holdup = true;
  container.client.holdupVictim = 'sender';
  try {
    await new BuyCommand().messageRun(message, { rest: async () => 'Apple' });
    assert.match(response.embeds[0].data.description, /holdup/);
  } finally { container.client.intervals.holdup = false; }
  await new BuyCommand().messageRun(message, { rest: async () => 'Apple' });
  assert.match(response.embeds[0].data.description, /role is unavailable/);
  assert.deepEqual(f.state(), before);
});

test('invalid starting-balance configuration rolls back new-recipient transfer', async () => {
  const f = fixture({ setting: [{ settingKey: 'startingCash', settingValue: 'invalid' }] });
  const before = f.state();
  await assert.rejects(transfer(f, { recipientId: 'new' }));
  assert.deepEqual(f.state(), before);
});

test('the same transfer event settles once, including concurrent delivery and an unknown successful commit', async () => {
  const f = fixture(), eventId = '123456789012345678';
  await Promise.all([transfer(f, { eventId }), transfer(f, { eventId })]);
  assert.equal(f.state().user[0].cash, 80);
  assert.equal(f.state().user[1].cash, 30);
  await assert.rejects(transfer(f, { eventId, amount: 21 }), { code: 'CONFLICT' });
  const g = fixture(); g.unknownCommit('UNKNOWN');
  await assert.rejects(transfer(g, { eventId }));
  g.unknownCommit(undefined);
  await transfer(g, { eventId });
  assert.equal(g.state().user[0].cash, 80);
});

test('staff adjustments initialize a new wallet and apply each event/target only once', async () => {
  const f = fixture();
  const input = { eventId: '123456789012345678', guildId, actorId: leaderId, id: secondId, name: 'Member', cash: 50 };
  await Promise.all([f.user.adjustWallet(input), f.user.adjustWallet(input)]);
  assert.equal(f.state().user.find(user => user.discordId === secondId).cash, 15050);
  await f.user.adjustWallet({ ...input, id: thirdId });
  assert.equal(f.state().user.find(user => user.discordId === thirdId).cash, 15050);
  await assert.rejects(f.user.adjustWallet({ ...input, cash: 51 }), { code: 'CONFLICT' });
});

test('disabled daily rewards create no operation; enabled concurrent claims pay once per Manila day', async () => {
  const f = fixture();
  const input = { eventId: '123456789012345678', guildId, userId: secondId, name: 'Member' };
  assert.equal((await f.user.claimDaily(input)).status, 'disabled');
  assert.equal(f.state().economyOperation.length, 0);
  const g = fixture({ setting: [...f.state().setting, { settingKey: 'dailyReward', settingValue: '100' }] });
  const results = await Promise.all([g.user.claimDaily(input), g.user.claimDaily({ ...input, eventId: '223456789012345678' })]);
  assert.deepEqual(results.map(row => row.status).sort(), ['already_claimed', 'claimed']);
  assert.equal(g.state().user.find(user => user.discordId === secondId).cash, 15100);
  assert.equal(g.state().economyOperation.length, 1);
  assert.equal(g.state().economyFlow.filter(row => row.kind === 'daily_reward').length, 1);
});

test('daily reward failure rolls back the new wallet, reward operation, and economy totals', async () => {
  const f = fixture({ setting: [...fixture().state().setting, { settingKey: 'dailyReward', settingValue: '100' }] });
  const before = f.state(); f.fail('economyOperation.create');
  await assert.rejects(f.user.claimDaily({ eventId: '123456789012345678', guildId, userId: secondId, name: 'Member' }));
  assert.deepEqual(f.state(), before);
});

test('daily reward reset uses Manila midnight rather than UTC midnight', () => {
  const { dailyRewardWindow } = load('packages/api/src/economy.ts');
  const before = dailyRewardWindow(new Date('2026-11-30T15:59:59.999Z'));
  const after = dailyRewardWindow(new Date('2026-11-30T16:00:00.000Z'));
  assert.equal(before.day, '2026-11-30'); assert.equal(before.nextClaimAt.toISOString(), '2026-11-30T16:00:00.000Z');
  assert.equal(after.day, '2026-12-01'); assert.equal(after.nextClaimAt.toISOString(), '2026-12-01T16:00:00.000Z');
});
