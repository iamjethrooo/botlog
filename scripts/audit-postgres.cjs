// Disposable PostgreSQL only. Never reads application .env files or configured database URLs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const vm = require('node:vm');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';
const tempRoot = fs.realpathSync(os.tmpdir());
const directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-audit-pg-'));
const cluster = path.join(directory, 'cluster');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG') && !['DATABASE_URL', 'SHADOW_DB_URL'].includes(key)));
const run = (name, args, options = {}) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
  { encoding: 'utf8', env, windowsHide: true, timeout: 60000, ...options });

function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'packages/api/src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, URL, AbortSignal,
    process: { env: { GUILD_ID: '323456789012345678', DISCORD_TOKEN: 'synthetic', BOT_API_SECRET: 'synthetic' } },
    globalThis: { fetch: async () => ({ ok: true, json: async () => ({ ready: true }) }) },
    require(id) {
      if (id === 'node:zlib') return require(id);
    if (id === '../trpc') return load('trpc.ts');
    if (id === '../economy') return load('economy.ts');
    if (id === '../gameplayResponse') return load('gameplayResponse.ts');
    if (id === '../dashboardActivity') return load('dashboardActivity.ts');
    if (id === '../guildAccess') return { requireEconomyManager: async () => {}, requireGuildManager: async () => {} };
    if (id === '../memberAccess') return { sessionUser: ctx => ctx.session.user,
      requireCommunityMember: async ctx => ({ userId: ctx.session.user.discordId, guildId: ctx.fixtureGuildId }) };
    if (id === '../guildFeatureHealth') return { fetchGuildChannels: async () => [{ id: '823456789012345678', type: 0 }] };
    if (id === '../discord') return { discordRequest: async url => url.endsWith('/roles') ? [{ id: '823456789012345678' }] : { roles: [] } };
    if (id.startsWith('.')) return load(path.posix.normalize(path.posix.join(path.posix.dirname(file), id + '.ts')));
    if (['@trpc/server', 'superjson', 'zod', '@bbc-bot/node/colorRoles.cjs'].includes(id)) return require(id);
    throw Error('Unexpected fixture dependency: ' + id);
  } });
  return exports;
}

async function main() {
  let started = false, prisma;
  try {
    const socket = net.createServer();
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    run('initdb', ['-D', cluster, '-U', 'audit_fixture', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    // Every fixture connection uses loopback TCP; avoid runner-owned socket directories.
    fs.appendFileSync(path.join(cluster, 'postgresql.conf'), "\nunix_socket_directories = ''\n");
    started = true;
    try {
      run('pg_ctl', ['-D', cluster, '-l', path.join(directory, 'postgres.log'), '-o', '-h 127.0.0.1 -c timezone=UTC -p ' + port, '-w', 'start'], { stdio: 'ignore' });
    } catch (error) {
      const log = path.join(directory, 'postgres.log');
      if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8'));
      throw error;
    }
    const url = 'postgresql://audit_fixture@127.0.0.1:' + port + '/postgres?connection_limit=2';
    fs.cpSync(path.join(root, 'prisma'), path.join(directory, 'prisma'), { recursive: true });
    execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: directory, env: { ...env, DATABASE_URL: url, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' },
      windowsHide: true, timeout: 60000, stdio: 'ignore',
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const sender = '123456789012345678', recipient = '223456789012345678', guildId = '323456789012345678';
    await prisma.user.createMany({ data: [{ discordId: sender, cash: 100 }, { discordId: recipient, cash: 10 }] });
    await prisma.setting.createMany({ data: [{ guildId, settingKey: 'startingCash', settingValue: '1000' },
      { guildId, settingKey: 'dailyReward', settingValue: '25' }] });
    const caller = load('routers/user.ts').userRouter.createCaller({ prisma, session: null, botAuthenticated: true });
    const input = { eventId: '423456789012345678', guildId, sourceId: sender, recipientId: recipient, recipientName: 'Recipient', amount: 20 };
    await Promise.all([caller.transfer(input), caller.transfer(input)]);
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, 80);
    assert.equal((await prisma.user.findUnique({ where: { discordId: recipient } })).cash, 30);
    const transferEntries = await prisma.walletEntry.findMany({ where: { eventId: input.eventId } });
    assert.equal(transferEntries.length, 2);
    assert.equal(transferEntries.reduce((sum, entry) => sum + entry.delta, 0n), 0n);
    assert.ok(transferEntries.every(entry => entry.kind === 'transfer' && entry.guildId === guildId && entry.actorDiscordId === sender));
    await assert.rejects(caller.transfer({ ...input, amount: 21 }), { code: 'CONFLICT' });
    const daily = { eventId: '523456789012345678', guildId, userId: sender, name: 'Sender' };
    await Promise.all([caller.claimDaily(daily), caller.claimDaily({ ...daily, eventId: '623456789012345678' })]);
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, 105);
    assert.equal(await prisma.walletEntry.count({ where: { userDiscordId: sender, kind: 'daily_reward' } }), 1);
    const count = await prisma.walletEntry.count();
    await assert.rejects(prisma.$transaction(async tx => {
      await tx.user.update({ where: { discordId: sender }, data: { cash: { increment: 99 } } });
      throw Error('Fixture rollback');
    }));
    assert.equal(await prisma.walletEntry.count(), count);
    await prisma.user.update({ where: { discordId: sender }, data: { cash: { increment: 7 } } });
    const direct = await prisma.walletEntry.findFirst({ where: { userDiscordId: sender }, orderBy: { id: 'desc' } });
    assert.equal(direct.kind, 'wallet_update'); assert.equal(direct.delta, 7n); assert.equal(direct.eventId, null);
    const staff = { eventId: '723456789012345678', guildId, actorId: sender, id: recipient, name: 'Recipient', cash: -5 };
    await caller.adjustWallet(staff); await caller.adjustWallet(staff);
    assert.equal((await prisma.user.findUnique({ where: { discordId: recipient } })).cash, 25);
    const entries = await prisma.walletEntry.findMany({ where: { userDiscordId: sender }, orderBy: { id: 'asc' } });
    assert.equal(entries.reduce((sum, entry) => sum + entry.delta, 0n), 112n);
    const missing = '823456789012345678';
    const skipped = await caller.adjustWallet({ ...staff, id: missing, initialize: false });
    assert.equal(skipped.skipped, true);
    assert.equal(await prisma.user.findUnique({ where: { discordId: missing } }), null);
    const session = { user: { id: 'synthetic-manager', discordId: sender, name: 'Manager' } };
    const context = { prisma, session, botAuthenticated: true, fixtureGuildId: guildId };
    const shop = load('routers/item.ts').itemRouter.createCaller(context);
    const settings = load('routers/economyReport.ts').economyReportRouter.createCaller(context);
    const giveaways = load('routers/giveaway.ts').giveawayRouter.createCaller(context);
    const inventory = load('routers/inventory.ts').inventoryRouter.createCaller(context);
    const itemDraft = { guildId, name: 'Fake ID', description: 'Original', emoji: '', buyPrice: 1, stock: 2,
      stackable: true, consumable: true, percentage: false, roleGiven: '' };
    const item = await shop.save(itemDraft);
    await shop.save({ ...itemDraft, id: item.id, name: 'Renamed ID' });
    assert.equal((await prisma.item.findUnique({ where: { id: item.id } })).systemKey, 'FAKE_ID');
    await prisma.item.createMany({ data: Array.from({ length: 30 }, (_, index) => ({ name: 'Item ' + index, buyPrice: index + 2 })) });
    const catalog = await shop.catalog({ guildId });
    assert.equal(catalog.items.length, 25); assert.ok(catalog.nextCursor);
    assert.equal((await shop.catalog({ guildId, cursor: catalog.nextCursor })).items.length, 6);
    assert.equal((await shop.search({ prefix: 'Item' })).length, 25);
    assert.equal((await shop.findForPurchase({ nameOrNumber: 'rEnAmEd Id' })).item.id, item.id);
    assert.equal((await shop.findForPurchase({ nameOrNumber: '1' })).item.id, item.id);
    assert.equal((await shop.page({ page: 7 })).items.length, 3);
    const allItems = await prisma.item.findMany();
    await prisma.inventory.createMany({ data: allItems.map(entry => ({ userDiscordId: sender, itemId: entry.id, amount: 1 })) });
    assert.equal((await inventory.getPageByUserId({ userId: sender, page: 0 })).inventory.length, 10);
    const leaderboard = await caller.getGuildLeaderboardPage({ memberIds: [sender, recipient], userId: recipient, limit: 1 });
    assert.equal(leaderboard.entries.length, 1); assert.equal(leaderboard.entries[0].hasFakeId, true);
    assert.equal(leaderboard.userRank, 2); assert.equal(leaderboard.hasMore, true);
    assert.equal(leaderboard.totalEntries, 2);
    const lastPage = await caller.getGuildLeaderboardPage({ memberIds: [sender, recipient], userId: recipient, page: 1, limit: 1 });
    assert.equal(lastPage.entries[0].rank, 2); assert.equal(lastPage.totalEntries, 2); assert.equal(lastPage.hasMore, false);
    const emptyPage = await caller.getGuildLeaderboardPage({ memberIds: [], userId: recipient });
    assert.equal(emptyPage.totalEntries, 0); assert.equal(emptyPage.entries.length, 0);
    assert.equal((await caller.getGuildLeaderboardPage({ memberIds: [sender], userId: sender })).userRank, null);
    await settings.saveSettings({ guildId, dailyReward: 50 });
    assert.equal((await settings.settings({ guildId })).dailyReward, 50);
    const history = await settings.history({ guildId, userId: sender, limit: 2 });
    assert.equal(history.entries.length, 2); assert.ok(history.nextCursor);
    assert.ok((await settings.history({ guildId, userId: sender, cursor: history.nextCursor })).entries.every(entry => entry.id < BigInt(history.nextCursor)));
    const queued = { guildId, requestId: '00000000-0000-4000-8000-000000000001', channelId: missing,
      prize: 'Fixture', endsAt: new Date(Date.now() + 600000), entryFee: 0, numOfWinners: 1, maxEntriesPerUser: 1 };
    await giveaways.queueCreate(queued); await giveaways.queueCreate(queued);
    assert.equal(await prisma.giveawayRequest.count(), 1);
    await assert.rejects(giveaways.queueCreate({ ...queued, prize: 'Changed' }), { code: 'CONFLICT' });
    assert.equal(await prisma.dashboardActivity.count({ where: { kind: 'GIVEAWAY_CHANGE' } }), 1);
    assert.equal(await prisma.dashboardActivity.count({ where: { kind: 'ITEM_CHANGE' } }), 2);
    await prisma.guild.create({ data: { id: guildId, ownerDiscordId: sender, name: 'Synthetic community', bank: 0 } });
    const community = load('routers/community.ts').communityRouter.createCaller(context);
    const schedules = load('routers/schedule.ts').scheduleRouter.createCaller(context);
    const recoveries = load('routers/recovery.ts').recoveryRouter.createCaller(context);
    const payments = load('routers/economyPayment.ts').economyPaymentRouter.createCaller(context);
    const yesterday = new Date(Date.parse(load('economy.ts').dailyRewardWindow().day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    await community.savePolicy({ guildId, streakEnabled: true, streakBonus: 10, streakLimit: 7, dailyRewardCap: 55 });
    await prisma.dailyStreak.create({ data: { userDiscordId: recipient, lastDay: yesterday, days: 2 } });
    const recipientCaller = load('routers/user.ts').userRouter.createCaller(context);
    const dailyBonus = await recipientCaller.claimDaily({ eventId: '923456789012345678', guildId, userId: recipient, name: 'Recipient' });
    assert.equal(dailyBonus.amount, 55); assert.equal(dailyBonus.streakDays, 3);
    assert.equal((await prisma.user.findUnique({ where: { discordId: recipient } })).cash, 80);
    const goal = await community.createGoal({ guildId, requestId: '00000000-0000-4000-8000-000000000010', title: 'Test goal', description: '', target: 10 });
    const contribution = { id: goal.id, requestId: '00000000-0000-4000-8000-000000000011', amount: 6 };
    const senderBefore = (await prisma.user.findUnique({ where: { discordId: sender } })).cash;
    await Promise.all([community.contribute(contribution), community.contribute(contribution)]);
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, senderBefore - 6);
    assert.equal((await prisma.guild.findUnique({ where: { id: guildId } })).bank, 6);
    assert.equal((await prisma.communityGoal.findUnique({ where: { id: goal.id } })).contributed, 6);
    await assert.rejects(community.contribute({ ...contribution, amount: 7 }), { code: 'CONFLICT' });
    await assert.rejects(community.contribute({ ...contribution, requestId: '00000000-0000-4000-8000-000000000012', amount: 5 }), { code: 'BAD_REQUEST' });
    const correction = { guildId, userId: sender, requestId: '00000000-0000-4000-8000-000000000013', amount: 3, expectedBalance: senderBefore - 6, reason: 'Synthetic verified correction' };
    await recoveries.correctBalance(correction); await recoveries.correctBalance(correction);
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, senderBefore - 3);
    await assert.rejects(recoveries.correctBalance({ ...correction, requestId: '00000000-0000-4000-8000-000000000014' }), { code: 'CONFLICT' });
    const correctionEntry = await prisma.walletEntry.findFirst({ where: { eventId: correction.requestId } });
    assert.equal(correctionEntry.kind, 'manual_correction'); assert.equal(correctionEntry.actorDiscordId, sender);
    const schedule = await schedules.saveReminder({ requestId: '00000000-0000-4000-8000-000000000020', title: 'Fixture reminder', content: 'Test',
      timeZone: 'Asia/Manila', nextAt: new Date(Date.now() + 60000), repeatMinutes: 60, enabled: true });
    await prisma.scheduledPost.update({ where: { id: schedule.id }, data: { nextAt: new Date(Date.now() - 10 * 3600000) } });
    await Promise.all([schedules.prepareDue(), schedules.prepareDue()]);
    assert.equal(await prisma.scheduledDelivery.count({ where: { scheduleId: schedule.id } }), 1);
    assert.ok((await prisma.scheduledPost.findUnique({ where: { id: schedule.id } })).nextAt.getTime() > Date.now());
    await schedules.cancel({ id: schedule.id });
    assert.equal((await prisma.scheduledDelivery.findFirst({ where: { scheduleId: schedule.id } })).status, 'CANCELLED');
    const queue = Array.from({ length: 21 }, (_, index) => ({ id: 'queue-' + String(index).padStart(2, '0'),
      scheduleId: schedule.id, occurrenceAt: new Date(index), updatedAt: new Date(0) }));
    await prisma.scheduledDelivery.createMany({ data: queue });
    const blocked = await schedules.pending();
    assert.equal(blocked.length, 20);
    for (const delivery of blocked) {
      await schedules.progress({ id: delivery.id, status: 'PENDING', error: 'Temporary destination lookup failure' });
    }
    assert.deepEqual((await schedules.pending()).map(row => row.id), ['queue-20']);
    await prisma.scheduledDelivery.updateMany({ where: { id: { in: blocked.map(row => row.id) } }, data: { updatedAt: new Date(Date.now() - 31000) } });
    assert.equal((await schedules.pending()).length, 20, 'failed lookups become eligible after the retry delay');
    await schedules.cancel({ id: schedule.id });
    await schedules.progress({ id: 'queue-00', status: 'PENDING', error: 'Late lookup failure' });
    assert.equal((await prisma.scheduledDelivery.findUnique({ where: { id: 'queue-00' } })).status, 'CANCELLED');
    await prisma.scheduledDelivery.update({ where: { id: 'queue-01' }, data: { status: 'SENT' } });
    await schedules.progress({ id: 'queue-01', status: 'UNCERTAIN', error: 'Confirmation response lost' });
    assert.equal((await prisma.scheduledDelivery.findUnique({ where: { id: 'queue-01' } })).status, 'SENT');

    const listPosts = Array.from({ length: 131 }, (_, index) => ({ id: 'list-post-' + String(index).padStart(3, '0'),
      ownerDiscordId: sender, kind: 'REMINDER', title: 'List fixture', content: 'Synthetic', nextAt: new Date(Date.now() + 60000),
      enabled: index < 30, createdAt: new Date(index < 30 ? 0 : 1) }));
    await prisma.scheduledPost.createMany({ data: [...listPosts,
      { ...listPosts[0], id: 'other-owner-post', ownerDiscordId: recipient },
      { ...listPosts[0], id: 'announcement-post', kind: 'ANNOUNCEMENT', guildId, channelId: missing },
    ] });
    const activePosts = await schedules.list({});
    const morePosts = await schedules.list({ cursor: activePosts.nextCursor });
    assert.equal(activePosts.posts.length, 25);
    assert.equal(morePosts.posts.length, 5);
    assert.equal(new Set([...activePosts.posts, ...morePosts.posts].map(row => row.id)).size, 30);
    assert.equal((await schedules.list({ guildId })).posts[0].id, 'announcement-post');
    const historicalPosts = [];
    let historyCursor;
    do {
      const page = await schedules.list({ view: 'history', cursor: historyCursor });
      historicalPosts.push(...page.posts);
      historyCursor = page.nextCursor;
    } while (historyCursor);
    assert.ok(listPosts.filter(post => !post.enabled).every(post => historicalPosts.some(row => row.id === post.id)));
    assert.equal(new Set(historicalPosts.map(row => row.id)).size, historicalPosts.length);

    const listGoals = Array.from({ length: 83 }, (_, index) => ({ id: 'list-goal-' + String(index).padStart(2, '0'),
      guildId, title: 'List goal', description: 'Synthetic', target: 100, createdAt: new Date(index < 28 ? 0 : 1),
      enabled: index < 28 || index % 2 === 0, achievedAt: index >= 28 && index % 2 === 0 ? new Date(1) : null }));
    await prisma.communityGoal.createMany({ data: [...listGoals, { ...listGoals[0], id: 'other-server-goal', guildId: missing }] });
    for (const scope of [{}, { guildId }]) {
      const visibleGoals = [];
      let goalCursor;
      do {
        const page = await community.listGoals({ ...scope, cursor: goalCursor });
        visibleGoals.push(...page.goals);
        goalCursor = page.nextCursor;
      } while (goalCursor);
      assert.ok(listGoals.slice(0, 28).every(goal => visibleGoals.some(row => row.id === goal.id)));
      assert.ok(visibleGoals.every(goal => goal.guildId === guildId && goal.enabled && !goal.achievedAt));
      assert.equal(new Set(visibleGoals.map(row => row.id)).size, visibleGoals.length);
      const history = await community.listGoals({ ...scope, view: 'history' });
      assert.equal(history.goals.length, 25);
      assert.ok(history.goals.every(goal => !goal.enabled || goal.achievedAt));
    }
    console.log('PASS: scheduled lookup backoff/fairness, cancellation and confirmation guards, and scoped active/history pagination verified.');
    const roleItem = await shop.save({ ...itemDraft, name: 'Role reward', roleGiven: missing, buyPrice: 5 });
    const paidRole = await shop.purchase({ userId: sender, guildId, itemId: roleItem.id, roleGiven: missing });
    assert.ok(paidRole.deliveryId);
    assert.equal((await prisma.recoveryAction.findUnique({ where: { id: paidRole.deliveryId } })).amount, 5);
    assert.equal((await shop.purchase({ userId: sender, guildId, itemId: roleItem.id, roleGiven: missing })).buyPrice, 0);
    await recoveries.progress({ id: paidRole.deliveryId, status: 'UNCERTAIN' }); await recoveries.retry({ guildId, id: paidRole.deliveryId });
    assert.equal((await prisma.recoveryAction.findUnique({ where: { id: paidRole.deliveryId } })).status, 'PENDING');
    await prisma.setting.createMany({ data: [{ guildId, settingKey: 'starboardCost', settingValue: '2' }, { guildId, settingKey: 'starboardChannelId', settingValue: missing }] });
    const sourceMessageId = '113456789012345678';
    const post = await payments.prepareStarboard({ guildId, userId: sender, sourceMessageId, sourceChannelId: missing, free: false });
    assert.equal(post.status, 'ready');
    assert.equal((await payments.prepareStarboard({ guildId, userId: sender, sourceMessageId, sourceChannelId: missing, free: false })).status, 'review');
    assert.equal((await payments.beginStarboard({ id: post.id })).claimed, true);
    assert.equal((await payments.beginStarboard({ id: post.id })).claimed, false);
    const beforeRefund = (await prisma.user.findUnique({ where: { discordId: sender } })).cash;
    await payments.refundStarboard({ id: post.id }); await payments.refundStarboard({ id: post.id });
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, beforeRefund + 2);
    const events = load('routers/events.ts').eventsRouter.createCaller(context);
    const quests = load('routers/quests.ts').questsRouter.createCaller(context);
    const memberContext = { ...context, session: { user: { ...session.user, discordId: recipient } } };
    const memberEvents = load('routers/events.ts').eventsRouter.createCaller(memberContext);
    const memberQuests = load('routers/quests.ts').questsRouter.createCaller(memberContext);
    const eventDraft = { guildId, requestId: '10000000-0000-4000-8000-000000000001', title: 'Limited event', description: 'Synthetic',
      startsAt: new Date(Date.now() + 3600000), capacity: 1, channelId: missing, reminderMinutes: 60 };
    const event = await events.create(eventDraft);
    assert.equal((await events.create(eventDraft)).id, event.id);
    assert.ok(event.announcementId);
    const reservations = await Promise.allSettled([events.rsvp({ id: event.id, response: 'GOING' }), memberEvents.rsvp({ id: event.id, response: 'GOING' })]);
    assert.equal(reservations.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await prisma.eventRsvp.count({ where: { eventId: event.id, response: 'GOING' } }), 1);
    await events.cancel({ guildId, id: event.id });
    assert.equal((await prisma.scheduledPost.findUnique({ where: { id: event.announcementId } })).enabled, false);
    await assert.rejects(memberEvents.rsvp({ id: event.id, response: 'GOING' }), { code: 'BAD_REQUEST' });

    const attendanceEvent = await events.create({ ...eventDraft, requestId: '10000000-0000-4000-8000-000000000002', capacity: 0, channelId: null });
    await events.rsvp({ id: attendanceEvent.id, response: 'GOING', remindMe: true });
    await events.rsvp({ id: attendanceEvent.id, response: 'GOING', remindMe: true });
    const personalEventReminder = `event-rsvp:${attendanceEvent.id}:${sender}`;
    assert.equal(await prisma.scheduledPost.count({ where: { id: personalEventReminder } }), 1);
    await events.rsvp({ id: attendanceEvent.id, response: 'CANCELLED' });
    assert.equal((await prisma.scheduledPost.findUnique({ where: { id: personalEventReminder } })).enabled, false);
    await events.rsvp({ id: attendanceEvent.id, response: 'GOING', remindMe: true });
    assert.equal((await prisma.scheduledPost.findUnique({ where: { id: personalEventReminder } })).enabled, true);
    await memberEvents.rsvp({ id: attendanceEvent.id, response: 'GOING' });
    const questDraft = { guildId, requestId: '10000000-0000-4000-8000-000000000003', title: 'Attend once', description: 'Synthetic',
      metric: 'EVENT_ATTENDANCE', target: 1, reward: 5, maxClaims: 1, endsAt: null };
    const quest = await quests.create(questDraft);
    await prisma.quest.update({ where: { id: quest.id }, data: { startsAt: new Date(Date.now() - 1000) } });
    await prisma.communityEvent.update({ where: { id: attendanceEvent.id }, data: { startsAt: new Date(Date.now() - 1000) } });
    await events.attendance({ guildId, id: attendanceEvent.id, userId: sender, attended: true });
    await events.attendance({ guildId, id: attendanceEvent.id, userId: recipient, attended: true });
    assert.equal((await quests.list({})).quests.find(row => row.id === quest.id).progress, 1);
    const balanceBeforeClaims = (await prisma.user.aggregate({ _sum: { cash: true } }))._sum.cash;
    const claims = await Promise.allSettled([quests.claim({ id: quest.id }), memberQuests.claim({ id: quest.id })]);
    assert.equal(claims.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await prisma.questClaim.count({ where: { questId: quest.id } }), 1);
    assert.equal((await prisma.user.aggregate({ _sum: { cash: true } }))._sum.cash, balanceBeforeClaims + 5);
    const winningCaller = claims[0].status === 'fulfilled' ? quests : memberQuests;
    await winningCaller.claim({ id: quest.id });
    assert.equal((await prisma.user.aggregate({ _sum: { cash: true } }))._sum.cash, balanceBeforeClaims + 5);
    const overflowQuest = await quests.create({ ...questDraft, requestId: '10000000-0000-4000-8000-000000000004', reward: 2147483647 });
    await prisma.quest.update({ where: { id: overflowQuest.id }, data: { startsAt: new Date(Date.now() - 1000) } });
    await assert.rejects(quests.claim({ id: overflowQuest.id }));
    assert.equal(await prisma.questClaim.count({ where: { questId: overflowQuest.id } }), 0, 'failed reward must roll back the achievement');

    await prisma.setting.upsert({ where: { settingKey: 'roleIdInmate' }, create: { guildId, settingKey: 'roleIdInmate', settingValue: missing }, update: { settingValue: missing } });
    const memberApi = load('routers/member.ts').memberRouter.createCaller(memberContext);
    const webItem = await prisma.item.create({ data: { name: 'Web apple', buyPrice: 3, stock: 2, stackable: true } });
    const webPurchase = { requestId: '10000000-0000-4000-8000-000000000005', itemId: webItem.id, expectedPrice: 3, userId: sender };
    const memberCash = (await prisma.user.findUnique({ where: { discordId: recipient } })).cash;
    const otherCash = (await prisma.user.findUnique({ where: { discordId: sender } })).cash;
    await memberApi.buy(webPurchase);
    await prisma.item.update({ where: { id: webItem.id }, data: { buyPrice: 7 } });
    await memberApi.buy(webPurchase);
    assert.equal((await prisma.user.findUnique({ where: { discordId: recipient } })).cash, memberCash - 3);
    assert.equal((await prisma.user.findUnique({ where: { discordId: sender } })).cash, otherCash);
    assert.equal(await prisma.itemPurchase.count({ where: { itemId: webItem.id } }), 1);
    assert.equal((await prisma.item.findUnique({ where: { id: webItem.id } })).stock, 1);
    await assert.rejects(load('routers/member.ts').memberRouter.createCaller(context).buy(webPurchase), { code: 'CONFLICT' });
    const dailyMember = '923456789012345678';
    await prisma.user.create({ data: { discordId: dailyMember } });
    const newMember = load('routers/member.ts').memberRouter.createCaller({ ...context, session: { user: { ...session.user, discordId: dailyMember } } });
    const claimed = await newMember.claimDaily({ requestId: '10000000-0000-4000-8000-000000000006' });
    assert.equal(claimed.status, 'claimed');
    assert.equal((await newMember.claimDaily({ requestId: '10000000-0000-4000-8000-000000000007' })).status, 'already_claimed');

    for (const [key, value] of Object.entries({ heistBaseRate: 1, heistAdditionalRate: 0, heistBaseChance: 0, heistAdditionalChance: 0,
      heistCooldown: 0, heistMaxMembers: 10, heistJailTime: 60, heistReducedJailTime: 0, heistBailRate: 0 }))
      await prisma.setting.upsert({ where: { settingKey: key }, create: { guildId, settingKey: key, settingValue: String(value) }, update: { settingValue: String(value) } });
    const gameApi = load('routers/economyGame.ts').economyGameRouter.createCaller(context);
    const heist = { eventId: '1234567890123456780', guildId, leaderId: sender, playerIds: [sender, recipient] };
    await gameApi.settleHeist(heist); await gameApi.settleHeist(heist);
    const jailId = 'jail:' + heist.eventId + ':' + sender;
    assert.equal(await prisma.recoveryAction.count({ where: { kind: 'JAIL_ROLE' } }), 2);
    assert.equal(await recoveries.jailEligible({ id: jailId }), true);
    assert.deepEqual(await recoveries.jailRoles({ guildId, roleIds: [missing] }), [missing]);
    await payments.payBail({ guildId, userId: sender });
    assert.equal(await recoveries.jailEligible({ id: jailId }), false, 'bail must invalidate a queued jail assignment');

    const ruleApi = load('routers/rules.ts').rulesRouter.createCaller(context);
    await ruleApi.save({ guildId, restrictCommands: true, commandChannelIds: [missing], rewardExcludedChannelIds: [missing], mediaOnlyChannelIds: [], mediaDiscussionChannelId: null });
    assert.equal((await ruleApi.forBot({ guildId })).restrictCommands, true);
    const operations = load('routers/operations.ts').operationsRouter.createCaller(context);
    await operations.heartbeat({ guildId, name: 'schedules', phase: 'start' });
    await operations.heartbeat({ guildId, name: 'schedules', phase: 'success' });
    assert.equal((await operations.queueHealth({ guildId })).workers[0].running, false);
    await prisma.scheduledDelivery.create({ data: { id: 'attention-delivery', scheduleId: 'announcement-post', occurrenceAt: new Date(), status: 'FAILED' } });
    const attention = load('routers/attention.ts').attentionRouter.createCaller(context);
    assert.ok((await attention.list({ guildId, source: 'schedules' })).items.some(row => row.id === 'attention-delivery'));
    await attention.review({ guildId, source: 'schedules', id: 'attention-delivery', note: 'Inspected synthetic channel' });
    assert.equal((await prisma.scheduledDelivery.findUnique({ where: { id: 'attention-delivery' } })).status, 'FAILED');
    await attention.close({ guildId, source: 'schedules', id: 'attention-delivery', note: 'Verified no message was sent; replacement arranged' });
    assert.equal((await prisma.scheduledDelivery.findUnique({ where: { id: 'attention-delivery' } })).status, 'RESOLVED');
    await assert.rejects(attention.close({ guildId, source: 'schedules', id: 'attention-delivery', note: 'Late duplicate close' }), { code: 'CONFLICT' });
    const insights = await settings.insights({ guildId });
    assert.ok(insights.purchases.some(row => row.itemId === webItem.id));
    assert.ok(insights.distribution.wallets > 0);
    assert.equal(await prisma.staffGrant.count(), 0, 'migration must not grant any staff access');
    console.log('PASS: event capacity/cancellation, quest budgets/replay/rollback, member-only purchase/daily actions, durable jail recovery, rules, worker monitoring, attention reviews and purchase analytics verified.');
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const mode = await tx.$queryRaw`SELECT current_setting('transaction_read_only') AS mode`;
      assert.equal(mode[0].mode, 'on');
      const readiness = await require('./legacy-date-readiness.cjs').auditLegacyDates(tx);
      assert.equal(readiness.phase, 'retired');
    }, { isolationLevel: 'RepeatableRead' });
    console.log('PASS: streak caps; concurrent goal contribution replay and rollback; logged correction replay; overdue schedule deduplication/cancellation; durable role recovery; one-time starboard refund; and legacy-date checks in a read-only transaction verified.');
    console.log('PASS: catalog, inventory, leaderboard and wallet-history paging; special-item identity; settings audit and giveaway queue replay verified. Manager authorization is covered separately by api-access.test.cjs.');
    console.log('PASS: all migrations applied on disposable PostgreSQL; transfer/daily/staff replay protection, wallet history, rollback, and transaction-context isolation verified.');
    await require('./database-audit-fixture.cjs').verifyDatabaseAudit({ prisma, load,
      sql: statement => run('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(port), '-U', 'audit_fixture',
        '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement]),
    });
    run('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'audit_fixture', 'game_fixture']);
    const gameUrl = url.replace('/postgres?', '/game_fixture?');
    execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: directory, env: { ...env, DATABASE_URL: gameUrl, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' },
      windowsHide: true, timeout: 60000, stdio: 'ignore',
    });
    run('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(port), '-U', 'audit_fixture', '-d', 'game_fixture',
      '-v', 'ON_ERROR_STOP=1', '-c', require('../docker/database-grants.cjs').restoreGrantsSql], { stdio: 'ignore' });
    const gameDatabase = new PrismaClient({ datasources: { db: { url: gameUrl } } });
    try { await require('./game-integration-postgres.cjs').verifyGameIntegration({ prisma: gameDatabase, load }); }
    finally { await gameDatabase.$disconnect(); }
    run('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'audit_fixture', 'wrapped_fixture']);
    const wrappedUrl = url.replace('/postgres?', '/wrapped_fixture?');
    execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: directory, env: { ...env, DATABASE_URL: wrappedUrl, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' },
      windowsHide: true, timeout: 60000, stdio: 'ignore',
    });
    const wrapped = new PrismaClient({ datasources: { db: { url: wrappedUrl } } });
    const connection = ['-h', '127.0.0.1', '-p', String(port), '-U', 'audit_fixture'];
    run('createdb', [...connection, '-T', 'wrapped_fixture', 'reconciliation_empty']);
    const empty = new PrismaClient({ datasources: { db: { url: wrappedUrl.replace('/wrapped_fixture?', '/reconciliation_empty?') } } });
    try {
      const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');
      assert.equal((await captureWalletBaseline(empty)).capture.walletCount, '0');
      const report = await checkWalletBalances(empty);
      assert.equal(report.healthy, true); assert.equal(report.checkedWallets, '0');
      await empty.user.create({ data: { discordId: '923456789012345699', cash: 15 } });
      assert.equal((await checkWalletBalances(empty)).healthy, true);
      assert.equal(await empty.walletBaseline.count(), 0, 'A new identity does not extend an empty sealed baseline');
      console.log('PASS: Explicit empty baseline and a later new wallet reconcile without adding anchors.');
    } finally { await empty.$disconnect(); }
    const targetFile = path.join(directory, 'reconciliation-target.txt');
    fs.writeFileSync(targetFile, wrappedUrl, { mode: 0o600 });
    try {
      const fixture = { prisma: wrapped, load,
        cli: args => {
          const options = { env, encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: 'pipe' };
          try {
            return { status: 0, stdout: execFileSync(process.execPath,
              [path.join(root, 'scripts/reconciliation.cjs'), ...args, '--database-url-file=' + targetFile], options) };
          } catch (error) {
            if (typeof error.status !== 'number') throw error;
            return { status: error.status, stdout: error.stdout, stderr: error.stderr };
          }
        },
        sql: statement => run('psql', ['-X', '-w', ...connection, '-d', 'wrapped_fixture', '-v', 'ON_ERROR_STOP=1', '-c', statement]),
        restore: async (check, target = 'wrapped_restore') => {
          assert.ok(['wrapped_restore', 'reconciliation_restore'].includes(target));
          const dump = path.join(directory, target + '.dump');
          run('pg_dump', [...connection, '-d', 'wrapped_fixture', '-Fc', '--no-owner', '--no-acl', '-f', dump]);
          run('createdb', [...connection, target]);
          run('pg_restore', [...connection, '-d', target, '--no-owner', '--no-acl', dump], { stdio: 'ignore' });
          const restored = new PrismaClient({ datasources: { db: { url: wrappedUrl.replace('/wrapped_fixture?', '/' + target + '?') } } });
          try { await check(restored); } finally { await restored.$disconnect(); }
        },
      };
      await require('./wrapped-postgres-fixture.cjs').verifyWrapped(fixture);
      await require('./reconciliation-postgres-fixture.cjs').verifyReconciliation(fixture);
    } catch (error) {
      if (error.code === 'ERR_ASSERTION') console.error(error.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 2).join('\n'));
      throw error;
    } finally { await wrapped.$disconnect(); }
  } finally {
    if (prisma) await prisma.$disconnect();
    if (started && fs.existsSync(path.join(cluster, 'postmaster.pid'))) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    const resolved = fs.realpathSync(directory);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.equal(resolved, directory);
    fs.chmodSync(resolved, 0o700);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
