// Called by the PostgreSQL recovery rehearsal with its disposable restore URL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { initTRPC } = require('@trpc/server');
const { PrismaClient } = require('@prisma/client');

function loadRouters(guildId) {
  const t = initTRPC.create();
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const exports = {};
    const source = fs.readFileSync(path.join(__dirname, '../packages/api/src', file + '.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    new Function('exports', 'require', outputText)(exports, id => {
      if (id === './economyResult' || id === '../economyResult') return load('economyResult');
      if (id === 'node:zlib') return require(id);
      if (id === '../trpc') return { t, botProcedure: t.procedure };
      if (id === '../economy') return load('economy');
      if (id === '../gameplayResponse') return load('gameplayResponse');
      if (id === '../boundedArray') return load('boundedArray');
      if (id === '../dashboardActivity') return load('dashboardActivity');
      if (id === '../guildAccess') return load('guildAccess');
      if (id === './discord') return { discordRequest: async (_url, request) => [{
        id: guildId, permissions: request.headers.Authorization === 'Bearer administrator-fixture' ? '8' : '0',
      }] };
      if (['zod', '@trpc/server'].includes(id)) return require(id);
      throw new Error('Unexpected fixture import: ' + id);
    });
    modules.set(file, exports);
    return exports;
  }
  return {
    ...load('routers/user'), ...load('routers/robLog'), ...load('routers/holdupLog'),
    ...load('routers/economyGame'), ...load('routers/economyPayment'), ...load('routers/starboardMessage'),
    ...load('routers/economyReport'), ...load('routers/item'),
  };
}

async function verifySchemaAudit(databaseUrl, explain) {
  assert.equal(new URL(databaseUrl).hostname, '127.0.0.1');
  assert.equal(new URL(databaseUrl).pathname, '/rehearsal_restore');
  const queries = [];
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    log: [{ emit: 'event', level: 'query' }],
  });
  prisma.$on('query', query => queries.push(query));
  try {
    const event = id => String(100000000000000000n + BigInt(id));
    const [guildId, leaderId, partnerId, victimId] = [20, 21, 22, 23].map(event);
    const { userRouter, robLogRouter, holdupLogRouter, economyGameRouter, economyPaymentRouter, starboardMessageRouter,
      economyReportRouter, itemRouter } = loadRouters(guildId);
    const user = userRouter.createCaller({ prisma });
    const rob = robLogRouter.createCaller({ prisma });
    const holdup = holdupLogRouter.createCaller({ prisma });
    const settings = {
      startingCash: 150, minCashPerChat: 10, maxCashPerChat: 10, interval: 60,
      robChance: 1, robCooldown: 60, robMin: 20, robMax: 20, bodyguardDuration: 3600,
      luckyCharmIncrease: 0, fortuneAmuletIncrease: 0, sentryWardDecrease: 0,
    };
    await prisma.setting.createMany({
      data: Object.entries(settings).map(([settingKey, value]) => ({
        guildId: 'fixture-guild', settingKey, settingValue: String(value),
      })),
    });
    const balance = async discordId => (await prisma.user.findUniqueOrThrow({ where: { discordId } })).cash;
    const claim = (id, userId = 'robber') => user.claimMessageReward({ messageId: event(id), userId, name: userId });
    const created = await Promise.all([claim(1), claim(1)]);
    assert.deepEqual(created, Array(2).fill({ status: 'initialized', amount: 150 }));
    const rewards = await Promise.all([claim(2), claim(3)]);
    assert.deepEqual(rewards.map(result => result.status).sort(), ['awarded', 'cooldown']);
    assert.equal(await balance('robber'), 160);
    const rewarded = await prisma.user.findUniqueOrThrow({ where: { discordId: 'robber' } });
    assert.equal(rewarded.lastMessageRewardAt.getTime(), Number((await user.getUserById({ id: 'robber' })).user.lastMessageDate));

    await prisma.user.createMany({ data: ['victim', 'second-victim', 'third-victim', 'other-robber'].map(discordId => ({
      id: discordId, discordId, cash: 100,
    })) });
    const runRobbery = (id, victimId, robberId = 'robber', guildId = 'fixture-guild') =>
      rob.resolveRobbery({ eventId: event(id), robberId, victimId, guildId });
    // A prefix command and a chat reward can use the same Discord message ID.
    const results = await Promise.all([runRobbery(2, 'victim'), runRobbery(2, 'victim')]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].status, 'resolved');
    assert.equal(await balance('robber'), 180);
    assert.equal(await balance('victim'), 80);
    assert.equal(await prisma.robLog.count(), 1);
    assert.equal((await runRobbery(4, 'second-victim')).status, 'cooldown');
    assert.equal((await runRobbery(5, 'victim', 'other-robber')).status, 'protected');

    await prisma.setting.update({ where: { settingKey: 'robChance' }, data: { settingValue: '0' } });
    await prisma.user.update({ where: { discordId: 'third-victim' }, data: { lastBodyguardAt: new Date() } });
    await assert.rejects(runRobbery(6, 'third-victim', 'other-robber', 'missing-guild'));
    assert.equal(await balance('other-robber'), 100);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { discordId: 'other-robber' } })).lastRobAt, null);
    assert.equal(await prisma.robLog.count(), 1);
    assert.equal(await prisma.economyOperation.count({ where: { eventId: event(6) } }), 0);

    await prisma.setting.update({ where: { settingKey: 'interval' }, data: { settingValue: '0' } });
    await Promise.all([claim(7), claim(8)]);
    assert.equal(await balance('robber'), 200);

    const game = economyGameRouter.createCaller({ prisma });
    const payment = economyPaymentRouter.createCaller({ prisma });
    const starboard = starboardMessageRouter.createCaller({ prisma });
    await prisma.user.createMany({ data: [leaderId, partnerId, victimId].map(discordId => ({
      discordId, id: discordId, cash: 101,
    })) });
    await prisma.guild.create({ data: { id: guildId, name: 'Settlement fixture', ownerDiscordId: leaderId } });
    await prisma.setting.createMany({ data: Object.entries({
      holdupBaseRate: 0.5, holdupAdditionalRate: 0, holdupBaseChance: 0, holdupAdditionalChance: 0,
      holdupCooldown: 60, holdupMaxMembers: 5, heistBailRate: 0.5,
      heistBaseRate: 1, heistAdditionalRate: 0, heistBaseChance: 1, heistAdditionalChance: 0,
      heistCooldown: 0, heistMaxMembers: 5, heistJailTime: 60, heistReducedJailTime: 0,
    }).map(([settingKey, value]) => ({ guildId, settingKey, settingValue: String(value) })) });
    const holdupInput = { eventId: event(24), guildId, leaderId, playerIds: [leaderId, partnerId], victimId };
    const [outcome, replay] = await Promise.all([game.settleHoldup(holdupInput), game.settleHoldup(holdupInput)]);
    assert.deepEqual(outcome, replay);
    assert.equal(outcome.total, 102);
    assert.equal(await balance(leaderId), 50);
    assert.equal(await balance(victimId), 203);
    await assert.rejects(game.settleHoldup({ ...holdupInput, eventId: event(25) }), /cooldown/);
    await prisma.user.update({
      where: { discordId: leaderId }, data: { lastHeistAt: new Date(), jailDurationSeconds: 600 },
    });
    const bail = { guildId, userId: leaderId };
    const releases = await Promise.all([payment.payBail(bail), payment.payBail(bail)]);
    assert.deepEqual(releases, Array(2).fill({ status: 'paid', amount: 25, deliveryId: null }));
    assert.equal(await balance(leaderId), 25);
    assert.equal((await prisma.guild.findUniqueOrThrow({ where: { id: guildId } })).bank, 25);

    const award = { messageId: event(26), channelId: event(27), userId: leaderId, guildId };
    const rewardsForStars = await Promise.all([starboard.award(award), starboard.award(award)]);
    assert.deepEqual(rewardsForStars.map(result => result.status).sort(), ['awarded', 'recorded']);
    assert.equal(await balance(leaderId), 225);

    const item = await prisma.item.create({ data: { name: 'Tracked purchase', buyPrice: 30, stock: 1 } });
    await itemRouter.createCaller({ prisma }).purchase({ guildId, userId: leaderId, itemId: item.id, roleGiven: null });
    const heistInput = { eventId: event(28), guildId, leaderId, playerIds: [leaderId, partnerId] };
    const heist = await game.settleHeist(heistInput);
    assert.equal(heist.total, 55);
    assert.deepEqual(await game.settleHeist(heistInput), heist);
    await user.subtractCash({ id: leaderId, cash: 10, guildId });
    await user.transfer({ eventId: event(30), sourceId: leaderId, recipientId: partnerId, recipientName: 'Partner', amount: 5, guildId });

    await assert.rejects(economyReportRouter.createCaller({ prisma, session: null }).weekly({ guildId }), { code: 'UNAUTHORIZED' });
    const session = { user: { id: leaderId, discordId: leaderId } };
    const report = economyReportRouter.createCaller({ prisma, session });
    const account = await prisma.account.create({ data: {
      userId: leaderId, providerAccountId: leaderId, provider: 'discord', type: 'oauth', access_token: 'member-fixture',
    } });
    await assert.rejects(report.weekly({ guildId }), { code: 'FORBIDDEN' });
    await prisma.account.update({ where: { id: account.id }, data: { access_token: 'administrator-fixture' } });
    const otherGuild = event(29);
    await assert.rejects(report.weekly({ guildId: otherGuild }), { code: 'FORBIDDEN' });
    await user.addCash({ id: partnerId, cash: 300, guildId: otherGuild });
    const weekly = await report.weekly({ guildId });
    assert.equal(weekly.bankBalance, 0);
    assert.equal(weekly.weeks.length, 8);
    assert.ok(weekly.firstRecorded);
    const latest = weekly.weeks.at(-1);
    assert.equal(latest.created, 200n);
    assert.equal(latest.removed, 10n);
    assert.equal(latest.bankIn, 55n);
    assert.equal(latest.bankOut, 55n);
    assert.equal(latest.sources.find(source => source.kind === 'shop_purchase').bankIn, 30n);
    assert.equal(latest.sources.find(source => source.kind === 'heist').bankOut, 55n);
    assert.equal(weekly.weeks[0].recorded, false);

    const monday = new Date(latest.week + 'T00:00:00+08:00');
    await prisma.economyFlow.create({ data: {
      guildId, kind: 'wallet_adjustment', createdAt: new Date(monday.getTime() - 1),
      supplyDelta: 2147483648n, bankDelta: 0n,
    } });
    const withBoundary = await report.weekly({ guildId });
    assert.equal(withBoundary.weeks.at(-2).created, 2147483648n);
    assert.equal(withBoundary.weeks.at(-1).created, 200n);
    assert.equal(withBoundary.weeks.at(-2).partial, true);

    await prisma.guild.create({ data: { id: 'second-guild', name: 'Second', ownerDiscordId: 'fixture-discord' } });
    const register = (guildId, id) => prisma.tempChannel.upsert({
      where: { guildId_ownerDiscordId: { guildId, ownerDiscordId: 'owner' } },
      update: { ownerDiscordId: 'owner' },
      create: { guildId, ownerDiscordId: 'owner', id },
    });
    const channels = await Promise.all([register('fixture-guild', 'channel-a'), register('fixture-guild', 'channel-b')]);
    assert.equal(channels[0].id, channels[1].id);
    await register('second-guild', 'channel-c');
    assert.equal(await prisma.tempChannel.count(), 2);
    await prisma.guild.delete({ where: { id: 'second-guild' } });
    assert.equal(await prisma.tempChannel.count(), 1);

    await prisma.$executeRaw`
      INSERT INTO "RobLog" ("robberId", "victimId", timestamp, success)
      SELECT 'r'||g%1200, 'v'||g%1200, now() - g*interval '1 second', g%3<>0
      FROM generate_series(1, 24000) g
    `;
    await prisma.$executeRaw`
      INSERT INTO "HoldupLog" ("leaderId", "victimId", participants, timestamp, success)
      SELECT 'r'||g%1200, 'v'||g%1200, jsonb_build_array('r'||g%1200), now() - g*interval '1 second', g%3<>0
      FROM generate_series(1, 24000) g
    `;
    await prisma.$executeRaw`ANALYZE "RobLog"`;
    await prisma.$executeRaw`ANALYZE "HoldupLog"`;
    const start = queries.length;
    await rob.getLastRobbed({ victimId: 'v1' });
    await rob.getLastVictimRobbed({ robberId: 'r1' });
    await holdup.getLastTimeHeldup({ victimId: 'v1' });
    await holdup.getLastHoldup({ suspectId: 'r1' });
    await new Promise(resolve => setImmediate(resolve));
    const reads = queries.slice(start).filter(query => /^SELECT .*FROM "public"\."(?:RobLog|HoldupLog)"/.test(query.query));
    assert.equal(reads.length, 4);
    const indexNames = [
      'RobLog_victimId_success_timestamp_id_idx',
      'RobLog_robberId_success_timestamp_id_idx',
      'HoldupLog_victimId_success_timestamp_id_idx',
      'HoldupLog_participants_idx',
    ];
    for (const [i, { query, params }] of reads.entries()) {
      // PREPARE lets PostgreSQL infer the wire parameter types as Prisma does,
      // including JSONB for the containment lookup.
      const argumentsSql = JSON.parse(params).map(value =>
        "'" + (typeof value === 'string' ? value : JSON.stringify(value)).replaceAll("'", "''") + "'",
      ).join(', ');
      const plan = explain(`
        SET plan_cache_mode = force_generic_plan;
        PREPARE audit_query AS ${query};
        EXPLAIN (FORMAT JSON) EXECUTE audit_query(${argumentsSql});
      `);
      assert.ok(plan.includes(indexNames[i]), plan);
    }
  } finally {
    await prisma.$disconnect();
  }
}

module.exports = { verifySchemaAudit };
