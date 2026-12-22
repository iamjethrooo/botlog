const assert = require('node:assert/strict');
const { compactWrapped, previewWrapped } = require('./wrapped.cjs');
const { unpackEvents } = require('../packages/node/wrapped.cjs');
const { restoreGrantsSql } = require('./database.cjs');
const plain = value => JSON.parse(JSON.stringify(value));

// Only called with a new database in audit-postgres.cjs's disposable cluster.
async function verifyWrapped({ prisma, load, sql, restore }) {
  const guildId = '323456789012345688', userId = '123456789012345688', mate = '223456789012345688', victim = '423456789012345688';
  const ctx = { prisma, session: { user: { id: 'wrapped-fixture', discordId: userId } }, botAuthenticated: true, fixtureGuildId: guildId };
  const caller = (router, context = ctx) => load('routers/' + router + '.ts')[router + 'Router'].createCaller(context);
  const setting = (key, value) => prisma.setting.upsert({ where: { settingKey: key },
    create: { guildId, settingKey: key, settingValue: String(value) }, update: { settingValue: String(value) } });
  await prisma.user.createMany({ data: [userId, mate, victim].map(discordId => ({ discordId, cash: 1000 })) });
  await prisma.guild.create({ data: { id: guildId, name: 'Wrapped synthetic', ownerDiscordId: userId, bank: 1000 } });
  const settings = { startingCash: 100, dailyReward: 5, minCashPerChat: 2, maxCashPerChat: 2, interval: 600,
    holdupBaseRate: 0.2, holdupAdditionalRate: 0, holdupBaseChance: 0, holdupAdditionalChance: 0, holdupCooldown: 0, holdupMaxMembers: 5,
    heistBaseRate: 0.2, heistAdditionalRate: 0, heistBaseChance: 0, heistAdditionalChance: 0, heistCooldown: 0,
    heistMaxMembers: 5, heistJailTime: 30, heistReducedJailTime: 0, heistBailRate: 0.1,
    roleIdInmate: '523456789012345688', snipeCost: 3, coinflipCooldown: 0,
    robChance: 1, robCooldown: 0, luckyCharmIncrease: 0, fortuneAmuletIncrease: 0, sentryWardDecrease: 0,
    robMin: 10, robMax: 10, bodyguardDuration: 0 };
  for (const [key, value] of Object.entries(settings)) await setting(key, value);
  let nextEvent = 623456789012345600n;
  const eventId = () => String(++nextEvent);
  const user = caller('user'), games = caller('economyGame'), payments = caller('economyPayment');
  const transfer = { eventId: eventId(), guildId, sourceId: userId, recipientId: mate, recipientName: 'Mate', amount: 20 };
  const transfers = await Promise.all([user.transfer(transfer), user.transfer(transfer)]);
  assert.deepEqual(plain(transfers[0]), plain(transfers[1]));
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'transfer' } }), 1);
  const beforeRollback = await prisma.wrappedEvent.count();
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.user.update({ where: { discordId: userId }, data: { cash: { increment: 5 } } });
    throw Error('Rollback tracking');
  }));
  assert.equal(await prisma.wrappedEvent.count(), beforeRollback);
  await user.claimDaily({ eventId: eventId(), guildId, userId, name: 'Wrapped' });
  await user.claimMessageReward({ messageId: eventId(), guildId, userId, name: 'Wrapped' });
  const noReward = await user.claimMessageReward({ messageId: eventId(), guildId, userId, name: 'Wrapped' });
  assert.equal(noReward.status, 'cooldown');
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'message_reward' } }), 1, 'No-op receipts do not duplicate Wrapped activity');
  const crew = { guildId, leaderId: userId, playerIds: [userId, mate] };
  const failedHoldup = await games.settleHoldup({ ...crew, victimId: victim, eventId: eventId() });
  assert.equal(failedHoldup.success, false);
  await setting('holdupBaseChance', 1);
  const holdupRequest = { ...crew, victimId: victim, eventId: eventId() };
  const successfulHoldup = await games.settleHoldup(holdupRequest);
  await games.settleHoldup(holdupRequest);
  assert.equal(successfulHoldup.success, true);
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'holdup' } }), 2);
  const failedHeist = await games.settleHeist({ ...crew, eventId: eventId() });
  assert.equal(failedHeist.success, false);
  await payments.payBail({ guildId, userId });
  await payments.payBail({ guildId, userId });
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'bail' } }), 1);
  // The other synthetic crew member finishes their sentence before the next
  // independent game scenario. Typed jail state is now enforced at settlement.
  await prisma.user.update({ where: { discordId: mate }, data: { jailDurationSeconds: 0 } });
  await setting('heistBaseChance', 1);
  const heist = await games.settleHeist({ ...crew, eventId: eventId() });
  assert.equal(heist.success, true);
  await setting('heistBaseChance', 0); await setting('heistJailTime', 0);
  await games.settleHeist({ ...crew, eventId: eventId() });
  await caller('robLog').resolveRobbery({ eventId: eventId(), guildId, robberId: userId, victimId: victim });
  await games.settleWager({ ...crew, eventId: eventId(), kind: 'coinflip', loserId: mate, bet: 5 });
  const item = await prisma.item.create({ data: { name: 'Wrapped fixture item', description: 'Metadata to preserve through replay. '.repeat(2000), buyPrice: 10, stock: 3, stackable: true } });
  const purchaseRequest = { guildId, userId, itemId: item.id, roleGiven: null, requestId: '30000000-0000-4000-8000-000000000001', expectedPrice: 10 };
  const purchase = await caller('item').purchase(purchaseRequest);
  const quest = await prisma.quest.create({ data: { id: 'wrapped-quest', guildId, title: 'A daily claim', description: '', metric: 'DAILY_CLAIMS', target: 1, reward: 5, startsAt: new Date(Date.now() - 60000) } });
  await caller('quests').claim({ id: quest.id });
  await caller('quests').claim({ id: quest.id });
  const goal = await caller('community').createGoal({ guildId, requestId: '30000000-0000-4000-8000-000000000002', title: 'Wrapped goal', description: '', target: 10 });
  await caller('community').contribute({ id: goal.id, requestId: '30000000-0000-4000-8000-000000000003', amount: 10 });
  const event = await prisma.communityEvent.create({ data: { id: 'wrapped-attendance', guildId, title: 'Attendance', description: '', startsAt: new Date(Date.now() - 60000) } });
  await prisma.eventRsvp.create({ data: { eventId: event.id, userDiscordId: userId, response: 'GOING', attendedAt: new Date() } });
  const claimDay = '2025-12-31';
  await prisma.economyOperation.create({ data: { kind: 'daily_reward', eventId: userId + ':' + claimDay,
    userDiscordId: userId, result: { guildId, amount: 1 } } });
  const historicalClaim = await prisma.wrappedEvent.findFirst({ where: { source: 'EconomyOperation', kind: 'daily_reward',
    details: { path: ['eventId'], equals: userId + ':' + claimDay } } });
  assert.equal(historicalClaim.happenedAt.toISOString(), '2025-12-30T16:00:00.000Z', 'Claim date survives delayed processing across years');
  const pastEvent = await prisma.communityEvent.create({ data: { id: 'wrapped-past-attendance', guildId, title: 'Year-end event', description: '', startsAt: new Date('2025-12-31T12:00:00Z') } });
  await prisma.eventRsvp.create({ data: { eventId: pastEvent.id, userDiscordId: userId, response: 'GOING', attendedAt: new Date() } });
  const attendance = await prisma.wrappedEvent.findFirst({ where: { kind: 'attendance', details: { path: ['eventId'], equals: pastEvent.id } } });
  assert.equal(attendance.happenedAt.toISOString(), pastEvent.startsAt.toISOString(), 'Attendance uses the event date, not confirmation date');
  const snipeRequest = { eventId: eventId(), guildId, userId, single: false };
  await payments.chargeSnipe(snipeRequest);
  const paymentKey = { kind_eventId: { kind: 'snipe', eventId: snipeRequest.eventId } };
  const receipt = await prisma.economyOperation.findUnique({ where: paymentKey });
  await prisma.economyOperation.update({ where: paymentKey, data: { result: { ...receipt.result, legacyMetadata: 'Historical response metadata. '.repeat(3000) } } });

  const year = Number(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4));
  const personal = await previewWrapped(prisma, { guildId, userDiscordId: userId, year });
  const server = await previewWrapped(prisma, { guildId, year });
  assert.equal(personal.totals['game.holdup:leader'].count, '2');
  assert.equal(personal.totals['game.heist:leader'].count, '3');
  assert.equal(personal.totals['game.heist:leader'].wins, '1');
  assert.equal(personal.totals['game.heist:leader'].jailSeconds, '30');
  assert.equal(personal.partners[0].userId, mate);
  assert.equal(personal.partners[0].attempts, '5');
  assert.equal(personal.rivals[0].userId, victim);
  assert.equal(personal.favoritePeople[0].userId, mate);
  assert.equal(personal.totals['quest:wrapped-quest'].count, '1');
  assert.equal(server.totals['game.heist:event'].count, '3');
  assert.equal(server.totals['goal:' + goal.id].count, '1');
  assert.equal(personal.partial, true);

  // The injected clock ages only this synthetic fixture. The CLI uses the real clock.
  const options = { before: new Date(Date.now() + 91 * 86400000), now: new Date(Date.now() + 92 * 86400000), batchSize: 7 };
  let failDelete = true;
  let corruptArchive = false;
  prisma.$use(async (params, next) => {
    if (failDelete && params.model === 'WrappedEvent' && params.action === 'deleteMany') throw Error('Injected compaction rollback');
    const result = await next(params);
    if (corruptArchive && params.model === 'WrappedArchive' && params.action === 'findUnique') return { ...result, sha256: 'invalid' };
    return result;
  });
  const pending = await prisma.wrappedEvent.count();
  await assert.rejects(compactWrapped(prisma, options), /Injected compaction rollback/, 'Compaction must roll back its archive and summaries');
  failDelete = false;
  assert.equal(await prisma.wrappedEvent.count(), pending);
  assert.equal(await prisma.wrappedArchive.count(), 0);
  assert.equal(await prisma.wrappedDaily.count(), 0);
  corruptArchive = true;
  await assert.rejects(compactWrapped(prisma, options), /checksum/);
  corruptArchive = false;
  assert.equal(await prisma.wrappedEvent.count(), pending);
  assert.equal(await prisma.wrappedArchive.count(), 0);
  const [first, second] = await Promise.all([compactWrapped(prisma, options), compactWrapped(prisma, options)]);
  let archived = first.archivedEvents + second.archivedEvents;
  let compressed = first.compressedResults + second.compressedResults;
  for (let batches = 0; ; batches++) {
    assert.ok(batches < 100, 'Compaction must make bounded progress');
    const result = await compactWrapped(prisma, options);
    archived += result.archivedEvents; compressed += result.compressedResults;
    if (!result.archivedEvents && !result.examinedResults) break;
  }
  assert.equal(archived, pending);
  assert.equal(await prisma.wrappedEvent.count(), 0);
  assert.ok(compressed > 0, 'Large original results should compact when smaller');
  assert.deepEqual(await previewWrapped(prisma, { guildId, userDiscordId: userId, year }), personal);
  assert.deepEqual(await previewWrapped(prisma, { guildId, year }), server);
  assert.deepEqual(plain(await caller('item').purchase(purchaseRequest)), plain(purchase), 'Original purchase response survives gzip compaction');
  assert.deepEqual(plain(await user.transfer(transfer)), plain(transfers[0]));
  assert.equal(await prisma.wrappedEvent.count(), 0, 'Replays must not emit new facts');
  const compressedSnipe = await prisma.economyOperation.findUnique({ where: paymentKey });
  assert.ok(compressedSnipe.compressedResult);
  const beforeRefund = (await prisma.user.findUnique({ where: { discordId: userId } })).cash;
  await payments.refundSnipe(snipeRequest); await payments.refundSnipe(snipeRequest);
  assert.equal((await prisma.user.findUnique({ where: { discordId: userId } })).cash, beforeRefund + 3);
  assert.equal((await prisma.economyOperation.findUnique({ where: paymentKey })).compressedResult, null);
  const progress = await caller('quests').list({});
  assert.equal(progress.quests.find(row => row.id === quest.id).progress, 1);
  await prisma.communityEvent.update({ where: { id: event.id }, data: { cancelled: true } });
  const cancelled = await previewWrapped(prisma, { guildId, userDiscordId: userId, year });
  assert.equal(cancelled.totals['attendance:' + event.id].count, '0');
  await compactWrapped(prisma, options);
  assert.deepEqual(await previewWrapped(prisma, { guildId, userDiscordId: userId, year }), cancelled);
  const archive = await prisma.wrappedArchive.findFirst();
  const preserved = (await prisma.wrappedArchive.findMany()).flatMap(unpackEvents);
  assert.ok(preserved.some(fact => fact.kind === 'holdup'));
  await assert.rejects(prisma.wrappedArchive.delete({ where: { id: archive.id } }), /cannot be updated/);
  await restore(async restored => {
    assert.deepEqual(await previewWrapped(restored, { guildId, userDiscordId: userId, year }), cancelled);
    const replay = caller('item', { ...ctx, prisma: restored });
    assert.deepEqual(plain(await replay.purchase(purchaseRequest)), plain(purchase));
  });
  // Roles are cluster-wide; the preceding audit fixture already created them.
  sql(restoreGrantsSql);
  const [permissions] = await prisma.$queryRaw`SELECT has_table_privilege('botlog_app', 'public."WrappedEvent"', 'DELETE') AS "deleteStaging",
    has_table_privilege('botlog_app', 'public."WrappedDaily"', 'UPDATE') AS "updateSummary"`;
  assert.equal(permissions.deleteStaging, false);
  assert.equal(permissions.updateSummary, false);
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.$executeRawUnsafe('DELETE FROM public."WrappedEvent"');
  }));
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.wrappedDaily.deleteMany();
  }));
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.user.update({ where: { discordId: mate }, data: { cash: { increment: 1 } } });
  });
  assert.equal(await prisma.wrappedEvent.count(), 1, 'Runtime wallet triggers retain insert permission');
  console.log('PASS: Wrapped atomic capture, crew/victim accounting, replays, corrections, concurrent lossless compaction, compressed refunds, archive backup/restore, and application-role isolation.');
}
module.exports = { verifyWrapped };
