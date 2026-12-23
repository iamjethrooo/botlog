// Bounded BBC-14 integration check. Default preflight is READ ONLY.
// Mutating phases require both human approval and --approved-dev-test.
// No app startup, API server, gateway, command registration, Redis or migrations.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const ts = require('typescript');
const discord = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const manifestPath = path.join(__dirname, 'bbc14-live-recovery-state.json');
const expected = { bot: '734333321231859847', guild: '1223433266237935818', channel: '1385254193404837919', endpoint: 'ep-holy-bird-a17gcbdc' };
const phase = process.argv[2] ?? 'preflight';
assert.ok(['preflight', 'seed', 'interrupt', 'recover', 'verify'].includes(phase), 'Unknown verification phase');
if (phase !== 'preflight') assert.ok(process.argv.includes('--approved-dev-test'), 'Explicit approval flag required');
const env = require('dotenv').parse(fs.readFileSync(path.join(root, '.env')));
const dashboard = require('dotenv').parse(fs.readFileSync(path.join(root, 'packages/dashboard/.env')));
const target = new URL(env.DATABASE_URL);
assert.equal(target.hostname, `${expected.endpoint}-pooler.ap-southeast-1.aws.neon.tech`, 'Unexpected database endpoint');
assert.equal(target.pathname, '/neondb', 'Unexpected database name');
assert.equal(env.DATABASE_URL, dashboard.DATABASE_URL, 'Development database configurations differ');
assert.equal(env.DISCORD_CLIENT_ID, expected.bot, 'Unexpected application');
assert.equal(env.GUILD_ID, expected.guild, 'Unexpected guild');
assert.equal(env.GIVEAWAY_CHANNEL_ID, expected.channel, 'Unexpected channel');
const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } }, log: [] });
const rest = new discord.REST({ version: '10', timeout: 15000, retries: 0 }).setToken(env.DISCORD_TOKEN);
const sources = ['packages/api/src/trpc.ts', 'packages/api/src/economy.ts', 'packages/api/src/routers/giveaway.ts', 'packages/bot/src/lib/giveawayCompletion.ts'];
const hashes = Object.fromEntries(sources.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
let api;
function load(file) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, { exports, console, Date, Math, require(id) {
    if (id === '../trpc') return file.includes('/api/') ? load('packages/api/src/trpc.ts') : { trpcNode: api };
    if (id === '../economy') return load('packages/api/src/economy.ts');
    if (id === './economyResult' || id === '../economyResult') return load('packages/api/src/economyResult.ts');
    if (id === 'node:zlib') return require(id);
    if (['@trpc/server', 'superjson', 'zod', 'discord.js'].includes(id)) return require(id);
    throw Error('Unlisted integration dependency');
  } }, { filename: file });
  return exports;
}
const caller = load('packages/api/src/routers/giveaway.ts').giveawayRouter.createCaller({ prisma, session: null });
api = { giveaway: Object.fromEntries(['create', 'addEntry', 'getById', 'getActive', 'getCompletionEntries', 'endGiveaway'].map(name =>
  [name, { mutate: input => caller[name](input), query: input => caller[name](input) }])) };
const complete = load('packages/bot/src/lib/giveawayCompletion.ts').completeGiveaway;
const route = discord.Routes.channelMessages(expected.channel);
function jsonBody(payload) {
  const body = { ...payload, allowed_mentions: { parse: [] } };
  for (const key of ['embeds', 'components']) if (body[key]) body[key] = body[key].map(value => value.toJSON ? value.toJSON() : value);
  if ('enforceNonce' in body) { body.enforce_nonce = body.enforceNonce; delete body.enforceNonce; }
  return body;
}
function message(raw) {
  assert.equal(raw.channel_id, expected.channel, 'Wrong message channel');
  return { ...raw, components: (raw.components ?? []).map(row => new discord.ActionRow(row)),
    url: `https://discord.com/channels/${expected.guild}/${expected.channel}/${raw.id}`,
    edit: async payload => {
      assert.equal(raw.author.id, expected.bot, 'Refusing to edit another author');
      return message(await rest.patch(discord.Routes.channelMessage(expected.channel, raw.id), { body: jsonBody(payload) }));
    } };
}
let loseSendResponse = false;
const channel = { messages: { fetch: async input => input.limit ?
  new discord.Collection((await rest.get(route, { query: new URLSearchParams({ limit: '100' }) })).map(raw => [raw.id, message(raw)])) :
  message(await rest.get(discord.Routes.channelMessage(expected.channel, input.message))) },
  send: async payload => {
    const sent = message(await rest.post(route, { body: jsonBody(payload) }));
    if (loseSendResponse) throw Object.assign(Error('Controlled lost-send-response interruption'), { controlledInterruption: true });
    return sent;
  } };
const report = (check, evidence) => console.log(JSON.stringify({ phase, check, evidence }));
const readState = () => {
  const state = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(state.expected, expected, 'Manifest target changed');
  assert.deepEqual(state.hashes, hashes, 'Application source changed since seed');
  assert.match(state.messageId, /^\d{17,20}$/, 'Invalid test message ID');
  return state;
};
const save = state => fs.writeFileSync(manifestPath, JSON.stringify(state, null, 2) + '\n');
const checkpoint = m => m.components.flatMap(row => row.components).find(button => button.customId?.startsWith(`${m.id}-Join-`))?.customId;
async function preflight() {
  const bot = await rest.get(discord.Routes.user('@me'));
  assert.equal(bot.id, expected.bot, 'Token is not the development bot');
  const guilds = await rest.get(discord.Routes.userGuilds(), { query: new URLSearchParams({ limit: '200' }) });
  assert.deepEqual(guilds.map(guild => guild.id), [expected.guild], 'Development bot must belong only to the development guild');
  const c = await rest.get(discord.Routes.channel(expected.channel));
  assert.equal(c.guild_id, expected.guild, 'Giveaway channel is not in development guild');
  assert.equal(c.type, discord.ChannelType.GuildText, 'Expected ordinary text channel');
  const [roles, member] = await Promise.all([
    rest.get(discord.Routes.guildRoles(expected.guild)), rest.get(discord.Routes.guildMember(expected.guild, expected.bot)),
  ]);
  let permissions = roles.filter(role => role.id === expected.guild || member.roles.includes(role.id)).reduce((bits, role) => bits | BigInt(role.permissions), 0n);
  if (!(permissions & discord.PermissionFlagsBits.Administrator)) {
    const apply = overwrites => {
      const deny = overwrites.reduce((bits, overwrite) => bits | BigInt(overwrite.deny), 0n);
      const allow = overwrites.reduce((bits, overwrite) => bits | BigInt(overwrite.allow), 0n);
      permissions = (permissions & ~deny) | allow;
    };
    const overwrites = c.permission_overwrites ?? [];
    apply(overwrites.filter(o => o.id === expected.guild));
    apply(overwrites.filter(o => o.type === 0 && member.roles.includes(o.id)));
    apply(overwrites.filter(o => o.type === 1 && o.id === expected.bot));
  }
  const required = ['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory'];
  assert.ok(required.every(key => permissions & (discord.PermissionFlagsBits.Administrator | discord.PermissionFlagsBits[key])), 'Missing development channel permissions');
  const db = await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
    const [identity] = await tx.$queryRawUnsafe("SELECT current_database() AS database, current_user AS role, current_setting('transaction_read_only') AS read_only");
    assert.equal(identity.database, 'neondb', 'Unexpected connected database'); assert.equal(identity.read_only, 'on', 'Read-only preflight required');
    const botUser = await tx.user.findUnique({ where: { discordId: expected.bot }, select: { discordId: true, cash: true } });
    return { identity, botUserPresent: Boolean(botUser), botCash: botUser?.cash ?? null, activeGiveaways: await tx.giveaway.count({ where: { ended: false } }) };
  }, { timeout: 10000 });
  report('isolation', { bot: bot.id, onlyGuild: guilds[0].id, channel: c.id, channelPermissions: required, endpoint: expected.endpoint, database: db });
  return db;
}
async function snapshot(state) {
  const row = await caller.getById({ giveawayId: state.messageId });
  assert.ok(row, 'Test giveaway missing'); assert.equal(row.prize, state.prize, 'Test giveaway ownership marker differs');
  const m = await channel.messages.fetch({ message: state.messageId, force: true });
  const recent = await channel.messages.fetch({ limit: 100 });
  assert.ok(recent.has(state.messageId), 'History page does not cover the entire test window');
  const announcements = [...recent.values()].filter(candidate => candidate.embeds.some(embed => embed.footer?.text === `Giveaway ${state.messageId}`));
  const botUser = await prisma.user.findUnique({ where: { discordId: expected.bot }, select: { cash: true } });
  const entries = await prisma.giveawayEntry.count({ where: { giveawayId: state.messageId } });
  assert.equal(entries, 1, 'Expected exactly one test entry'); assert.equal(botUser.cash, state.baselineCash, 'Zero-fee test changed bot balance');
  return { row, m, announcements };
}
async function main() {
  const db = await preflight();
  if (phase === 'preflight') return;
  if (phase === 'seed') {
    assert.ok(!fs.existsSync(manifestPath), 'Existing run manifest: inspect before any new seed');
    assert.ok(db.botCash === null || db.botCash >= 0, 'Bot test user needs nonnegative balance; no top-up is authorized');
    const prize = `BBC-14 DEV RESTART CHECK ${new Date().toISOString()} — NO REAL PRIZE`;
    const m = await channel.send({ content: 'BBC-14 isolated development verification. Bot-only entry, zero fee, no real prize.', embeds: [new discord.EmbedBuilder().setTitle(prize)] });
    const state = { expected, hashes, messageId: m.id, prize, baselineCash: db.botCash ?? 0, endsAt: String(Date.now() + 30000), phase: 'message-created' };
    fs.writeFileSync(manifestPath, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
    await prisma.user.upsert({ where: { discordId: expected.bot }, update: {}, create: { discordId: expected.bot, name: 'BBC-14 dev bot verification', cash: 0 } });
    await caller.create({ giveawayId: m.id, messageId: m.id, hostId: '', prize, entryFee: '0', numOfEntries: 1, numOfWinners: 1, endsAt: state.endsAt, dateStarted: String(Math.floor(Date.now() / 1000)) });
    assert.equal((await caller.addEntry({ giveawayId: m.id, userId: expected.bot })).status, 'joined');
    assert.equal((await caller.addEntry({ giveawayId: m.id, userId: expected.bot })).status, 'cap');
    state.phase = 'seeded'; save(state); report('seed', { messageId: m.id, endsAt: state.endsAt, fee: 0, entries: 1, botCashUnchanged: true });
    return;
  }
  const state = readState();
  if (phase === 'interrupt') {
    assert.equal(state.phase, 'seeded', 'Unexpected run phase');
    assert.ok(Date.now() >= Number(state.endsAt), 'Wait for the test end time, then retry this phase');
    const active = await caller.getActive(); assert.ok(active.some(row => row.giveawayId === state.messageId), 'Restart did not load active test giveaway');
    const before = await snapshot(state); assert.equal(before.row.ended, false); assert.equal(before.announcements.length, 0);
    loseSendResponse = true;
    let interrupted = false;
    try { await complete(before.row, channel); } catch (error) { if (!error.controlledInterruption) throw error; interrupted = true; }
    assert.ok(interrupted, 'Expected controlled post-send interruption');
    const after = await snapshot(state); assert.equal(after.row.ended, false); assert.equal(after.announcements.length, 1);
    assert.equal(checkpoint(after.m), `${state.messageId}-Join-sending`);
    state.winners = after.m.embeds[0].description; state.phase = 'interrupted'; save(state);
    report('interrupted', { activeReloaded: true, winners: state.winners, checkpoint: checkpoint(after.m), ended: false, announcements: 1 });
  } else if (phase === 'recover') {
    assert.equal(state.phase, 'interrupted', 'Unexpected run phase');
    const active = await caller.getActive(); assert.ok(active.some(row => row.giveawayId === state.messageId), 'Restart did not reload interrupted giveaway');
    const before = await snapshot(state); await complete(before.row, channel);
    const after = await snapshot(state); assert.equal(after.row.ended, true); assert.equal(after.m.embeds[0].description, state.winners); assert.equal(after.announcements.length, 1);
    assert.equal(checkpoint(after.m), `${state.messageId}-Join-sent-${after.announcements[0].id}`);
    assert.equal((await caller.addEntry({ giveawayId: state.messageId, userId: expected.bot })).status, 'ended');
    state.phase = 'recovered'; save(state); report('recovered', { messageId: state.messageId, winnersStable: true, announcements: 1, ended: true, lateEntry: 'ended', botCashUnchanged: true });
  } else if (phase === 'verify') {
    assert.equal(state.phase, 'recovered', 'Unexpected run phase');
    const active = await caller.getActive(); assert.ok(!active.some(row => row.giveawayId === state.messageId), 'Completed test giveaway reloaded as active');
    const after = await snapshot(state); assert.equal(after.row.ended, true); assert.equal(after.m.embeds[0].description, state.winners); assert.equal(after.announcements.length, 1);
    report('final-restart', { messageId: state.messageId, active: false, winnersStable: true, announcements: 1, botCashUnchanged: true, retainedTestArtifacts: true });
  }
}
main().catch(error => { console.error(JSON.stringify({ phase, failed: true, errorType: error.name, code: error.code ?? null, assertion: error.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : undefined })); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); rest.clearHashSweeper(); rest.clearHandlerSweeper(); });
