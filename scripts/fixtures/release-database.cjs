// Runs in the disposable migration-tool container. No source database credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PrismaClient } = require('/app/node_modules/@prisma/client');
const database = new URL(process.env.DATABASE_URL);
assert.equal(database.hostname, 'postgres');
assert.ok(['release_snapshot', 'release_fixture', 'release_restored'].includes(database.pathname.slice(1)));
const db = new PrismaClient({ datasources: { db: { url: database.toString() } }, log: [] });
const quote = name => '"' + name.replaceAll('"', '""') + '"';
async function fingerprint(definitions) {
  const rows = [];
  for (const table of definitions) {
    const [row] = await db.$queryRawUnsafe(`SELECT COUNT(*)::text AS count,
      md5(COALESCE(string_agg(to_jsonb(records)::text,'' ORDER BY to_jsonb(records)::text),'')) AS hash
      FROM (SELECT ${table.columns.map(quote).join(',')} FROM ${quote(table.name)}) records`);
    rows.push({ name: table.name, ...row });
  }
  return rows;
}
async function main() {
  const mode = process.argv[2];
  if (mode === 'before') {
    const definitions = await db.$queryRawUnsafe(`SELECT table_name::text AS name,
      array_agg(column_name::text ORDER BY ordinal_position) AS columns FROM information_schema.columns
      WHERE table_schema='public' AND table_name<>'_prisma_migrations' GROUP BY table_name ORDER BY table_name`);
    const rows = await fingerprint(definitions);
    fs.writeFileSync('/checks/before.json', JSON.stringify({ definitions, rows }));
    console.log(JSON.stringify({ tables: rows.length, members: rows.find(row => row.name === 'User')?.count }));
  } else if (mode === 'compare') {
    const before = JSON.parse(fs.readFileSync('/checks/before.json', 'utf8'));
    assert.deepEqual(await fingerprint(before.definitions), before.rows);
    console.log('PASS: every original table and column value matches the development snapshot');
  } else if (mode === 'sanitize') {
    // Authentication data was excluded from the dump. Strip personal profile and
    // message fields before running the app, and stop all imported queued work.
    await db.$executeRawUnsafe(`UPDATE "User" SET name='Development member',email=NULL,image=NULL,birthday='0'`);
    await db.$executeRawUnsafe(`UPDATE "ScheduledPost" SET enabled=false,title='Imported development schedule',content=''`);
    await db.$executeRawUnsafe(`UPDATE "ScheduledDelivery" SET status='RESOLVED',error=NULL`);
    await db.$executeRawUnsafe(`UPDATE "RecoveryAction" SET status='RESOLVED',note=NULL`);
    await db.$executeRawUnsafe(`UPDATE "GiveawayRequest" SET status='RESOLVED',payload='{}',error=NULL`);
    await db.$executeRawUnsafe(`UPDATE "Giveaway" SET ended=true,prize='Imported development giveaway'`);
    await db.$executeRawUnsafe(`DELETE FROM "ColorRoleClaim"`);
    assert.equal(await db.account.count(), 0); assert.equal(await db.session.count(), 0);
    const guildId = '323456789012345678', owner = '123456789012345678', staff = '223456789012345678';
    for (const [discordId, name] of [[owner, 'Fixture owner'], [staff, 'Fixture staff']]) {
      const user = await db.user.upsert({ where: { discordId }, create: { discordId, name, cash: 100 }, update: { cash: 100 } });
      const kind = discordId === owner ? 'owner' : 'staff';
      await db.account.create({ data: { userId: user.id, type: 'oauth', provider: 'discord', providerAccountId: discordId,
        access_token: `release-${kind}-token`, expires_at: Math.floor(Date.now() / 1000) + 3600 } });
      await db.session.create({ data: { userId: user.id, sessionToken: `release-${kind}-session`, expires: new Date(Date.now() + 3600000) } });
    }
    await db.$executeRaw`INSERT INTO "Guild" (id,name,"ownerId") VALUES (${guildId},'Release fixture',${owner}) ON CONFLICT (id) DO NOTHING`;
    await db.setting.upsert({ where: { settingKey: 'roleIdInmate' }, create: { guildId, settingKey: 'roleIdInmate', settingValue: '623456789012345678' }, update: { settingValue: '623456789012345678' } });
    console.log('PASS: isolated clone sanitized, imported jobs stopped, and synthetic login fixtures created');
  } else throw Error('Unknown database fixture phase');
}
main().catch(error => { console.error('Database fixture failed: ' + (error.code || error.name)); process.exitCode = 1; }).finally(() => db.$disconnect());
