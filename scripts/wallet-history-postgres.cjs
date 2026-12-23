// All databases are created inside this script's disposable loopback cluster.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const { restoreGrantsSql } = require('../docker/database-grants.cjs');
const root = path.resolve(__dirname, '..');
const bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';

async function withWalletFixture(check, { holdMigration, beforeMigration } = {}) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-wallet-history-'));
  const cluster = path.join(directory, 'cluster');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.toUpperCase().startsWith('PG') && !['DATABASE_URL', 'SHADOW_DB_URL', 'NODE_OPTIONS'].includes(key)));
  const clients = [];
  let started = false;
  const run = (name, args, options = {}) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
    { env, encoding: 'utf8', windowsHide: true, timeout: 60000, ...options });
  try {
    const socket = net.createServer();
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    run('initdb', ['-D', cluster, '-U', 'wallet_fixture', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    started = true;
    run('pg_ctl', ['-D', cluster, '-l', path.join(directory, 'postgres.log'), '-o', '-h 127.0.0.1 -c timezone=UTC -p ' + port, '-w', 'start'], { stdio: 'ignore' });
    const connection = ['-h', '127.0.0.1', '-p', String(port), '-U', 'wallet_fixture'];
    const url = name => `postgresql://wallet_fixture@127.0.0.1:${port}/${name}?connection_limit=3`;
    const sql = (statement, database = 'postgres') => run('psql', ['-X', '-qAt', '-w', ...connection, '-d', database, '-v', 'ON_ERROR_STOP=1', '-c', statement]);
    const client = name => { const value = new PrismaClient({ datasources: { db: { url: url(name) } } }); clients.push(value); return value; };
    const schema = path.join(directory, 'prisma');
    fs.mkdirSync(path.join(schema, 'migrations'), { recursive: true });
    fs.copyFileSync(path.join(root, 'prisma/schema.prisma'), path.join(schema, 'schema.prisma'));
    fs.copyFileSync(path.join(root, 'prisma/migrations/migration_lock.toml'), path.join(schema, 'migrations/migration_lock.toml'));
    const migrations = fs.readdirSync(path.join(root, 'prisma/migrations'), { withFileTypes: true }).filter(entry => entry.isDirectory());
    const copy = entry => fs.cpSync(path.join(root, 'prisma/migrations', entry.name), path.join(schema, 'migrations', entry.name), { recursive: true });
    const deploy = name => execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: directory, windowsHide: true, stdio: 'pipe', timeout: 60000,
      env: { ...env, DATABASE_URL: url(name), SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused',
        // Only this newly created synthetic cluster can see these rehearsal flags.
        PGOPTIONS: '-c botlog.legacy_retirement_approved=true -c botlog.rollback_window_closed=true -c botlog.backup_verified=true' },
    });
    for (const entry of migrations.filter(entry => entry.name <= '20261114000000_schema_audit_fixes')) copy(entry);
    deploy('postgres');
    sql(`INSERT INTO "User" (id,"discordId",cash) VALUES ('legacy-positive','100000000000000001',100),('legacy-negative','100000000000000002',-5);`);
    const before = sql(`SELECT md5(string_agg(row_to_json(u)::text,'' ORDER BY u.id)) FROM "User" u`);
    const held = migrations.find(entry => entry.name === holdMigration);
    if (holdMigration) assert.ok(held && beforeMigration, 'A held fixture migration needs its setup callback');
    for (const entry of migrations.filter(entry => entry.name > '20261114000000_schema_audit_fixes' && entry !== held)) copy(entry);
    deploy('postgres');
    // Compare original columns even when another local branch also retires aliases.
    const rows = sql(`SELECT "discordId",cash FROM "User" ORDER BY "discordId"`).replace(/\r\n/g, '\n');
    assert.equal(rows.trim(), '100000000000000001|100\n100000000000000002|-5');
    if (!migrations.some(entry => entry.name.includes('retire_legacy_dates')))
      assert.equal(sql(`SELECT md5(string_agg(row_to_json(u)::text,'' ORDER BY u.id)) FROM "User" u`), before);
    sql('CREATE ROLE botlog_owner NOLOGIN; CREATE ROLE botlog_app NOLOGIN; CREATE ROLE botlog_backup NOLOGIN;');
    sql(restoreGrantsSql);
    const prisma = client('postgres');
    if (held) {
      await beforeMigration({ prisma, sql });
      copy(held); deploy('postgres'); sql(restoreGrantsSql);
    }
    const targetFile = path.join(directory, 'target.txt');
    fs.writeFileSync(targetFile, url('postgres'), { mode: 0o600 });
    await check({ prisma, sql,
      cli: args => {
        const command = [path.join(root, 'scripts/reconciliation.cjs'), ...args, '--database-url-file=' + targetFile];
        const options = { env, encoding: 'utf8', windowsHide: true, stdio: 'pipe', timeout: 60000 };
        try { return { status: 0, stdout: execFileSync(process.execPath, command, options) }; }
        catch (error) { if (typeof error.status !== 'number') throw error; return { status: error.status, stdout: error.stdout, stderr: error.stderr }; }
      },
      empty: async checkEmpty => { run('createdb', [...connection, 'wallet_empty']); deploy('wallet_empty'); await checkEmpty(client('wallet_empty')); },
      restore: async (checkRestored, name = 'wallet_restore') => {
        assert.ok(['wallet_restore', 'reconciliation_restore'].includes(name));
        const archive = path.join(directory, name + '.dump');
        run('pg_dump', [...connection, '-d', 'postgres', '-Fc', '--no-owner', '--no-acl', '-f', archive]);
        run('createdb', [...connection, name]);
        run('pg_restore', [...connection, '-d', name, '--exit-on-error', '--no-owner', '--no-acl', archive], { stdio: 'ignore' });
        await checkRestored(client(name));
      },
    });
  } finally {
    for (const prisma of clients) await prisma.$disconnect();
    if (started && fs.existsSync(path.join(cluster, 'postmaster.pid'))) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    const resolved = fs.realpathSync(directory);
    assert.equal(resolved, directory); assert.equal(path.dirname(resolved), tempRoot);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

async function verifyWalletHistory({ prisma, sql, restore }) {
  assert.equal(await prisma.walletEntry.count(), 0, 'Do not invent entries for pre-tracking balances');
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.$executeRaw`SELECT set_config('botlog.wallet_context', '{"kind":"fixture_change","eventId":"fixture","actorDiscordId":"100000000000000001"}', true)`;
    await tx.user.update({ where: { discordId: '100000000000000001' }, data: { cash: { increment: 5 } } });
  });
  const entry = await prisma.walletEntry.findFirst();
  assert.equal(entry.delta, 5n); assert.equal(entry.balance, 105); assert.equal(entry.kind, 'fixture_change');
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.user.update({ where: { discordId: entry.userDiscordId }, data: { cash: { increment: 20 } } });
    throw Error('Injected wallet rollback');
  }), /Injected wallet rollback/);
  assert.equal(await prisma.walletEntry.count(), 1);
  for (const statement of ['UPDATE "WalletEntry" SET delta=delta', 'DELETE FROM "WalletEntry"', 'TRUNCATE "WalletEntry"'])
    await assert.rejects(prisma.$executeRawUnsafe(statement), /cannot be updated/);
  const operation = { kind: 'fixture', eventId: 'fixture', userDiscordId: entry.userDiscordId, result: { paid: true } };
  await prisma.economyOperation.create({ data: operation });
  await assert.rejects(prisma.economyOperation.update({ where: { kind_eventId: { kind: operation.kind, eventId: operation.eventId } }, data: { eventId: 'changed' } }), /immutable/);
  sql(restoreGrantsSql);
  const [permissions] = await prisma.$queryRaw`SELECT has_table_privilege('botlog_app','public."WalletEntry"','UPDATE') AS update,
    has_table_privilege('botlog_app','public."EconomyOperation"','DELETE') AS delete`;
  assert.equal(permissions.update, false); assert.equal(permissions.delete, false);
  await restore(async restored => {
    assert.equal((await restored.walletEntry.findFirst()).delta, 5n);
    await assert.rejects(restored.walletEntry.deleteMany(), /cannot be updated/);
  });
  console.log('PASS: Populated legacy wallets preserved; atomic history, attribution, rollback, immutable identities, role grants and restore verified.');
}
if (require.main === module) withWalletFixture(verifyWalletHistory).catch(error => {
  console.error('Disposable wallet history check failed:', error.code ?? error.name);
  process.exitCode = 1;
});
module.exports = { withWalletFixture, verifyWalletHistory };
