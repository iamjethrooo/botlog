// Read-only Discord command inventory for the previously approved development app/guild.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parse } = require('dotenv');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const env = parse(fs.readFileSync(path.join(root, '.env')));
const production = parse(fs.readFileSync(path.join(root, '../botlog/.env')));
const app = '734333321231859847';
const guild = '1223433266237935818';
assert.equal(env.DISCORD_CLIENT_ID, app);
assert.equal(env.GUILD_ID, guild);
assert.equal(Buffer.from(env.DISCORD_TOKEN.split('.')[0], 'base64').toString(), app);
assert.notEqual(env.DISCORD_TOKEN, production.DISCORD_TOKEN);
assert.notEqual(env.GUILD_ID, production.GUILD_ID);
assert.notEqual(env.DISCORD_CLIENT_ID, production.DISCORD_CLIENT_ID);
assert.notEqual(new URL(env.DATABASE_URL).hostname, new URL(production.DATABASE_URL).hostname);
(async () => {
  const headers = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  const me = await fetch('https://discord.com/api/v10/users/@me', { headers });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).id, app);
  const guilds = await fetch('https://discord.com/api/v10/users/@me/guilds', { headers });
  assert.equal(guilds.status, 200);
  assert.deepEqual((await guilds.json()).map(g => g.id), [guild]);
  let firstGlobal, playCommand;
  for (const [scope, url] of [
    ['guild', `https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands`],
    ['global', `https://discord.com/api/v10/applications/${app}/commands`]
  ]) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200, `${scope} command lookup failed: ${response.status}`);
    const commands = await response.json();
    console.log(`${scope}: ${commands.length} commands; ${commands.map(c => c.name).join(', ')}`);
    if (scope === 'global') { firstGlobal = commands[0]; playCommand = commands.find(command => command.name === 'play'); }
  }
  if (firstGlobal) {
    const detail = await fetch(`https://discord.com/api/v10/applications/${app}/commands/${firstGlobal.id}`, { headers });
    assert.equal(detail.status, 200, `Global command detail failed: ${detail.status}`);
    assert.equal((await detail.json()).id, firstGlobal.id);
    console.log('global command detail: 200');
    const url = new URL(env.DATABASE_URL);
    url.searchParams.set('options', '-c default_transaction_read_only=on');
    const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: [] });
    try {
      const guildRow = await prisma.guild.findUnique({ where: { id: guild },
        select: { hub: true, hubChannel: true, disabledCommands: true, ownerId: true } });
      assert.equal(guildRow?.ownerId, '496523098439548929', 'Unexpected development guild owner');
      console.log(`guild baseline: hub=${guildRow.hub ?? 'none'}, voice=${guildRow.hubChannel ?? 'none'}, disabled=${guildRow.disabledCommands.length}, playDisabled=${guildRow.disabledCommands.includes(playCommand.id)}`);
      const account = await prisma.account.findFirst({ where: { provider: 'discord', providerAccountId: '496523098439548929' },
        select: { access_token: true, expires_at: true } });
      assert.ok(account?.access_token, 'Development OAuth account unavailable');
      const permissions = await fetch(`https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands/${firstGlobal.id}/permissions`,
        { headers: { Authorization: `Bearer ${account.access_token}` } });
      const permissionBody = await permissions.json();
      console.log(`global command permissions: ${permissions.status}; Discord code: ${permissionBody.code ?? 'none'}; message: ${permissionBody.message ?? 'none'}; token expired: ${account.expires_at <= Date.now() / 1000}`);
      const allPermissions = await fetch(`https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands/permissions`,
        { headers: { Authorization: `Bearer ${account.access_token}` } });
      if (allPermissions.ok) {
        const rows = await allPermissions.json();
        console.log(`existing permission records: ${rows.length}; commands with explicit overrides: ${rows.filter(row => row.permissions?.length).length}`);
      } else {
        console.log(`permission inventory status: ${allPermissions.status}`);
      }
    } finally { await prisma.$disconnect(); }
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
