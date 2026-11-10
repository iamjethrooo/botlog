// Isolated Discord and database fixtures. No credentials or live resources.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { initTRPC } = require('@trpc/server');
const { TRPCError } = require('@trpc/server');
const root = path.resolve(__dirname, '..');
const t = initTRPC.context().create();

function load(file, deps, globals = {}) {
  const source = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, ...globals, require(id) {
    if (id in deps) return deps[id];
    return require(id);
  } }, { filename: file });
  return exports;
}
function fixture(fetch, memberships = [{ id: 'guild', owner: false, permissions: '9007199254741000' }]) {
  const discord = load('packages/api/src/discord.ts', { '@trpc/server': { TRPCError } }, { globalThis: {
    fetch: (url, init) => memberships && url.includes('/users/@me/guilds?')
      ? Promise.resolve(response(200, memberships))
      : fetch(url, init)
  } });
  const guildAccess = load('packages/api/src/guildAccess.ts', { './discord': discord });
  const management = load('packages/api/src/commandManagement.ts', { './discord': discord },
    { process: { env: { DISCORD_CLIENT_ID: 'app', DISCORD_TOKEN: 'bot' } } });
  const permissions = load('packages/api/src/commandPermissions.ts', {});
  const deps = { '../trpc': { t }, '../discord': discord,
    '../commandManagement': management, '../commandPermissions': permissions, '../guildAccess': guildAccess };
  return {
    command: load('packages/api/src/routers/command.ts', deps, { process: { env: { DISCORD_CLIENT_ID: 'app', DISCORD_TOKEN: 'bot' } } }).commandRouter,
    hub: load('packages/api/src/routers/hub.ts', deps, { process: { env: { DISCORD_TOKEN: 'bot' } } }).hubRouter,
    guild: load('packages/api/src/routers/guild.ts', deps, { process: { env: { DISCORD_TOKEN: 'bot' } } }).guildRouter,
  };
}
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const session = { user: { id: 'user', discordId: 'discord-user' } };
const account = { findUnique: async () => ({ userId: 'user', access_token: 'oauth' }) };

test('guild list and direct management routes use Discord owner or Administrator permission', async () => {
  const routers = fixture(() => { throw Error('Unexpected Discord request'); }, [
    { id: 'owner-guild', owner: true },
    { id: 'admin-guild', owner: false, permissions: '9007199254741000' },
    { id: 'member-guild', owner: false, permissions: '32' },
    { id: 'invalid-guild', owner: false, permissions: 'invalid' },
  ]);
  const prisma = { account, guild: {
    findMany: async ({ where }) => where.id.in.map(id => ({ id })),
    findUnique: async ({ where }) => ({ id: where.id, ownerId: 'someone-else' }),
  }, user: { findUnique: async () => ({ id: 'user' }) } };
  const guild = routers.guild.createCaller({ session, prisma });
  const listed = await guild.getAll();
  assert.deepEqual(Array.from(listed.apiGuilds, x => x.id), ['owner-guild', 'admin-guild']);
  assert.deepEqual(Array.from(listed.dbGuilds, x => x.id), ['owner-guild', 'admin-guild']);
  assert.equal((await guild.getGuildAndUser({ id: 'admin-guild' })).guild.id, 'admin-guild');
  await assert.rejects(guild.getGuildAndUser({ id: 'member-guild' }), { code: 'FORBIDDEN' });
  await assert.rejects(routers.command.createCaller({ session, prisma }).toggleCommand({
    guildId: 'member-guild', commandId: 'command', status: true,
  }), { code: 'FORBIDDEN' });
  await assert.rejects(routers.hub.createCaller({ session, prisma }).delete({ guildId: 'member-guild' }), { code: 'FORBIDDEN' });
});

test('guild commands are selected by guild and only bot-enforced commands can toggle', async () => {
  const calls = [];
  const routers = fixture(async (url) => { calls.push(url); return response(200, url.endsWith('/guilds/guild/commands') ? [] : [
    { id: 'one', type: 1, name: 'play' }, { id: 'two', type: 1, name: 'ping' }
  ]); });
  let updated;
  const prisma = { account, guild: { findUnique: async () => ({ disabledCommands: [] }), update: async ({ data }) => (updated = data.disabledCommands.set) } };
  const caller = routers.command.createCaller({ session, prisma });
  const listed = await caller.getCommands({ guildId: 'guild' });
  assert.deepEqual(Array.from(listed.commands, c => c.toggleSupported), [true, false]);
  assert.ok(calls.some(url => /\/applications\/app\/guilds\/guild\/commands$/.test(url)));
  assert.ok(calls.some(url => /\/applications\/app\/commands$/.test(url)));
  await assert.rejects(caller.toggleCommand({ guildId: 'guild', commandId: 'two', status: true }), { code: 'BAD_REQUEST' });
  await caller.toggleCommand({ guildId: 'guild', commandId: 'one', status: true });
  assert.deepEqual(Array.from(updated), ['one']);
});

test('command detail uses guild scope and permission errors remain failures', async () => {
  const calls = [];
  const routers = fixture(async (url) => {
    calls.push(url);
    if (url.endsWith('/permissions')) return response(403, { message: 'Missing permissions' });
    if (url.endsWith('/applications/app/commands')) return response(200, [{ id: 'one', type: 1, name: 'play' }]);
    return response(200, url.endsWith('/commands/one') ? { id: 'one', name: 'play' } : []);
  });
  const prisma = { account };
  await assert.rejects(routers.command.createCaller({ session, prisma }).getCommandAndGuildChannels({ guildId: 'guild', commandId: 'one' }),
    error => error.code === 'FORBIDDEN' && /403/.test(error.message));
  assert.ok(calls.some(url => url.endsWith('/applications/app/commands/one')));
  assert.ok(!calls.some(url => url.endsWith('/guilds/guild/commands/one')));
});

test('guild registration takes precedence over same-name global command', async () => {
  const calls = [];
  const routers = fixture(async url => {
    calls.push(url);
    if (url.endsWith('/guilds/guild/commands')) return response(200, [{ id: 'local', name: 'play', type: 1 }]);
    if (url.endsWith('/applications/app/commands')) return response(200, [{ id: 'global', name: 'play', type: 1 }]);
    if (url.endsWith('/permissions')) return response(200, { permissions: [] });
    return response(200, url.endsWith('/commands/local') ? { id: 'local', name: 'play' } : []);
  });
  const caller = routers.command.createCaller({ session, prisma: { account } });
  const listed = await caller.getCommands({ guildId: 'guild' });
  assert.deepEqual(Array.from(listed.commands, c => c.id), ['local']);
  await caller.getCommandAndGuildChannels({ guildId: 'guild', commandId: 'local' });
  assert.ok(calls.some(url => url.endsWith('/guilds/guild/commands/local')));
  assert.ok(!calls.some(url => url.endsWith('/applications/app/commands/local')));
});

test('Discord status and network failures never succeed', async () => {
  for (const [status, code] of [[401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [429, 'TOO_MANY_REQUESTS']]) {
    const routers = fixture(async url => url.endsWith('/commands') ? response(200, url.includes('/guilds/') ? [] : [{ id: 'one', type: 1, name: 'play' }]) :
      response(status, { message: 'Discord error' }));
    const prisma = { account };
    await assert.rejects(routers.command.createCaller({ session, prisma }).getCommandPermissions({ guildId: 'guild', commandId: 'one' }), { code });
  }
  const missing = fixture(async url => url.endsWith('/commands') ? response(200, url.includes('/guilds/') ? [] : [{ id: 'one', type: 1, name: 'play' }]) :
    response(404, { message: 'Missing command' }));
  await assert.rejects(missing.command.createCaller({ session, prisma: { account } })
    .getCommandAndGuildChannels({ guildId: 'guild', commandId: 'one' }), { code: 'NOT_FOUND' });
  const routers = fixture(async () => { throw Error('offline'); }, null);
  await assert.rejects(routers.guild.createCaller({ session, prisma: { account, guild: { findMany: async () => [] } } }).getAll(),
    error => /could not be reached/.test(error.message));
});

test('permission edits retain user and channel overwrites and reject Discord failure', async () => {
  let sent;
  const routers = fixture(async (url, init) => {
    if (url.endsWith('/commands')) return response(200, url.includes('/guilds/') ? [] : [{ id: 'one', type: 1, name: 'play' }]);
    if (init.method === 'PUT') { sent = JSON.parse(init.body); return response(429, { message: 'Rate limited' }); }
    return response(200, { permissions: [
      { id: 'user', type: 2, permission: false }, { id: 'channel', type: 3, permission: true },
      { id: 'old-role', type: 1, permission: false }
    ] });
  });
  const caller = routers.command.createCaller({ session, prisma: { account } });
  await assert.rejects(caller.editCommandPermissions({ guildId: 'guild', commandId: 'one', type: 'allow',
    permissions: [{ id: 'new-role', type: 1, permission: false }] }), { code: 'TOO_MANY_REQUESTS' });
  assert.deepEqual(Array.from(sent.permissions, p => p.id), ['guild', 'new-role', 'user', 'channel']);
});

test('a registered command with no permission overrides remains editable', async () => {
  const routers = fixture(async url => url.endsWith('/commands') ? response(200, url.includes('/guilds/') ? [] : [{ id: 'one', type: 1, name: 'play' }]) :
    response(404, { code: 10066, message: 'Unknown application command permissions' }));
  const caller = routers.command.createCaller({ session, prisma: { account } });
  const result = await caller.getCommandPermissions({ guildId: 'guild', commandId: 'one' });
  assert.deepEqual(Array.from(result.command.permissions), []);
  await assert.rejects(caller.getCommandPermissions({ guildId: 'guild', commandId: 'missing' }), { code: 'NOT_FOUND' });
  const unrelated = fixture(async url => url.endsWith('/commands') ? response(200, url.includes('/guilds/') ? [] : [{ id: 'one', type: 1, name: 'play' }]) :
    response(404, { code: 10063, message: 'Unknown application command' }));
  await assert.rejects(unrelated.command.createCaller({ session, prisma: { account } })
    .getCommandPermissions({ guildId: 'guild', commandId: 'one' }), { code: 'NOT_FOUND' });
});

test('hub deletion waits for Discord and database, and retains state on failure', async () => {
  let finish;
  let writes = 0;
  const routers = fixture(async (url, init) => {
    if (init.method === 'DELETE' && url.endsWith('/voice')) await new Promise(resolve => { finish = resolve; });
    return response(204);
  });
  const prisma = { account, guild: { findUnique: async () => ({ hub: 'category', hubChannel: 'voice' }), update: async () => { writes++; } } };
  const pending = routers.hub.createCaller({ session, prisma }).delete({ guildId: 'guild' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
  finish();
  await pending;
  assert.equal(writes, 1);
  const failing = fixture(async () => response(403, { message: 'Denied' }));
  await assert.rejects(failing.hub.createCaller({ session, prisma }).delete({ guildId: 'guild' }), { code: 'FORBIDDEN' });
  assert.equal(writes, 1);
});

test('hub creation rejects duplicates and rolls back a partial Discord create', async () => {
  let posts = 0, deletes = 0;
  const routers = fixture(async (url, init) => {
    if (init.method === 'DELETE') { deletes++; return response(204); }
    if (++posts === 1) return response(200, { id: 'category' });
    return response(403, { message: 'Cannot create voice channel' });
  });
  const prisma = { account, guild: { findUnique: async () => ({ hub: null, hubChannel: null }), update: async () => { throw Error('Must not write'); } } };
  await assert.rejects(routers.hub.createCaller({ session, prisma }).create({ guildId: 'guild', name: 'Join To Create' }), { code: 'FORBIDDEN' });
  assert.equal(deletes, 1);
  const duplicate = { account, guild: { findUnique: async () => ({ hub: 'category', hubChannel: 'voice' }) } };
  await assert.rejects(routers.hub.createCaller({ session, prisma: duplicate }).create({ guildId: 'guild', name: 'Join To Create' }), { code: 'CONFLICT' });
  assert.equal(posts, 2);
});
