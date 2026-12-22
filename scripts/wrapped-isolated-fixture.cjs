const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { compactWrapped, previewWrapped } = require('./wrapped.cjs');
const { unpackEvents } = require('../packages/node/wrapped.cjs');
const { restoreGrantsSql } = require('../docker/database-grants.cjs');
const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? String(item) : item));

function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'packages/api/src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, URL, AbortSignal, process: { env: {} }, require(id) {
    if (id === '../guildAccess') return { requireEconomyManager: async () => {} };
    if (id === '../memberAccess') return { requireCommunityMember: async () => ({ userId: '123456789012345688', guildId: '323456789012345688' }) };
    if (id === '../discord') return { discordRequest: async () => [] };
    if (id.startsWith('.')) return load(path.posix.normalize(path.posix.join(path.posix.dirname(file), id + '.ts')));
    if (['@trpc/server', 'superjson', 'zod', 'node:crypto', 'node:zlib'].includes(id)) return require(id);
    throw Error('Unexpected Wrapped fixture dependency: ' + id);
  } });
  return exports;
}

// Exercises source-table contracts and the isolated branch's existing API adapters.
// Prepared game outcomes test tracking, not Discord lobby or settlement algorithms.
async function verifyWrappedIsolation({ prisma, sql, restore }, { reconciles = async () => {} } = {}) {
  assert.equal(await prisma.wrappedEvent.count(), 0, 'Migration must not invent Wrapped history');
  await prisma.communityEvent.update({ where: { id: 'pre-wrapped-event' }, data: { cancelled: true } });
  await prisma.communityGoal.update({ where: { id: 'pre-wrapped-goal' }, data: { achievedAt: null } });
  assert.equal(await prisma.wrappedEvent.count(), 0, 'Pre-tracking attendance and completions must not be subtracted');
  const guildId = '323456789012345688', userId = '123456789012345688', mate = '223456789012345688', victim = '423456789012345688';
  const ctx = { prisma, session: { user: { id: 'synthetic', discordId: userId } }, botAuthenticated: true };
  const user = load('routers/user.ts').userRouter.createCaller(ctx);
  const itemApi = load('routers/item.ts').itemRouter.createCaller(ctx);
  const { economyOperation } = load('economy.ts');
  let sequence = 700000000000000000n;
  const eventId = () => String(++sequence);
  const operation = (kind, result, change, id = eventId()) => economyOperation(prisma, id, kind, userId, async tx => {
    if (change) await change(tx);
    return result;
  }, { guildId, actorDiscordId: userId });
  await prisma.user.createMany({ data: [userId, mate, victim].map(discordId => ({ discordId, cash: 1000 })) });
  await prisma.guild.create({ data: { id: guildId, name: 'Wrapped synthetic', ownerDiscordId: userId, bank: 1000 } });
  await prisma.setting.createMany({ data: Object.entries({ startingCash: '100', minCashPerChat: '2', maxCashPerChat: '2', interval: '600' })
    .map(([settingKey, settingValue]) => ({ guildId, settingKey, settingValue })) });
  await reconciles(prisma);
  const transfer = await user.transfer({ eventId: eventId(), guildId, sourceId: userId, recipientId: mate, recipientName: 'Mate', amount: 20 });
  assert.deepEqual(Object.keys(transfer), ['recipient'], 'Public transfer envelope remains compatible');
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'transfer' } }), 1);
  const message = { messageId: eventId(), guildId, userId, name: 'Synthetic' };
  await user.claimMessageReward(message); await user.claimMessageReward(message);
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'message_reward' } }), 1);
  await user.claimMessageReward({ ...message, messageId: eventId() });
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'message_reward' } }), 1, 'Cooldown receipts are not activity');
  const holdup = { guildId, victimId: victim, success: true, total: 21, shares: [{ id: userId, amount: 11 }, { id: mate, amount: 10 }] };
  const holdupId = eventId();
  await operation('holdup', holdup, async tx => {
    await tx.user.update({ where: { discordId: victim }, data: { cash: { decrement: 21 } } });
    for (const share of holdup.shares) await tx.user.update({ where: { discordId: share.id }, data: { cash: { increment: share.amount } } });
  }, holdupId);
  await operation('holdup', holdup, () => assert.fail('Replay must not run a game again'), holdupId);
  await operation('heist', { guildId, success: true, total: 15, jailTime: 0, shares: [{ id: userId, amount: 8 }, { id: mate, amount: 7 }] }, async tx => {
    await tx.guild.update({ where: { id: guildId }, data: { bank: { decrement: 15 } } });
    await tx.user.update({ where: { discordId: userId }, data: { cash: { increment: 8 } } });
    await tx.user.update({ where: { discordId: mate }, data: { cash: { increment: 7 } } });
  });
  await operation('heist', { guildId, success: false, total: 0, jailTime: 30, shares: [{ id: userId, amount: 0 }, { id: mate, amount: 0 }] });
  await operation('bail', { guildId, amount: 3 }, tx => tx.user.update({ where: { discordId: userId }, data: { cash: { decrement: 3 } } }));
  const item = await prisma.item.create({ data: { name: 'Wrapped synthetic item', buyPrice: 10, stock: 4, stackable: true } });
  const purchase = { guildId, userId, itemId: item.id, roleGiven: null, requestId: '30000000-0000-4000-8000-000000000001', expectedPrice: 10 };
  let failPurchase = true;
  prisma.$use(async (params, next) => {
    if (failPurchase && params.model === 'ItemPurchase' && params.action === 'create') throw Error('Injected tracking failure');
    return next(params);
  });
  const beforePurchase = plain(await prisma.user.findUnique({ where: { discordId: userId } }));
  await assert.rejects(itemApi.purchase(purchase), /Injected tracking failure/);
  assert.deepEqual(plain(await prisma.user.findUnique({ where: { discordId: userId } })), beforePurchase);
  assert.equal((await prisma.item.findUnique({ where: { id: item.id } })).stock, 4);
  failPurchase = false; await itemApi.purchase(purchase);
  const quest = await prisma.quest.create({ data: { id: 'wrapped-quest', guildId, title: 'Synthetic quest', description: '', metric: 'DAILY_CLAIMS', target: 1 } });
  await prisma.questClaim.create({ data: { questId: quest.id, userDiscordId: userId, title: quest.title, reward: 0 } });
  const event = await prisma.communityEvent.create({ data: { id: 'wrapped-event', guildId, title: 'Synthetic attendance', description: '', startsAt: new Date(Date.now() - 60000) } });
  await prisma.eventRsvp.create({ data: { eventId: event.id, userDiscordId: userId, response: 'GOING', attendedAt: new Date() } });
  const goal = await prisma.communityGoal.create({ data: { id: 'wrapped-goal', guildId, title: 'Synthetic goal', description: '', target: 1 } });
  await prisma.communityGoal.update({ where: { id: goal.id }, data: { contributed: 1, achievedAt: new Date() } });
  const receiptId = eventId(), original = { guildId, amount: 3, paid: true, refunded: false, metadata: 'Preserved response details. '.repeat(3000) };
  await operation('snipe', original, tx => tx.user.update({ where: { discordId: userId }, data: { cash: { decrement: 3 } } }), receiptId);
  const year = Number(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4));
  const options = { guildId, userDiscordId: userId, year };
  const before = await previewWrapped(prisma, options);
  assert.equal(before.partners[0].userId, mate); assert.equal(before.partners[0].attempts, '3');
  assert.equal(before.rivals[0].userId, victim); assert.equal(before.favoritePeople[0].coins, '20');
  assert.equal(before.totals['game.heist:leader'].jailSeconds, '30');
  const walletBefore = plain(await prisma.walletEntry.findMany({ orderBy: { id: 'asc' } }));
  await reconciles(prisma);
  const compact = { before: new Date(Date.now() + 91 * 86400000), now: new Date(Date.now() + 92 * 86400000), batchSize: 7 };
  let failDelete = true, corruptArchive = false;
  prisma.$use(async (params, next) => {
    if (failDelete && params.model === 'WrappedEvent' && params.action === 'deleteMany') throw Error('Injected archive rollback');
    const result = await next(params);
    return corruptArchive && params.model === 'WrappedArchive' && params.action === 'findUnique' ? { ...result, sha256: 'invalid' } : result;
  });
  const pending = await prisma.wrappedEvent.count();
  await assert.rejects(compactWrapped(prisma, compact), /Injected archive rollback/);
  failDelete = false; corruptArchive = true;
  await assert.rejects(compactWrapped(prisma, compact), /checksum/);
  corruptArchive = false;
  assert.equal(await prisma.wrappedArchive.count(), 0); assert.equal(await prisma.wrappedEvent.count(), pending);
  await reconciles(prisma);
  await Promise.all([compactWrapped(prisma, compact), compactWrapped(prisma, compact)]);
  for (let batches = 0; ; batches++) {
    assert.ok(batches < 100);
    const result = await compactWrapped(prisma, compact);
    if (!result.archivedEvents && !result.examinedResults) break;
  }
  assert.deepEqual(await previewWrapped(prisma, options), before);
  assert.equal((await prisma.wrappedArchive.findMany()).flatMap(unpackEvents).length, pending);
  assert.deepEqual(plain(await prisma.walletEntry.findMany({ orderBy: { id: 'asc' } })), walletBefore);
  assert.deepEqual(plain(await operation('snipe', original, () => assert.fail('Compressed replay must not pay again'), receiptId)), original);
  const key = { kind_eventId: { kind: 'snipe', eventId: receiptId } };
  assert.ok((await prisma.economyOperation.findUnique({ where: key })).compressedResult);
  await prisma.$transaction(async tx => {
    await tx.user.update({ where: { discordId: userId }, data: { cash: { increment: 3 } } });
    await tx.economyOperation.update({ where: key, data: { result: { ...original, refunded: true } } });
  });
  assert.equal((await prisma.economyOperation.findUnique({ where: key })).compressedResult, null);
  await prisma.communityEvent.update({ where: { id: event.id }, data: { cancelled: true } });
  await compactWrapped(prisma, compact);
  const corrected = await previewWrapped(prisma, options);
  assert.equal(corrected.totals['attendance:' + event.id].count, '0');
  await reconciles(prisma);
  await restore(async restored => {
    assert.deepEqual(await previewWrapped(restored, options), corrected);
    assert.deepEqual(plain(await load('economy.ts').economyOperation(restored, receiptId, 'snipe', userId,
      () => assert.fail('Restored replay must not pay again'))), { ...original, refunded: true });
    await reconciles(restored);
  });
  sql(restoreGrantsSql);
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.$executeRawUnsafe('DELETE FROM public."WrappedEvent"');
  }), /permission denied/);
  await assert.rejects(prisma.wrappedArchive.deleteMany(), /cannot be updated/);
  console.log('PASS: Isolated Wrapped adapters, source-contract capture, relationships, rollback, concurrent lossless compaction, replay/refund decoding, corrections, protected ledger and archive restore.');
}

async function seedWrappedLegacy({ sql }) {
  sql(`INSERT INTO "CommunityEvent" (id,"guildId",title,description,"startsAt")
    VALUES ('pre-wrapped-event','323456789012345688','Pre-tracking','','2025-12-31T00:00:00Z');
    INSERT INTO "EventRsvp" ("eventId","userDiscordId",response,"attendedAt","updatedAt")
    VALUES ('pre-wrapped-event','123456789012345688','GOING','2025-12-31T00:00:00Z',CURRENT_TIMESTAMP);
    INSERT INTO "CommunityGoal" (id,"guildId",title,description,target,contributed,"achievedAt")
    VALUES ('pre-wrapped-goal','323456789012345688','Pre-tracking','',1,1,'2025-12-31');`);
}
module.exports = { verifyWrappedIsolation, seedWrappedLegacy };
