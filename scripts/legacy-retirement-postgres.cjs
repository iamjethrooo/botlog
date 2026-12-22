// Entirely disposable PostgreSQL: validates the destructive cutover, blocking cases and backup restore.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net'), vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const { PrismaClient } = require('@prisma/client');
const { auditLegacyDates } = require('./legacy-date-readiness.cjs');
const root = path.resolve(__dirname, '..'), bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';
const tempRoot = fs.realpathSync(os.tmpdir()), directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-retire-pg-'));
const cluster = path.join(directory, 'cluster'), retirement = '20261202010000_retire_legacy_dates';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG') && !['DATABASE_URL', 'SHADOW_DB_URL', 'NODE_OPTIONS'].includes(key)));
const run = (name, args, options = {}) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
  { encoding: 'utf8', env, windowsHide: true, timeout: 60000, ...options });
const approvals = "SET botlog.legacy_retirement_approved = 'true'; SET botlog.rollback_window_closed = 'true'; SET botlog.backup_verified = 'true';";
function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'packages/api/src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, require(id) {
      if (id === 'node:zlib') return require(id);
    if (id === '../trpc') return load('trpc.ts');
    if (id === '../economy') return load('economy.ts');
    if (id === './economyResult' || id === '../economyResult') return load('economyResult.ts');
    if (id === '../gameplayResponse') return load('gameplayResponse.ts');
      if (id === '../boundedArray') return load('boundedArray.ts');
    if (id === '../guildAccess' || id === '../dashboardActivity') return {};
    if (['zod', '@trpc/server', 'superjson'].includes(id)) return require(id);
    throw Error('Unexpected disposable fixture dependency: ' + id);
  } });
  return exports;
}
async function main() {
  let started = false, prisma;
  try {
    const socket = net.createServer(); await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
    run('initdb', ['-D', cluster, '-U', 'retirement_fixture', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    started = true;
    run('pg_ctl', ['-D', cluster, '-l', path.join(directory, 'postgres.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start'], { stdio: 'ignore' });
    const connection = database => ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', 'retirement_fixture', '-d', database];
    const sql = statement => run('psql', [...connection('postgres'), '-c', statement]);
    fs.cpSync(path.join(root, 'prisma'), path.join(directory, 'prisma'), { recursive: true });
    const pending = path.join(directory, retirement), migrationFolder = path.join(directory, 'prisma/migrations', retirement);
    fs.renameSync(migrationFolder, pending);
    const url = 'postgresql://retirement_fixture@127.0.0.1:' + port + '/postgres?connection_limit=2';
    const migrate = args => execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', ...args], {
      cwd: directory, env: { ...env, DATABASE_URL: url, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' }, stdio: 'ignore', windowsHide: true, timeout: 60000,
    });
    migrate(['deploy']); fs.renameSync(pending, migrationFolder);
    const userId = '123456789012345678';
    sql(`INSERT INTO "User" (id, "discordId", cash, "lastRobDate", "jailTime") VALUES
      ('gap', '${userId}', 100, '1700000000123', '45'),
      ('conflict', '223456789012345678', 75, '1700000000123', '0');
      UPDATE "User" SET "lastRobAt" = to_timestamp(1700000001) WHERE id = 'conflict';
      INSERT INTO "Giveaway" ("giveawayId", prize, "dateStarted", "startedAt", "endsAt", "entryFee") VALUES
      ('rounded', 'Synthetic', '1700000000', to_timestamp(1700000000.123), '1800000000123', '12'),
      ('fee-conflict', 'Synthetic', '1700000000', to_timestamp(1700000000), '1800000000123', '-1');
      INSERT INTO "Reminder" (event, "dateTime", "userId", "timeOffset") VALUES
      ('valid', '2027-01-15T16:00:00+08:00', '${userId}', 8), ('unknown', 'someday', '${userId}', 8);`);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const report = await prisma.$transaction(async tx => { await tx.$executeRaw`SET TRANSACTION READ ONLY`; return auditLegacyDates(tx); });
    assert.equal(report.phase, 'legacy'); assert.equal(report.dataReady, false);
    assert.equal(report.issues['User.lastRobDate'], 1); assert.equal(report.issues['Giveaway.entryFee'], 1); assert.equal(report.issues['Reminder.dateTime'], 1);
    assert.equal(report.issues['Giveaway.dateStarted'], undefined, 'Expected whole-second rounding must not lose typed milliseconds');
    assert.equal(report.backfills['User.lastRobDate'], 1);
    const migration = path.join(migrationFolder, 'migration.sql');
    const apply = approved => run('psql', [...connection('postgres'), ...(approved ? ['-c', approvals] : []), '-f', migration], { stdio: ['ignore', 'pipe', 'pipe'] });
    function blocked(pattern, approved = true) {
      assert.throws(() => apply(approved), error => pattern.test(String(error.stderr)));
      assert.equal(sql(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'lastRobDate'`).trim(), '1');
      assert.equal(sql(`SELECT "lastRobAt" IS NULL FROM "User" WHERE id = 'gap'`).trim(), 't', 'Every failed cutover must roll back its backfills');
      assert.equal(sql(`SELECT to_regclass('"LegacyDateArchive"') IS NULL`).trim(), 't');
    }
    blocked(/retirement blocked/, false);
    blocked(/User rows need/);
    sql(`UPDATE "User" SET "lastRobAt" = to_timestamp(1700000000.123) WHERE id = 'conflict'`);
    blocked(/Giveaway rows need/);
    sql(`UPDATE "Giveaway" SET "entryFee" = '0' WHERE "giveawayId" = 'fee-conflict'`);
    blocked(/Reminder rows need/);
    sql(`UPDATE "Reminder" SET "dateTime" = '2027-01-16T00:00:00Z' WHERE event = 'unknown'`);
    const clean = await prisma.$transaction(async tx => { await tx.$executeRaw`SET TRANSACTION READ ONLY`; return auditLegacyDates(tx); });
    assert.equal(clean.dataReady, true); assert.ok(Object.keys(clean.backfills).length);
    const dump = path.join(directory, 'before-retirement.dump');
    run('pg_dump', ['-h', '127.0.0.1', '-p', String(port), '-U', 'retirement_fixture', '-d', 'postgres', '--format=custom', '--no-owner', '--no-acl', '--file', dump]);
    sql('CREATE DATABASE retirement_restore');
    run('pg_restore', ['-h', '127.0.0.1', '-p', String(port), '-U', 'retirement_fixture', '-d', 'retirement_restore', '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', dump]);
    assert.equal(run('psql', [...connection('retirement_restore'), '-c', `SELECT sum(cash), count(*) FROM "User"`]).trim(), '175|2');
    assert.equal(run('psql', [...connection('retirement_restore'), '-c', `SELECT "lastRobDate" FROM "User" WHERE id = 'gap'`]).trim(), '1700000000123');
    const targetFile = path.join(directory, 'explicit-target-url.txt'); fs.writeFileSync(targetFile, url, { mode: 0o600 });
    const cutover = () => execFileSync(process.execPath, [path.join(root, 'scripts/legacy-date-cutover.cjs'), '--database-url-file', targetFile,
      '--apply-approved', '--rollback-window-closed', '--backup-verified', '--services-stopped'], {
      env: { ...env, BOTLOG_POSTGRES_BIN: bin, DATABASE_URL: 'postgresql://wrong@127.0.0.1:1/wrong' }, stdio: 'pipe', windowsHide: true, timeout: 120000,
    });
    cutover();
    // Reproduce a committed SQL transaction whose history-recording step was interrupted.
    sql(`DELETE FROM "_prisma_migrations" WHERE migration_name = '${retirement}'`);
    cutover();
    assert.equal(sql(`SELECT count(*) FROM "_prisma_migrations" WHERE migration_name = '${retirement}' AND finished_at IS NOT NULL`).trim(), '1');
    cutover(); // A retry after history recording must not repeat the destructive SQL.
    assert.equal(sql(`SELECT count(*) FROM information_schema.columns WHERE table_name IN ('User','Giveaway','Reminder') AND column_name IN ('lastMessageDate','lastRobDate','lastHeistDate','lastCoinFlipDate','lastBodyguardDate','jailTime','dateStarted','endsAt','entryFee','dateTime')`).trim(), '0');
    assert.equal(await prisma.legacyDateArchive.count(), 6);
    const archived = await prisma.legacyDateArchive.findUnique({ where: { entity_recordId: { entity: 'User', recordId: 'gap' } } });
    assert.equal(archived.legacy.lastRobDate, '1700000000123'); assert.equal(archived.legacy.jailTime, '45');
    assert.equal(archived.legacy.cash, undefined);
    assert.equal((await prisma.user.findUnique({ where: { id: 'gap' } })).lastRobAt.getTime(), 1700000000123);
    assert.equal((await prisma.user.findUnique({ where: { id: 'gap' } })).jailDurationSeconds, 45);
    assert.equal((await prisma.giveaway.findUnique({ where: { giveawayId: 'rounded' } })).startedAt.getTime(), 1700000000123);
    assert.equal(await prisma.scheduledPost.count({ where: { kind: 'REMINDER' } }), 2);
    await assert.rejects(prisma.legacyDateArchive.deleteMany(), /read-only/);
    assert.equal(await prisma.legacyDateArchive.count(), 6);
    assert.equal((await auditLegacyDates(prisma)).phase, 'retired');
    const ctx = { prisma, session: null, botAuthenticated: true };
    const user = load('routers/user.ts').userRouter.createCaller(ctx);
    const updated = await user.updateLastRobDate({ id: userId, date: '1700000000456' });
    assert.equal(updated.lastRobDate.lastRobAt.getTime(), 1700000000456); assert.equal(updated.lastRobDate.lastRobDate, '1700000000456');
    assert.equal((await user.getUserById({ id: userId })).user.lastRobDate, '1700000000456');
    const giveaways = load('routers/giveaway.ts').giveawayRouter.createCaller(ctx);
    const created = await giveaways.create({ giveawayId: 'new-giveaway', messageId: 'new-giveaway', hostId: userId, prize: 'Fixture', entryFee: '2', numOfWinners: 1, numOfEntries: 1, dateStarted: '1700000000', endsAt: new Date(Date.now() + 600000) });
    assert.equal(created.entryFeeCoins, 2); assert.equal(created.entryFee, '2'); assert.equal(created.dateStarted, '1700000000');
    const reminders = load('routers/reminder.ts').reminderRouter.createCaller(ctx);
    const reminder = await reminders.create({ userId, event: 'new', description: null, dateTime: '2027-01-17T16:00:00+08:00', repeat: null, timeOffset: 8 });
    assert.equal(reminder.reminder.dateTime, '2027-01-17T08:00:00.000Z');
    assert.equal(sql(`SELECT sum(cash), count(*) FROM "User"`).trim(), '175|2');
    console.log('PASS: nonempty approval gate, conflict blocking, transaction rollback, explicit-target cutover command, exact archives, safe backfills, giveaway precision, repaired reminders, backup restore, immutable archive, and typed-only runtime with compatible API aliases.');
  } finally {
    if (prisma) await prisma.$disconnect();
    if (started && fs.existsSync(path.join(cluster, 'postmaster.pid'))) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    const resolved = fs.realpathSync(directory); assert.equal(path.dirname(resolved), tempRoot); assert.equal(resolved, directory);
    fs.chmodSync(resolved, 0o700); fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
