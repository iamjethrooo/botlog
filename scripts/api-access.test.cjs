// Actual API routers and authentication middleware, with synthetic storage and Discord.
// No environment files, application entrypoints, database engines, or network are loaded.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..', 'packages', 'api', 'src');
const userId = '123456789012345678';
const guildId = '223456789012345678';
const session = { user: { id: 'internal-user', discordId: userId } };
const plain = value => JSON.parse(JSON.stringify(value));

function listPage(rows, query) {
  const sorted = [...rows].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const boundary = query.where.AND?.[0]?.OR;
  const after = boundary ? sorted.filter(row => row.createdAt < boundary[0].createdAt.lt ||
    (row.createdAt.getTime() === boundary[1].createdAt.getTime() && row.id < boundary[1].id.lt)) : sorted;
  return after.slice(0, query.take);
}

test('active reminders remain visible behind completed history and every history page is reachable', async () => {
  const rows = Array.from({ length: 131 }, (_, index) => ({ id: 'post-' + String(index).padStart(3, '0'),
    createdAt: new Date(index < 30 ? 0 : index), enabled: index < 30 }));
  const f = fixture({ models: { scheduledPost: { findMany: query => {
    assert.equal(query.where.kind, 'REMINDER');
    assert.equal(query.where.ownerDiscordId, userId);
    assert.equal(query.take, 26);
    return listPage(rows.filter(row => row.enabled === query.where.enabled), query);
  } } } });
  const caller = f.caller({ session });
  const first = await caller.schedule.list({ ownerDiscordId: 'someone-else' });
  assert.equal(first.posts.length, 25);
  assert.ok(first.posts.every(row => row.enabled));
  const second = await caller.schedule.list({ cursor: first.nextCursor });
  assert.equal(second.posts.length, 5);
  assert.equal(second.nextCursor, undefined);
  assert.equal(new Set([...first.posts, ...second.posts].map(row => row.id)).size, 30);
  const history = [];
  let cursor;
  do {
    const page = await caller.schedule.list({ view: 'history', cursor });
    history.push(...page.posts);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(history.length, 101);
  assert.equal(new Set(history.map(row => row.id)).size, 101);
  assert.ok(history.every(row => !row.enabled));
  await assert.rejects(f.caller().schedule.list({}), { code: 'UNAUTHORIZED' });
});

test('announcement pages keep the authorized server scope and paginate equal creation times', async () => {
  const rows = Array.from({ length: 27 }, (_, index) => ({ id: 'announcement-' + String(index).padStart(2, '0'), createdAt: new Date(0), enabled: true }));
  const f = fixture({ memberships: [{ id: guildId, owner: true }], models: { scheduledPost: { findMany: query => {
    assert.equal(query.where.guildId, guildId);
    assert.equal(query.where.kind, 'ANNOUNCEMENT');
    assert.equal(query.where.ownerDiscordId, undefined);
    return listPage(rows, query);
  } } } });
  const caller = f.caller({ session });
  const first = await caller.schedule.list({ guildId });
  const second = await caller.schedule.list({ guildId, cursor: first.nextCursor });
  assert.equal(first.posts.length, 25);
  assert.equal(second.posts.length, 2);
  assert.equal(new Set([...first.posts, ...second.posts].map(row => row.id)).size, 27);
});

test('member and manager goal pages separate active goals from paused and completed history', async () => {
  const rows = Array.from({ length: 83 }, (_, index) => ({ id: 'goal-' + String(index).padStart(2, '0'), createdAt: new Date(index),
    enabled: index < 28 || index % 2 === 0, achievedAt: index >= 28 && index % 2 === 0 ? new Date(index) : null }));
  const f = fixture({ memberships: [{ id: guildId, owner: true }], models: { communityGoal: { findMany: query => {
    assert.equal(query.where.guildId, guildId);
    assert.equal(query.take, 26);
    const active = query.where.enabled === true;
    if (active) assert.equal(query.where.achievedAt, null);
    else assert.deepEqual(plain(query.where.OR), [{ enabled: false }, { achievedAt: { not: null } }]);
    return listPage(rows.filter(row => (row.enabled && !row.achievedAt) === active), query);
  } } } });
  const caller = f.caller({ session });
  for (const scope of [{}, { guildId }]) {
    const first = await caller.community.listGoals(scope);
    const second = await caller.community.listGoals({ ...scope, cursor: first.nextCursor });
    assert.equal(first.goals.length, 25);
    assert.equal(second.goals.length, 3);
    assert.equal(new Set([...first.goals, ...second.goals].map(row => row.id)).size, 28);
    const history = [];
    let cursor;
    do {
      const page = await caller.community.listGoals({ ...scope, view: 'history', cursor });
      history.push(...page.goals);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(history.length, 55);
    assert.equal(new Set(history.map(row => row.id)).size, 55);
  }
  await assert.rejects(f.caller().community.listGoals({}), { code: 'UNAUTHORIZED' });
  const outsider = fixture({ memberIds: [] });
  await assert.rejects(outsider.caller({ session }).community.listGoals({}), { code: 'FORBIDDEN' });
  assert.ok(outsider.calls.every(call => call[0] === 'discord'));
});

test('late schedule progress cannot revive a cancellation or overwrite a confirmed send', async () => {
  const row = { status: 'CANCELLED' };
  const f = fixture({ models: { scheduledDelivery: { updateMany: ({ where, data }) => {
    if (!where.status.in.includes(row.status)) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  } } } });
  const caller = f.caller({ botAuthenticated: true });
  await caller.schedule.progress({ id: 'delivery', status: 'PENDING', error: 'Temporary lookup failure' });
  assert.equal(row.status, 'CANCELLED');
  row.status = 'SENT';
  await caller.schedule.progress({ id: 'delivery', status: 'UNCERTAIN', error: 'Lost response' });
  assert.equal(row.status, 'SENT');
  row.status = 'SENDING';
  await caller.schedule.progress({ id: 'delivery', status: 'PENDING', error: 'Late lookup' });
  assert.equal(row.status, 'SENDING');
});

function fixture({ memberships = [], models = {}, memberIds = [userId], memberRoles = [] } = {}) {
  const calls = [];
  const cache = new Map();
  const fetch = async (url, options) => {
    calls.push(['discord', url]);
    if (url === 'https://discord.com/api/v10/users/@me/guilds?limit=200') {
      assert.equal(options.headers.Authorization, 'Bearer fixture-oauth');
      return { ok: true, status: 200, json: async () => memberships };
    }
    assert.equal(options.headers.Authorization, 'Bot fixture-bot');
    if (url.startsWith(`https://discord.com/api/v10/guilds/${guildId}/members/`)) {
      const id = url.split('/').at(-1);
      return { ok: memberIds.includes(id), status: memberIds.includes(id) ? 200 : 404, json: async () => ({ user: { id }, roles: memberRoles }) };
    }
    assert.ok([
      `https://discord.com/api/v10/guilds/${guildId}/roles`,
      `https://discord.com/api/v10/guilds/${guildId}/channels`,
    ].includes(url), 'Unexpected Discord resource');
    return { ok: true, status: 200, json: async () => [] };
  };
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const exports = {};
    cache.set(file, exports);
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(source, {
      exports, URL, AbortSignal, console,
      process: { env: { DISCORD_TOKEN: 'fixture-bot', DISCORD_CLIENT_ID: 'fixture-app', GUILD_ID: guildId } },
      globalThis: { fetch },
      require(id) {
        if (id === 'node:zlib') return require(id);
        if (id.startsWith('.')) {
          const resolved = path.resolve(path.dirname(file), id + '.ts');
          assert.ok(resolved.startsWith(root + path.sep), 'Only API source may be loaded');
          return load(resolved);
        }
        if (['@trpc/server', 'superjson', 'zod', 'discord-api-types/v10', 'node:crypto', '@bbc-bot/node/colorRoles.cjs'].includes(id)) return require(id);
        if (id === '@trpc/client') return { getFetch: () => fetch };
        throw Error('Offline fixture forbids import: ' + id);
      },
    }, { filename: file });
    return exports;
  }
  const prisma = new Proxy({}, {
    get(_, model) {
      if (model === '$transaction') return operation => operation(prisma);
      if (model === '$executeRaw') return async () => 1;
      if (model === 'staffGrant' && !models.staffGrant) return { findMany: async () => [] };
      if (model === 'account') return { findUnique: async () => {
        calls.push(['account']);
        return { userId: session.user.id, access_token: 'fixture-oauth' };
      } };
      return new Proxy({}, { get(_, method) { return async args => {
        calls.push([model, method, args]);
        if (!models[model]?.[method]) throw Error('Unexpected database access: ' + String(model) + '.' + String(method));
        return models[model][method](args);
      }; } });
    },
  });
  const { appRouter } = load(path.join(root, 'routers', 'index.ts'));
  const caller = auth => appRouter.createCaller({ prisma, session: null, botAuthenticated: false, ...auth });
  return { caller, calls, appRouter };
}

test('malformed public lists stop with one validation issue before authorization or storage', async () => {
  const f = fixture(), caller = f.caller();
  for (const list of [Array(100000).fill(null), Array(100001).fill('ordinary'), Array(100000)]) {
    await assert.rejects(caller.guild.updateTwitchNotifications({ guildId, notifyList: list }), error =>
      error.code === 'BAD_REQUEST' && error.cause.issues.length === 1);
  }
  for (const permissions of [Array(100).fill(null), Array(101).fill({ id: userId, type: 1, permission: true })]) {
    await assert.rejects(caller.command.editCommandPermissions({ guildId, commandId: userId, type: 'roles', permissions }), error =>
      error.code === 'BAD_REQUEST' && error.cause.issues.length === 1);
  }
  assert.deepEqual(f.calls, []);
  await assert.rejects(caller.guild.updateTwitchNotifications({ guildId, notifyList: [userId] }), { code: 'UNAUTHORIZED' });
});

test('anonymous callers cannot change legacy server settings or temporary-channel records', async () => {
  const f = fixture();
  const caller = f.caller();
  for (const [router, name, input] of [
    ['guild', 'updateVolume', { guildId, volume: 50 }],
    ['guild', 'updateTwitchNotifications', { guildId, notifyList: [] }],
    ['hub', 'createTempChannel', { guildId, ownerId: userId, channelId: '323456789012345678' }],
    ['hub', 'deleteTempChannel', { channelId: '323456789012345678' }],
    ['reminder', 'create', { userId, event: 'private', description: null, repeat: null, timeOffset: 8, scheduledAt: new Date('2027-01-01T00:00:00Z') }],
    ['reminder', 'delete', { userId, event: 'private' }],
    ['user', 'updateTimeOffset', { id: userId, timeOffset: 8 }],
  ]) {
    await assert.rejects(caller[router][name](input), { code: 'UNAUTHORIZED' }, router + '.' + name);
  }
  assert.deepEqual(f.calls, []);
});

test('shared economy and giveaway controls require a manager of the configured server', async () => {
  const otherGuild = '923456789012345678';
  const operations = [
    ['item', 'catalog', { guildId }],
    ['item', 'save', { guildId, name: 'Test', description: '', emoji: '', buyPrice: 1, stock: 2, stackable: true, consumable: true, percentage: false, roleGiven: '' }],
    ['economyReport', 'settings', { guildId }],
    ['economyReport', 'saveSettings', { guildId, dailyReward: 5 }],
    ['economyReport', 'history', { guildId, userId }],
    ['giveaway', 'management', { guildId }],
    ['giveaway', 'participantsPage', { guildId, giveawayId: 'test' }],
    ['giveaway', 'queueCreate', { guildId, requestId: '00000000-0000-4000-8000-000000000001', channelId: userId, prize: 'Test', endsAt: new Date(Date.now() + 600000), entryFee: 0, numOfWinners: 1, maxEntriesPerUser: 1 }],
    ['giveaway', 'requestEnd', { guildId, giveawayId: 'test' }],
    ['giveaway', 'queueReroll', { guildId, giveawayId: 'test', requestId: '00000000-0000-4000-8000-000000000002' }],
  ];
  const f = fixture({ memberships: [{ id: otherGuild, owner: true }] });
  for (const [router, method, input] of operations) {
    for (const auth of [{}, { botAuthenticated: true }]) await assert.rejects(f.caller(auth)[router][method](input), { code: 'UNAUTHORIZED' });
    await assert.rejects(f.caller({ session })[router][method](input), { code: 'FORBIDDEN' });
    await assert.rejects(f.caller({ session })[router][method]({ ...input, guildId: otherGuild }), { code: 'FORBIDDEN' });
  }
  assert.ok(f.calls.every(call => ['account', 'discord'].includes(call[0])), 'No business data may be read or changed');
  const manager = fixture({ memberships: [{ id: guildId, owner: true }], models: {
    item: { findMany: () => [] }, setting: { findUnique: () => null }, walletEntry: { findMany: () => [] },
    giveaway: { findMany: () => [] }, giveawayRequest: { findMany: () => [] },
  } }).caller({ session });
  assert.equal((await manager.economyReport.settings({ guildId })).dailyReward, 0);
  assert.equal((await manager.item.catalog({ guildId })).items.length, 0);
  assert.equal((await manager.economyReport.history({ guildId, userId })).entries.length, 0);
  assert.equal((await manager.giveaway.management({ guildId })).giveaways.length, 0);
});

test('anonymous callers cannot read user records or reminders', async () => {
  const f = fixture();
  const caller = f.caller();
  await assert.rejects(caller.user.getUserById({ id: userId }), { code: 'UNAUTHORIZED' });
  await assert.rejects(caller.reminder.getAll(), { code: 'UNAUTHORIZED' });
  await assert.rejects(caller.reminder.getReminder({ userId, event: 'private' }), { code: 'UNAUTHORIZED' });
  await assert.rejects(caller.reminder.getByUserId({ userId }), { code: 'UNAUTHORIZED' });
  assert.deepEqual(f.calls, []);
});

test('trusted bot retains volume updates and temporary-channel registration', async () => {
  const f = fixture({ models: {
    guild: { update: async ({ data }) => ({ id: guildId, ...data }) },
    tempChannel: { upsert: async ({ create }) => create },
  } });
  const caller = f.caller({ botAuthenticated: true });
  await caller.guild.updateVolume({ guildId, volume: 50 });
  const result = await caller.hub.createTempChannel({ guildId, ownerId: userId, channelId: '323456789012345678' });
  assert.equal(result.tempChannel.ownerId, userId);
  assert.deepEqual(f.calls.map(call => call.slice(0, 2)), [['guild', 'update'], ['tempChannel', 'upsert']]);
});

test('all internal routes reject anonymous and signed-in browser callers before storage or Discord', async () => {
  const f = fixture();
  const internalRouters = new Set([
    'user', 'reminder', 'inventory', 'item', 'setting', 'starboardMessage',
    'giveaway', 'robLog', 'holdupLog', 'economyGame', 'economyPayment', 'colorRole',
  ]);
  const internalGuildRoutes = new Set(['create', 'createViaTwitchNotification', 'delete', 'getAllFromLocal',
    'addToBank', 'subtractFromBank', 'setBankBalance', 'addToThievesBank']);
  const internalHubRoutes = new Set(['getTempChannel', 'getTempChannelById', 'createTempChannel', 'deleteTempChannel']);
  const dashboardRoutes = new Set(['item.catalog', 'item.save', 'giveaway.management', 'giveaway.participantsPage',
    'giveaway.queueCreate', 'giveaway.queueReroll', 'giveaway.requestEnd']);
  const newInternal = new Set(['schedule.prepareDue', 'schedule.pending', 'schedule.begin', 'schedule.progress',
    'rules.forBot', 'operations.heartbeat', 'operations.workerProbe', 'recovery.jailEligible', 'recovery.jailRoles', 'recovery.jailRoleRequired', 'recovery.queueJailRelease',
    'recovery.record', 'recovery.pending', 'recovery.progress', 'recovery.expireAttempts', 'operations.botSettings', 'operations.databaseProbe',
    'hub.transferOwner', 'hub.finishOwnership', 'hub.pendingOwnership']);
  const routes = Object.keys(f.appRouter._def.procedures).filter(route => {
    const [router, name] = route.split('.');
    return (internalRouters.has(router) && !dashboardRoutes.has(route)) || (router === 'guild' && internalGuildRoutes.has(name)) ||
      (router === 'hub' && internalHubRoutes.has(name)) || newInternal.has(route);
  });
  assert.ok(routes.length > 50, 'Expected the complete internal API surface');
  for (const auth of [{}, { session }]) {
    const caller = f.caller(auth);
    for (const route of routes) {
      const [router, name] = route.split('.');
      await assert.rejects(caller[router][name]({}), { code: 'UNAUTHORIZED' }, route);
    }
  }
  assert.deepEqual(f.calls, []);
});

const serverActions = [
  ['guild', 'getGuild', { id: guildId }],
  ['guild', 'updateVolume', { guildId, volume: 50 }],
  ['guild', 'updateTwitchNotifications', { guildId, notifyList: [] }],
  ['guild', 'getRoles', { guildId }],
  ['channel', 'getAll', { guildId }],
  ['command', 'getDisabledCommands', { guildId }],
];

test('server routes reject anonymous callers and users without access to the requested server', async () => {
  for (const memberships of [[], [{ id: guildId, permissions: '0' }], [{ id: 'another-server', permissions: '8' }]]) {
    const f = fixture({ memberships });
    for (const [router, name, input] of serverActions) {
      await assert.rejects(f.caller()[router][name](input), { code: 'UNAUTHORIZED' }, router + '.' + name);
      await assert.rejects(f.caller({ session })[router][name](input), { code: 'FORBIDDEN' }, router + '.' + name);
    }
    assert.ok(f.calls.every(call => ['account', 'discord'].includes(call[0])), 'No application data may be accessed');
    assert.ok(f.calls.filter(call => call[0] === 'discord').every(call => call[1].includes('/users/@me/guilds?')));
  }
});

test('server owners, administrators and the trusted bot retain access to shared server routes', async () => {
  for (const auth of ['owner', 'administrator', 'bot']) {
    const f = fixture({
      memberships: [{ id: guildId, owner: auth === 'owner', permissions: auth === 'administrator' ? '8' : '0' }],
      models: { guild: {
        findUnique: async () => ({ id: guildId, ownerDiscordId: userId, disabledCommands: [] }),
        update: async ({ data }) => ({ id: guildId, ...data }),
      } },
    });
    const caller = f.caller(auth === 'bot' ? { botAuthenticated: true } : { session });
    for (const [router, name, input] of serverActions) await caller[router][name](input);
    assert.equal(f.calls.filter(call => call[0] === 'guild').length, 4);
    assert.equal(f.calls.filter(call => call[0] === 'account').length, auth === 'bot' ? 0 : serverActions.length);
  }
});

test('bot user lookups select gameplay fields and exclude login and personal profile fields', async () => {
  const f = fixture({ models: { user: { findUnique: async ({ where, select }) => {
    assert.deepEqual(plain(where), { discordId: userId });
    for (const field of ['id', 'email', 'emailVerified', 'image', 'birthday', 'accounts', 'sessions']) {
      assert.equal(select[field], undefined, field + ' must not be fetched');
    }
    for (const field of ['discordId', 'name', 'cash', 'timeOffset', 'failedRobAttempts',
      'lastRobAt', 'lastHeistAt', 'lastCoinFlipAt', 'lastBodyguardAt', 'jailDurationSeconds']) {
      assert.equal(select[field], true, field + ' is needed by existing bot commands');
    }
    for (const field of ['lastMessageDate', 'lastRobDate', 'lastHeistDate', 'lastCoinFlipDate', 'lastBodyguardDate', 'jailTime']) assert.equal(select[field], undefined);
    return { discordId: userId, name: 'Player', cash: 100, lastRobAt: null };
  } } } });
  const result = await f.caller({ botAuthenticated: true }).user.getUserById({ id: userId });
  assert.equal(result.user.lastRobDate, '0');
  assert.equal(result.user.cash, 100);
  assert.equal(result.user.email, undefined);
});

test('reminder reads retain owner references without fetching the owner login record', async () => {
  const f = fixture({ models: { reminder: { findFirst: async ({ where, include }) => {
    assert.deepEqual(plain(where), { userDiscordId: userId, event: 'private' });
    assert.deepEqual(plain(include), { user: { select: { discordId: true, timeOffset: true } } });
    return { userDiscordId: userId, event: 'private', user: { discordId: userId, timeOffset: 8 } };
  } } } });
  const result = await f.caller({ botAuthenticated: true }).reminder.getReminder({ userId, event: 'private' });
  assert.equal(result.reminder.userId, userId);
});

test('trusted bot can create and delete reminders; browser sessions cannot impersonate another owner', async () => {
  const f = fixture({ models: { reminder: {
    create: async ({ data }) => ({ id: 1, ...data, userDiscordId: userId }),
    deleteMany: async ({ where }) => {
      assert.deepEqual(plain(where), { userDiscordId: userId, event: 'private' });
      return { count: 1 };
    },
  }, scheduledPost: { create: async ({ data }) => data, findMany: async () => [{ id: 'legacy-reminder:1' }], updateMany: async () => ({ count: 1 }) },
    scheduledDelivery: { updateMany: async () => ({ count: 0 }) } } });
  const input = { userId, event: 'private', description: null, repeat: null, timeOffset: 8,
    scheduledAt: new Date('2027-01-01T00:00:00Z') };
  const bot = f.caller({ botAuthenticated: true });
  assert.equal((await bot.reminder.create(input)).reminder.userId, userId);
  assert.equal((await bot.reminder.delete({ userId, event: 'private' })).reminder.count, 1);
  const stranger = f.caller({ session: { user: { id: 'other-internal', discordId: 'other-user' } } });
  await assert.rejects(stranger.reminder.create(input), { code: 'UNAUTHORIZED' });
  await assert.rejects(stranger.reminder.delete({ userId, event: 'private' }), { code: 'UNAUTHORIZED' });
  assert.equal(f.calls.length, 6);
});

test('dashboard server lookup selects only the signed-in user profile', async () => {
  const f = fixture({ memberships: [{ id: guildId, owner: true }], models: {
    guild: { findUnique: async () => ({ id: guildId, ownerDiscordId: userId }) },
    user: { findUnique: async ({ where, select }) => {
      assert.deepEqual(plain(where), { id: session.user.id });
      assert.deepEqual(plain(select), { id: true, discordId: true, name: true, image: true });
      return { id: session.user.id, discordId: userId, name: 'Owner', image: null };
    } },
  } });
  const result = await f.caller({ session }).guild.getGuildAndUser({ id: guildId });
  assert.equal(result.user.discordId, userId);
  assert.equal(result.user.email, undefined);
});

test('new administration features reject other-server managers before business data access', async () => {
  const otherGuild = '923456789012345678';
  const f = fixture({ memberships: [{ id: otherGuild, owner: true }] });
  const future = new Date(Date.now() + 600000);
  const requestId = '00000000-0000-4000-8000-000000000001';
  for (const [router, method, input] of [
    ['setup', 'checklist', { guildId }],
    ['setup', 'save', { guildId, startingCash: 1, minCashPerChat: 1, maxCashPerChat: 2, interval: 60, roleIdInmate: userId, starboardChannelId: userId }],
    ['schedule', 'announcements', { guildId }],
    ['schedule', 'list', { guildId }],
    ['schedule', 'saveAnnouncement', { guildId, requestId, channelId: userId, title: 'Test', content: '', timeZone: 'Asia/Manila', nextAt: future, repeatMinutes: null, enabled: true }],
    ['schedule', 'cancel', { guildId, id: 'other' }],
    ['community', 'policy', { guildId }], ['community', 'managedGoals', { guildId }],
    ['community', 'listGoals', { guildId }],
    ['community', 'savePolicy', { guildId, streakEnabled: false, streakBonus: 0, streakLimit: 7, dailyRewardCap: 100 }],
    ['community', 'createGoal', { guildId, requestId, title: 'Goal', description: '', target: 100 }],
    ['community', 'setGoalEnabled', { guildId, id: 'goal', enabled: false }],
    ['recovery', 'list', { guildId }], ['recovery', 'currentBalance', { guildId, userId }],
    ['recovery', 'retry', { guildId, id: 'action' }], ['recovery', 'resolve', { guildId, id: 'action', note: 'Checked Discord' }],
    ['recovery', 'correctBalance', { guildId, userId, requestId, amount: 1, expectedBalance: 5, reason: 'Checked payment' }],
    ['operations', 'settings', { guildId }], ['operations', 'saveSettings', { guildId, alertsEnabled: false, alertChannelId: null }],
  ]) {
    for (const auth of [{}, { botAuthenticated: true }]) await assert.rejects(f.caller(auth)[router][method](input), { code: 'UNAUTHORIZED' }, router + '.' + method);
    await assert.rejects(f.caller({ session })[router][method](input), { code: 'FORBIDDEN' }, router + '.' + method);
    await assert.rejects(f.caller({ session })[router][method]({ ...input, guildId: otherGuild }), { code: 'FORBIDDEN' });
  }
  assert.ok(f.calls.every(call => ['account', 'discord'].includes(call[0])));
});

test('members read only their own inventory and coin history even when another user ID is supplied', async () => {
  const f = fixture({ models: {
    inventory: { findMany: ({ where, select, take }) => { assert.equal(where.userDiscordId, userId); assert.equal(select.item.select.name, true); assert.equal(take, 26); return []; } },
    walletEntry: { findMany: ({ where, take }) => { assert.equal(where.userDiscordId, userId); assert.equal(take, 26); return []; } },
  } });
  for (const method of ['inventory', 'history']) {
    await assert.rejects(f.caller().member[method]({}), { code: 'UNAUTHORIZED' });
    await assert.rejects(f.caller({ botAuthenticated: true }).member[method]({}), { code: 'UNAUTHORIZED' });
    await f.caller({ session }).member[method]({ userId: '923456789012345678' });
  }
  const outsider = fixture({ memberIds: [] });
  await assert.rejects(outsider.caller({ session }).member.history({}), { code: 'FORBIDDEN' });
  assert.ok(outsider.calls.every(call => call[0] === 'discord'));
});

test('personal reminder editing and cancellation never use an input owner ID', async () => {
  const f = fixture({ models: { scheduledPost: {
    findMany: ({ where }) => { assert.equal(where.ownerDiscordId, userId); return []; },
    findFirst: ({ where }) => { assert.equal(where.ownerDiscordId, userId); assert.equal(where.kind, 'REMINDER'); return null; },
  } } });
  const caller = f.caller({ session });
  await caller.schedule.mine();
  await assert.rejects(caller.schedule.cancel({ id: 'someone-elses-reminder', ownerDiscordId: 'other' }), { code: 'NOT_FOUND' });
  await assert.rejects(caller.schedule.saveReminder({ id: 'someone-elses-reminder', title: 'Changed', content: '', timeZone: 'UTC', nextAt: new Date(Date.now() + 600000), repeatMinutes: null, enabled: true, ownerDiscordId: 'other' }), { code: 'NOT_FOUND' });
});

test('old cooldown API inputs update typed storage and return derived aliases', async () => {
  const row = { discordId: userId, lastMessageRewardAt: null, lastRobAt: null, lastHeistAt: null, lastCoinFlipAt: null, lastBodyguardAt: null, jailDurationSeconds: null };
  const f = fixture({ models: { user: { update: ({ data }) => {
    assert.ok(Object.keys(data).every(key => ['lastMessageRewardAt', 'lastRobAt', 'lastHeistAt', 'lastCoinFlipAt', 'lastBodyguardAt', 'jailDurationSeconds'].includes(key)));
    for (const [key, value] of Object.entries(data)) if (value !== undefined) row[key] = value;
    return { ...row };
  } } } });
  const caller = f.caller({ botAuthenticated: true });
  const changed = await caller.user.updateLastRobDate({ id: userId, date: '1700000000123' });
  assert.equal(changed.lastRobDate.lastRobAt.getTime(), 1700000000123);
  assert.equal(changed.lastRobDate.lastRobDate, '1700000000123');
  const reset = await caller.user.updateLastRobDate({ id: userId, date: '0' });
  assert.equal(reset.lastRobDate.lastRobAt, null); assert.equal(reset.lastRobDate.lastRobDate, '0');
  const jailed = await caller.user.setJailTime({ id: userId, jailTime: '45', lastHeistDate: '1700000000456' });
  assert.equal(jailed.jt.jailDurationSeconds, 45); assert.equal(jailed.jt.jailTime, '45');
});

test('delegated capabilities use current roles and cannot grant access or change wallet rules', async () => {
  const roleId = '423456789012345678';
  const memberRoles = [roleId];
  let catalogReads = 0;
  const f = fixture({ memberRoles, models: {
    staffGrant: { findMany: ({ where }) => where.capability === 'SHOP' ? [{ roleId }] : [] },
    item: { findMany: () => { catalogReads++; return []; } },
  } });
  const caller = f.caller({ session });
  await caller.item.catalog({ guildId });
  assert.equal(catalogReads, 1);
  assert.deepEqual(Array.from((await caller.staff.available()).capabilities), ['SHOP']);
  await caller.staff.channels({ guildId });
  await assert.rejects(caller.schedule.list({ guildId }), { code: 'FORBIDDEN' });
  await assert.rejects(caller.recovery.currentBalance({ guildId, userId }), { code: 'FORBIDDEN' });
  await assert.rejects(caller.staff.save({ guildId, roleId, capabilities: ['EVENTS'] }), { code: 'FORBIDDEN' });
  memberRoles.length = 0;
  await assert.rejects(caller.item.catalog({ guildId }), { code: 'FORBIDDEN' });
  assert.equal(catalogReads, 1, 'revoked roles must not reach the catalog');
  await assert.rejects(caller.item.catalog({ guildId: '923456789012345678' }), { code: 'FORBIDDEN' });
  assert.equal(catalogReads, 1);
});

test('shop delegation cannot attach a new role reward or promote itself', async () => {
  const roleId = '423456789012345678';
  let existingRole = null;
  let writes = 0;
  const f = fixture({ memberRoles: [roleId], models: {
    staffGrant: { findMany: () => [{ roleId }] },
    item: { findUnique: () => ({ id: 1, roleGiven: existingRole }), update: () => { writes++; } },
  } });
  await assert.rejects(f.caller({ session }).item.save({ guildId, id: 1, name: 'Apple', description: '', emoji: '',
    buyPrice: 1, stock: 1, stackable: true, consumable: true, percentage: false, roleGiven: '523456789012345678' }), { code: 'FORBIDDEN' });
  assert.equal(writes, 0);
  existingRole = '523456789012345678';
  await assert.rejects(f.caller({ session }).item.save({ guildId, id: 1, name: 'Apple', description: '', emoji: '',
    buyPrice: 0, stock: -1, stackable: true, consumable: true, percentage: false, roleGiven: existingRole }), { code: 'FORBIDDEN' });
  assert.equal(writes, 0, 'delegation cannot make an existing role reward free');
});

test('new community, monitoring and configuration endpoints reject anonymous callers before business storage', async () => {
  const f = fixture();
  for (const [router, method, input] of [
    ['events','list',{}], ['events','roster',{guildId,id:'event'}], ['events','rsvp',{id:'event',response:'GOING'}],
    ['events','attendance',{guildId,id:'event',userId,attended:true}], ['events','cancel',{guildId,id:'event'}],
    ['quests','list',{}], ['quests','claim',{id:'quest'}], ['quests','achievements',{}],
    ['rules','get',{guildId}], ['staff','grants',{guildId}], ['staff','channels',{guildId}],
    ['operations','queueHealth',{guildId}], ['attention','list',{guildId,source:'schedules'}],
    ['attention','review',{guildId,source:'schedules',id:'delivery',note:'Checked the channel'}],
    ['attention','close',{guildId,source:'schedules',id:'delivery',note:'Checked the channel'}],
    ['economyReport','insights',{guildId}], ['member','shop',{}], ['member','claimDaily',{requestId:'00000000-0000-4000-8000-000000000001'}],
    ['member','buy',{requestId:'00000000-0000-4000-8000-000000000001',itemId:1,expectedPrice:20}],
  ]) await assert.rejects(f.caller()[router][method](input), { code: 'UNAUTHORIZED' }, router + '.' + method);
  assert.deepEqual(f.calls, []);
});

test('channel rule editing rejects foreign channels before saving configuration', async () => {
  const f = fixture({ memberships: [{ id: guildId, owner: true }] });
  await assert.rejects(f.caller({ session }).rules.save({ guildId, restrictCommands: true,
    commandChannelIds: ['923456789012345678'], rewardExcludedChannelIds: [], mediaOnlyChannelIds: [], mediaDiscussionChannelId: null }), { code: 'BAD_REQUEST' });
  assert.ok(f.calls.every(call => ['account','discord'].includes(call[0])));
});

test('giveaway API accepts old names without writing old columns', async () => {
  const endsAt = new Date(Date.now() + 600000);
  const f = fixture({ models: { giveaway: { create: ({ data }) => {
    for (const key of ['dateStarted', 'endsAt', 'entryFee']) assert.equal(data[key], undefined);
    return data;
  } } } });
  const result = await f.caller({ botAuthenticated: true }).giveaway.create({ giveawayId: userId, messageId: userId, hostId: userId,
    prize: 'Fixture', entryFee: '12', numOfWinners: 1, numOfEntries: 2, endsAt, dateStarted: '1700000000' });
  assert.equal(result.entryFeeCoins, 12); assert.equal(result.entryFee, '12');
  assert.equal(result.endsAtTimestamp.getTime(), endsAt.getTime()); assert.equal(result.endsAt, String(endsAt.getTime()));
  assert.equal(result.startedAt.getTime(), 1700000000000); assert.equal(result.dateStarted, '1700000000');
});
