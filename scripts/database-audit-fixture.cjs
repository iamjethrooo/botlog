const assert = require('node:assert/strict');
const { readReleaseMigrations, validateMigrationHistory } = require('../docker/migration-history.cjs');
const { restoreGrantsSql } = require('./database.cjs');

// Called only by audit-postgres.cjs with its disposable loopback database.
async function verifyDatabaseAudit({ prisma, load, sql }) {
  const userId = '123456789012345679', otherUserId = '123456789012345680', guildId = '323456789012345679';
  await prisma.user.createMany({ data: [{ discordId: userId, cash: 1000 }, { discordId: otherUserId, cash: 100 }] });
  await prisma.guild.create({ data: { id: guildId, name: 'Audit fixture', ownerDiscordId: userId } });
  await prisma.setting.upsert({ where: { settingKey: 'snipeCost' }, create: { guildId, settingKey: 'snipeCost', settingValue: '5' }, update: { settingValue: '5' } });
  const context = { prisma, session: { user: { id: 'audit', discordId: userId } }, botAuthenticated: true, fixtureGuildId: guildId };
  const item = await prisma.item.create({ data: { name: 'Audit attribution item', buyPrice: 10, stock: 3, stackable: true } });
  const purchaseEvent = '423456789012345679', snipeEvent = '423456789012345680';
  await load('routers/item.ts').itemRouter.createCaller(context).purchase({ userId, guildId, itemId: item.id, roleGiven: null, eventId: purchaseEvent });
  const payments = load('routers/economyPayment.ts').economyPaymentRouter.createCaller(context);
  await payments.chargeSnipe({ eventId: snipeEvent, userId, guildId, single: false });
  await payments.refundSnipe({ eventId: snipeEvent, userId });
  await payments.refundSnipe({ eventId: snipeEvent, userId });
  for (const [kind, eventId, delta] of [['shop_purchase', purchaseEvent, -10n], ['snipe', snipeEvent, -5n], ['snipe_refund', snipeEvent, 5n]]) {
    const rows = await prisma.walletEntry.findMany({ where: { userDiscordId: userId, eventId, kind } });
    assert.equal(rows.length, 1, 'Expected one attributed wallet entry for ' + kind);
    assert.equal(rows[0].delta, delta);
    assert.equal(rows[0].guildId, guildId);
    assert.equal(rows[0].actorDiscordId, userId);
  }
  const insights = await load('routers/economyReport.ts').economyReportRouter.createCaller(context).insights({ guildId });
  assert.equal(insights.activity.find(row => row.kind === 'shop_purchase')._sum.delta, -10n);
  assert.equal(insights.activity.find(row => row.kind === 'snipe')._sum.delta, -5n);
  assert.equal((await prisma.user.findUnique({ where: { discordId: userId } })).cash, 990);

  const now = Date.now(), startsAt = new Date(now - 3600000), within = new Date(now - 1800000);
  const metrics = ['DAILY_CLAIMS', 'CHAT_REWARDS', 'CONTRIBUTIONS', 'EVENT_ATTENDANCE'];
  await prisma.quest.createMany({ data: Array.from({ length: 25 }, (_, index) => ({
    id: 'audit-quest-' + String(index).padStart(2, '0'), guildId, title: 'Batch ' + index, description: '',
    metric: metrics[index % metrics.length], target: 5, startsAt, enabled: false,
    endsAt: index % 2 ? new Date(now - 600000) : null,
  })) });
  const operations = [
    ['daily', 'daily_reward', {}, guildId, within],
    ['chat', 'message_reward', { status: 'awarded', amount: 2 }, guildId, within],
    ['cooldown', 'message_reward', { status: 'cooldown', amount: 0 }, guildId, within],
    ['malformed', 'message_reward', { status: 'awarded', amount: 'bad' }, guildId, within],
    ['negative', 'message_reward', { status: 'awarded', amount: -1 }, guildId, within],
    ['other-guild', 'message_reward', { status: 'awarded', amount: 2 }, 'other-guild', within],
    ['unattributed', 'message_reward', { status: 'awarded', amount: 2 }, null, within],
    ['old', 'message_reward', { status: 'awarded', amount: 2 }, guildId, new Date(now - 7200000)],
    ['contribution', 'community_contribution', { amount: 7 }, guildId, within],
  ];
  for (const [event, kind, result, origin, createdAt] of operations) {
    const eventId = 'audit-' + event;
    await prisma.economyOperation.create({ data: { kind, eventId, userDiscordId: userId, result, createdAt } });
    await prisma.walletEntry.create({ data: { kind, eventId, userDiscordId: userId, guildId: origin, delta: 1n, balance: 1, createdAt } });
    if (event === 'contribution') // More than one matching wallet row must not multiply progress.
      await prisma.walletEntry.create({ data: { kind, eventId, userDiscordId: userId, guildId: origin, delta: 1n, balance: 1, createdAt } });
  }
  for (const [id, origin, cancelled, at] of [['valid', guildId, false, within], ['cancelled', guildId, true, within], ['foreign', 'other-guild', false, within], ['old', guildId, false, new Date(now - 7200000)]]) {
    await prisma.communityEvent.create({ data: { id: 'audit-event-' + id, guildId: origin, title: id, description: '', startsAt: within, cancelled } });
    await prisma.eventRsvp.create({ data: { eventId: 'audit-event-' + id, userDiscordId: userId, response: 'GOING', attendedAt: at } });
  }
  await prisma.questClaim.createMany({ data: [
    { questId: 'audit-quest-00', userDiscordId: userId, title: 'Mine', reward: 0 },
    { questId: 'audit-quest-01', userDiscordId: otherUserId, title: 'Other user', reward: 0 },
  ] });
  let reads = 0;
  const counted = new Proxy(prisma, { get(target, key) {
    if (key === '$queryRaw') return (...args) => { reads++; return target.$queryRaw(...args); };
    if (key === 'quest' || key === 'questClaim') return new Proxy(target[key], { get(model, method) {
      if (method === 'findMany') return (...args) => { reads++; return model.findMany(...args); };
      if (method === 'findUnique') return () => assert.fail('Quest lists must batch claim lookups');
      return model[method];
    } });
    return target[key];
  } });
  const quests = load('routers/quests.ts').questsRouter.createCaller({ ...context, prisma: counted });
  const page = await quests.list({ history: true });
  assert.equal(page.quests.length, 25);
  assert.equal(reads, 3, 'Listing, batched progress, and batched claims only');
  for (const quest of page.quests) assert.equal(quest.progress, quest.metric === 'CONTRIBUTIONS' ? 5 : 1,
    'Batched progress for ' + quest.id + ' (' + quest.metric + ')');
  assert.equal(page.quests.find(quest => quest.id === 'audit-quest-00').claim.userDiscordId, userId);
  assert.equal(page.quests.find(quest => quest.id === 'audit-quest-01').claim, null);
  assert.equal((await quests.list({ history: true, cursor: 'a' })).quests.length, 0);

  await prisma.$executeRaw`INSERT INTO "WalletEntry" ("userDiscordId", "guildId", delta, balance, kind, "createdAt")
    SELECT 'plan-user-' || g % 1000, 'plan-guild-' || g % 100, 1, 1, 'plan-fixture',
      CURRENT_TIMESTAMP - g * interval '1 minute' FROM generate_series(1, 20000) g`;
  await prisma.$executeRaw`ANALYZE "WalletEntry"`;
  const plan = await prisma.$queryRaw`EXPLAIN (FORMAT JSON) SELECT id, delta FROM "WalletEntry"
    WHERE "guildId" = ${guildId} AND "createdAt" >= ${startsAt} ORDER BY ABS(delta) DESC, id DESC LIMIT 10`;
  assert.ok(JSON.stringify(plan).includes('WalletEntry_guildId_createdAt_idx'), 'Guild report should use the guild/date index');

  const schedule = await prisma.scheduledPost.create({ data: { ownerDiscordId: userId, kind: 'REMINDER', title: 'Constraints', content: '', nextAt: within } });
  for (const [index, status] of ['PENDING','SENDING','SENT','UNCERTAIN','FAILED','CANCELLED','RESOLVED'].entries())
    await prisma.scheduledDelivery.create({ data: { id: 'audit-delivery-' + status, scheduleId: schedule.id, occurrenceAt: new Date(now + index), status } });
  await assert.rejects(prisma.scheduledDelivery.update({ where: { id: 'audit-delivery-SENT' }, data: { status: 'SNET' } }));
  for (const status of ['PENDING','DRAWN','SENDING','PUBLISHED','DONE','FAILED','RESOLVED'])
    await prisma.giveawayRequest.create({ data: { id: 'audit-giveaway-' + status, guildId, action: status === 'DRAWN' ? 'REROLL' : 'CREATE', payload: {}, status } });
  await assert.rejects(prisma.giveawayRequest.update({ where: { id: 'audit-giveaway-DONE' }, data: { status: 'UNKNOWN' } }));
  await assert.rejects(prisma.giveawayRequest.update({ where: { id: 'audit-giveaway-DONE' }, data: { action: 'UNKNOWN' } }));
  for (const [index, status] of ['PENDING','SENDING','DONE','FAILED','UNCERTAIN','REFUNDED','RESOLVED'].entries())
    await prisma.recoveryAction.create({ data: { id: 'audit-recovery-' + status, guildId, userDiscordId: userId,
      kind: ['ROLE_DELIVERY','BAIL_ROLE','JAIL_ROLE','SNIPE','STARBOARD'][index % 5], status } });
  await assert.rejects(prisma.recoveryAction.update({ where: { id: 'audit-recovery-DONE' }, data: { status: 'UNKNOWN' } }));
  await assert.rejects(prisma.recoveryAction.update({ where: { id: 'audit-recovery-DONE' }, data: { kind: 'UNKNOWN' } }));

  const history = await prisma.$queryRaw`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
    FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`;
  const manifest = readReleaseMigrations();
  validateMigrationHistory(manifest, history);
  assert.throws(() => validateMigrationHistory(manifest, history.map((row, index) => index ? row : { ...row, checksum: '0'.repeat(64) })), /checksum/);
  assert.throws(() => validateMigrationHistory(manifest.slice(0, -1), history), /unexpected/);

  // Exercise the exact restore grants, not an approximation of the app role.
  sql('CREATE ROLE botlog_owner NOLOGIN; CREATE ROLE botlog_app NOLOGIN; CREATE ROLE botlog_backup NOLOGIN;');
  sql(restoreGrantsSql);
  const app = work => prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    return work(tx);
  });
  const entry = await prisma.walletEntry.findFirst({ where: { userDiscordId: userId } });
  for (const table of ['WalletEntry','EconomyFlow','DashboardActivity']) {
    await assert.rejects(app(tx => tx.$executeRawUnsafe(`DELETE FROM "${table}"`)));
    await assert.rejects(app(tx => tx.$executeRawUnsafe(`UPDATE "${table}" SET "createdAt" = now()`)));
    // Owners also cannot accidentally bypass these guards with broader grants.
    await assert.rejects(prisma.$executeRawUnsafe(`TRUNCATE "${table}"`), /cannot be updated, deleted, or truncated/);
  }
  await assert.rejects(app(tx => tx.walletEntry.update({ where: { id: entry.id }, data: { delta: 999n } })));
  await assert.rejects(prisma.economyOperation.deleteMany({ where: { eventId: snipeEvent } }), /cannot be updated, deleted, or truncated/);
  await assert.rejects(prisma.$executeRawUnsafe('TRUNCATE "EconomyOperation"'), /cannot be updated, deleted, or truncated/);
  await assert.rejects(prisma.economyOperation.update({ where: { kind_eventId: { kind: 'snipe', eventId: snipeEvent } }, data: { eventId: 'rekeyed' } }), /immutable/);
  await assert.rejects(app(tx => tx.$executeRawUnsafe('UPDATE "_prisma_migrations" SET checksum = checksum')));
  // Wallet triggers, new replay inserts, and refund-result amendments stay usable.
  await app(async tx => {
    await tx.user.update({ where: { discordId: userId }, data: { cash: { increment: 1 } } });
    await tx.economyOperation.create({ data: { kind: 'audit-control', eventId: 'control', userDiscordId: userId, result: {} } });
    await tx.economyOperation.update({ where: { kind_eventId: { kind: 'audit-control', eventId: 'control' } }, data: { result: { refunded: true } } });
  });
  assert.equal((await prisma.user.findUnique({ where: { discordId: userId } })).cash, 991);
  assert.equal((await prisma.walletEntry.findFirst({ where: { userDiscordId: userId }, orderBy: { id: 'desc' } })).delta, 1n);
  const appPrisma = new Proxy(prisma, { get(target, key) {
    if (key === '$transaction') return (work, options) => target.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
      return work(tx);
    }, options);
    return target[key];
  } });
  const appPayments = load('routers/economyPayment.ts').economyPaymentRouter.createCaller({ ...context, prisma: appPrisma });
  const appEvent = '423456789012345681';
  await appPayments.chargeSnipe({ eventId: appEvent, userId, guildId, single: false });
  await appPayments.refundSnipe({ eventId: appEvent, userId });
  await appPayments.refundSnipe({ eventId: appEvent, userId });
  assert.equal((await prisma.user.findUnique({ where: { discordId: userId } })).cash, 991);
  assert.equal(await prisma.walletEntry.count({ where: { eventId: appEvent, kind: 'snipe_refund', guildId } }), 1);
  // Reapplying the restore policy must not re-enable protected writes.
  sql(restoreGrantsSql);
  await assert.rejects(app(tx => tx.economyOperation.deleteMany({ where: { kind: 'audit-control' } })));
  console.log('PASS: database audit fixes: payment attribution/reporting; 25-quest batching and scoped progress; queue constraints; release checksums; append-only history and restore-role replay protection.');
}

module.exports = { verifyDatabaseAudit };
