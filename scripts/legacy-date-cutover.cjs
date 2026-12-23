// Explicitly approved maintenance command. Never reads .env or defaults to an application database.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { auditLegacyDates, codeReferences } = require('./legacy-date-readiness.cjs');
const migrationName = '20261202010000_retire_legacy_dates';
const requiredFlags = ['--apply-approved', '--rollback-window-closed', '--backup-verified', '--services-stopped'];
const usage = 'node scripts/legacy-date-cutover.cjs --database-url-file C:/private/reviewed-target.txt ' + requiredFlags.join(' ');
class CutoverError extends Error {}

function cutoverArguments(args) {
  if (requiredFlags.some(flag => !args.includes(flag))) throw new CutoverError('No database changes made. Required confirmations: ' + requiredFlags.join(', '));
  const index = args.indexOf('--database-url-file');
  if (index < 0 || !args[index + 1]) throw new CutoverError('An explicit --database-url-file is required.');
  const allowed = new Set([...requiredFlags, '--database-url-file', args[index + 1]]);
  if (args.some(argument => !allowed.has(argument))) throw new CutoverError('Unexpected argument. Use: ' + usage);
  return args[index + 1];
}
function targetConnection(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!/^postgres(ql)?:\/\/[^\r\n]+$/.test(text)) throw new CutoverError('The target file must contain only a reviewed PostgreSQL URL.');
  const url = new URL(text);
  if (!url.hostname || !url.username || url.pathname.length < 2) throw new CutoverError('The reviewed URL needs a host, user, and database.');
  const accepted = new Set(['schema', 'sslmode', 'channel_binding', 'connect_timeout', 'connection_limit', 'pool_timeout', 'pgbouncer']);
  if ([...url.searchParams.keys()].some(key => !accepted.has(key))) throw new CutoverError('Unsupported connection option. Review this target with the operator instead of weakening connection settings.');
  if (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public') throw new CutoverError('This application cutover expects the public schema.');
  const sslmode = url.searchParams.get('sslmode') ?? 'prefer';
  if (!['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(sslmode)) throw new CutoverError('Invalid sslmode.');
  const channelBinding = url.searchParams.get('channel_binding') ?? 'prefer';
  if (!['disable', 'prefer', 'require'].includes(channelBinding)) throw new CutoverError('Invalid channel binding mode.');
  const timeout = url.searchParams.get('connect_timeout') ?? '10';
  if (!/^\d{1,3}$/.test(timeout) || Number(timeout) < 1) throw new CutoverError('Invalid connection timeout.');
  return { url: text, postgres: {
    PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGSSLMODE: sslmode, PGCHANNELBINDING: channelBinding, PGCONNECT_TIMEOUT: timeout, PGAPPNAME: 'botlog-legacy-retirement',
  } };
}
async function main() {
  const file = cutoverArguments(process.argv.slice(2));
  const target = targetConnection(file);
  const root = path.resolve(__dirname, '..');
  if (codeReferences(root).length) throw new CutoverError('Application storage still references old fields. Complete and test the code cleanup first.');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: target.url } } });
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG') && !['DATABASE_URL', 'SHADOW_DB_URL', 'NODE_OPTIONS'].includes(key)));
  const tempRoot = fs.realpathSync(os.tmpdir()), directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-date-cutover-'));
  const schemaDirectory = path.join(directory, 'prisma');
  const engine = path.join(root, 'node_modules/prisma/build/index.js');
  const engineEnv = { ...cleanEnv, DATABASE_URL: target.url, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' };
  function migrate(args, action) {
    try { execFileSync(process.execPath, [engine, 'migrate', ...args], { cwd: directory, env: engineEnv, stdio: 'pipe', windowsHide: true, timeout: 120000 }); }
    catch { throw new CutoverError(action + ' failed. Services must remain stopped; inspect migration history for the explicitly selected target. Connection details and database rows were not printed.'); }
  }
  try {
    fs.mkdirSync(schemaDirectory);
    fs.copyFileSync(path.join(root, 'prisma/schema.prisma'), path.join(schemaDirectory, 'schema.prisma'));
    const migrations = path.join(schemaDirectory, 'migrations'); fs.mkdirSync(migrations);
    const source = path.join(root, 'prisma/migrations');
    fs.copyFileSync(path.join(source, 'migration_lock.toml'), path.join(migrations, 'migration_lock.toml'));
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name < migrationName) fs.cpSync(path.join(source, entry.name), path.join(migrations, entry.name), { recursive: true });
    }
    // Additive prerequisite migrations remain applied if later readiness checks block retirement.
    migrate(['deploy'], 'Prerequisite migration');
    const report = await prisma.$transaction(async tx => { await tx.$executeRaw`SET TRANSACTION READ ONLY`; return auditLegacyDates(tx); }, { timeout: 120000, isolationLevel: 'RepeatableRead' });
    if (!['legacy', 'retired'].includes(report.phase) || (report.phase === 'legacy' && !report.dataReady)) {
      console.error(JSON.stringify({ phase: report.phase, issues: report.issues, backfills: report.backfills }));
      throw new CutoverError('Retirement blocked by readiness checks. No legacy columns were removed. Prerequisite migrations may already be applied.');
    }
    fs.cpSync(path.join(source, migrationName), path.join(migrations, migrationName), { recursive: true });
    if (report.phase === 'legacy') {
      const original = fs.readFileSync(path.join(migrations, migrationName, 'migration.sql'), 'utf8');
      if (!original.startsWith('BEGIN;')) throw new CutoverError('The reviewed retirement migration must begin with a transaction.');
      // All approvals live inside the same transaction, including on transaction-pooled connections.
      const approvedSql = original.replace('BEGIN;', `BEGIN;
SET LOCAL botlog.legacy_retirement_approved = 'true';
SET LOCAL botlog.rollback_window_closed = 'true';
SET LOCAL botlog.backup_verified = 'true';`);
      const approvedFile = path.join(directory, 'approved-cutover.sql'); fs.writeFileSync(approvedFile, approvedSql);
      const bin = process.env.BOTLOG_POSTGRES_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/15/bin' : '');
      const executable = bin ? path.join(bin, process.platform === 'win32' ? 'psql.exe' : 'psql') : 'psql';
      try { execFileSync(executable, ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-f', approvedFile], { env: { ...cleanEnv, ...target.postgres }, stdio: 'pipe', windowsHide: true, timeout: 120000 }); }
      catch { throw new CutoverError('Guarded retirement failed. Keep services stopped and re-run readiness to confirm whether the transaction committed before the connection ended. No raw connection errors were printed.'); }
    }
    const recorded = await prisma.$queryRaw`SELECT finished_at FROM "_prisma_migrations" WHERE migration_name = ${migrationName} AND rolled_back_at IS NULL AND finished_at IS NOT NULL`;
    if (!recorded.length) migrate(['resolve', '--applied', migrationName], 'Recording the completed retirement');
    if ((await auditLegacyDates(prisma)).phase !== 'retired') throw new CutoverError('Retirement could not be confirmed. Keep services stopped and inspect the selected target.');
    console.log('Retirement confirmed and migration history recorded. Old raw values are archived. Start only the matching typed-field application release.');
  } finally {
    await prisma.$disconnect();
    const resolved = fs.realpathSync(directory); assert.equal(path.dirname(resolved), tempRoot); assert.equal(resolved, directory);
    fs.chmodSync(resolved, 0o700); fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
module.exports = { cutoverArguments, targetConnection };
if (require.main === module) main().catch(error => {
  console.error(error instanceof CutoverError ? error.message : 'Cutover could not be confirmed. Keep services stopped and inspect the explicit target and migration history. Connection details and database rows were not printed.');
  process.exitCode = 1;
});
