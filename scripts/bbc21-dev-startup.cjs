// Bounded read-only preflight for the actual development gateway smoke.
// No gateway login or Discord/SQL writes in this script. No credentials logged.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { REST, Routes } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const { parse } = require('dotenv');
const root = path.resolve(__dirname, '..');
const expected = { app: '734333321231859847', guild: '1223433266237935818',
  general: '1223433266686595154', giveaway: '1385254193404837919',
  database: 'ep-holy-bird-a17gcbdc-pooler.ap-southeast-1.aws.neon.tech' };
const env = parse(fs.readFileSync(path.join(root, '.env')));
const dashboard = parse(fs.readFileSync(path.join(root, 'packages/dashboard/.env')));
const production = parse(fs.readFileSync(path.join(root, '../botlog/.env')));
const url = new URL(env.DATABASE_URL);
assert.equal(env.DISCORD_CLIENT_ID, expected.app, 'Unexpected development app');
assert.equal(env.GUILD_ID, expected.guild, 'Unexpected development guild');
assert.equal(env.GENERAL_CHANNEL_ID, expected.general, 'Unexpected general channel');
assert.equal(env.GIVEAWAY_CHANNEL_ID, expected.giveaway, 'Unexpected giveaway channel');
assert.equal(url.hostname, expected.database, 'Unexpected development database');
assert.equal(url.pathname, '/neondb', 'Unexpected database name');
assert.equal(env.DATABASE_URL, dashboard.DATABASE_URL, 'Development database env copies differ');
assert.equal(env.DISCORD_CLIENT_ID, dashboard.DISCORD_CLIENT_ID, 'Development app env copies differ');
assert.equal(Buffer.from(env.DISCORD_TOKEN.split('.')[0], 'base64').toString(), expected.app, 'Token identity mismatch');
assert.notEqual(env.DISCORD_TOKEN, production.DISCORD_TOKEN, 'Shared production token');
assert.notEqual(env.GUILD_ID, production.GUILD_ID, 'Shared production guild');
assert.notEqual(url.hostname, new URL(production.DATABASE_URL).hostname, 'Shared production database');
assert.notEqual(env.DISCORD_CLIENT_ID, production.DISCORD_CLIENT_ID, 'Shared production application');
url.searchParams.set('options', '-c default_transaction_read_only=on');
url.searchParams.set('connect_timeout', '5'); url.searchParams.set('pool_timeout', '5');
const rest = new REST({ version: '10', timeout: 15000, retries: 0 }).setToken(env.DISCORD_TOKEN);
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: [] });
(async () => {
  const bot = await rest.get(Routes.user('@me'));
  assert.equal(bot.id, expected.app, 'Discord returned another bot identity');
  assert.equal(bot.bot, true, 'Token is not a bot token');
  const guilds = await rest.get(Routes.userGuilds());
  assert.deepEqual(guilds.map(g => g.id), [expected.guild], 'Development bot is not confined to the approved test guild');
  for (const id of [expected.general, expected.giveaway]) {
    const channel = await rest.get(Routes.channel(id));
    assert.equal(channel.guild_id, expected.guild, 'Channel belongs to another guild');
  }
  const readOnly = await prisma.$queryRawUnsafe('SHOW transaction_read_only');
  assert.equal(readOnly[0].transaction_read_only, 'on', 'Database sessions are not read-only');
  assert.equal(await prisma.giveaway.count({ where: { ended: false } }), 0, 'Active giveaways make this smoke unsafe');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc21-dev-gateway-'));
  const botFile = path.join(directory, 'bot.env');
  const dashboardFile = path.join(directory, 'dashboard.env');
  fs.writeFileSync(botFile, [
    `DISCORD_TOKEN=${env.DISCORD_TOKEN}`, `GUILD_ID=${expected.guild}`, `PREFIX=${env.PREFIX || 'bbc'}`,
    `GENERAL_CHANNEL_ID=${expected.general}`, `GIVEAWAY_CHANNEL_ID=${expected.giveaway}`,
    // Music is already broken and excluded. Never contact the shared endpoint.
    'LAVA_HOST=127.0.0.1', 'LAVA_PORT=1', 'LAVA_PASS=synthetic-unused', 'LAVA_SECURE=false', ''
  ].join('\n'), { mode: 0o600 });
  fs.writeFileSync(dashboardFile, [
    `DATABASE_URL=${url}`, `NEXTAUTH_SECRET=${crypto.randomBytes(32).toString('hex')}`,
    `DISCORD_CLIENT_ID=${expected.app}`, 'DISCORD_CLIENT_SECRET=synthetic-unused',
    'DISCORD_TOKEN=synthetic-unused', 'DISCORD_BOT_TOKEN=synthetic-unused', ''
  ].join('\n'), { mode: 0o600 });
  const composeFile = path.join(directory, 'compose.env');
  fs.writeFileSync(composeFile, `BOT_ENV_FILE=${botFile.replaceAll('\\', '/')}\nDASHBOARD_ENV_FILE=${dashboardFile.replaceAll('\\', '/')}\nDASHBOARD_PORT=3002\nNEXT_PUBLIC_INVITE_URL=https://discord.com/\n`);
  fs.writeFileSync(path.join(os.tmpdir(), 'bbc21-dev-gateway-path.txt'), composeFile);
  console.log(JSON.stringify({ developmentAppVerified: true, guilds: guilds.length, channelOwnershipVerified: true,
    productionTargetsDistinct: true, databaseReadOnly: true, activeGiveaways: 0, privateInputsPrepared: true }));
})().catch(error => {
  // Assertion messages and numeric API status only; never serialize requests/env.
  console.error('Development preflight refused: ' + (error instanceof assert.AssertionError ? error.message.split('\n')[0] : (error.status || error.code || error.name)));
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
