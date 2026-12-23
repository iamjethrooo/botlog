// Approved BBC-23 development smoke cleanup. Only clears the /play test override.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parse } = require('dotenv');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const env = parse(fs.readFileSync(path.join(root, '.env')));
const production = parse(fs.readFileSync(path.join(root, '../botlog/.env')));
const app = '734333321231859847', guild = '1223433266237935818';
assert.equal(env.DISCORD_CLIENT_ID, app);
assert.equal(env.GUILD_ID, guild);
assert.notEqual(env.DISCORD_TOKEN, production.DISCORD_TOKEN);
assert.notEqual(env.GUILD_ID, production.GUILD_ID);
assert.notEqual(new URL(env.DATABASE_URL).hostname, new URL(production.DATABASE_URL).hostname);
(async () => {
  const botHeaders = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  const list = await fetch(`https://discord.com/api/v10/applications/${app}/commands`, { headers: botHeaders });
  assert.equal(list.status, 200);
  const play = (await list.json()).find(command => command.name === 'play' && command.type === 1);
  assert.ok(play, 'Development /play command unavailable');
  const url = new URL(env.DATABASE_URL);
  url.searchParams.set('options', '-c default_transaction_read_only=on');
  const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: [] });
  let account;
  try {
    account = await prisma.account.findFirst({ where: { provider: 'discord', providerAccountId: '496523098439548929' },
      select: { access_token: true, expires_at: true } });
  } finally { await prisma.$disconnect(); }
  assert.ok(account?.access_token && account.expires_at > Date.now() / 1000, 'Development OAuth token unavailable');
  const headers = { Authorization: `Bearer ${account.access_token}`, 'Content-Type': 'application/json' };
  const endpoint = `https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands/${play.id}/permissions`;
  const before = await fetch(endpoint, { headers });
  assert.equal(before.status, 200, `Expected test override, got ${before.status}`);
  const previous = await before.json();
  assert.deepEqual(previous.permissions, [{ id: guild, type: 1, permission: true }], 'Unexpected permission changes; do not overwrite');
  const restored = await fetch(endpoint, { method: 'PUT', headers, body: JSON.stringify({ permissions: [] }) });
  assert.equal(restored.status, 200, `Restore failed: ${restored.status}`);
  assert.deepEqual((await restored.json()).permissions, []);
  console.log('Development /play command permissions restored to no explicit overrides.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
