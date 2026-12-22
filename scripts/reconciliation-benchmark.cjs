// Synthetic scale rehearsal only. Never accepts an existing database or backup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { PrismaClient } = require('@prisma/client');
const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');

const root = path.resolve(__dirname, '..');
const bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.toUpperCase().startsWith('PG') && !['DATABASE_URL', 'SHADOW_DB_URL', 'NODE_OPTIONS'].includes(key)));
const rounded = number => Number(number.toFixed(2));
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { samples: samples.length, minMs: rounded(sorted[0]), medianMs: rounded(sorted[Math.floor(sorted.length / 2)]), maxMs: rounded(sorted.at(-1)) };
}

async function main() {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-reconciliation-scale-'));
  const cluster = path.join(directory, 'cluster');
  const run = (name, args, options = {}) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
    { env, windowsHide: true, encoding: 'utf8', timeout: 60000, ...options });
  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const connection = ['-h', '127.0.0.1', '-p', String(port), '-U', 'reconciliation_scale'];
  const url = database => `postgresql://reconciliation_scale@127.0.0.1:${port}/${database}?connection_limit=3`;
  const sql = (database, statement) => run('psql', ['-X', '-qAt', '-w', ...connection, '-d', database, '-v', 'ON_ERROR_STOP=1', '-c', statement]);
  const wallets = 10000, movementsPerWallet = 100;
  let started = false, source, restored;
  try {
    run('initdb', ['-D', cluster, '-U', 'reconciliation_scale', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    started = true;
    run('pg_ctl', ['-D', cluster, '-l', path.join(directory, 'postgres.log'), '-o', '-h 127.0.0.1 -c timezone=UTC -p ' + port, '-w', 'start'], { stdio: 'ignore' });
    run('createdb', [...connection, 'scale_source']);
    run('createdb', [...connection, 'scale_restore']);
    fs.cpSync(path.join(root, 'prisma'), path.join(directory, 'prisma'), { recursive: true });
    execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: directory, env: { ...env, DATABASE_URL: url('scale_source'), SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' },
      windowsHide: true, timeout: 60000, stdio: 'ignore',
    });
    source = new PrismaClient({ datasources: { db: { url: url('scale_source') } } });
    // Wallet opening entries use the real trigger. Historical fixture movements
    // are net-zero pairs; skip only Wrapped staging capture during this bulk seed.
    // These changes are possible only in this script's disposable synthetic DB.
    sql('scale_source', `BEGIN;
      INSERT INTO "User" (id,"discordId",cash)
        SELECT 'scale-'||n, (900000000000000000::bigint+n)::text, 1000 FROM generate_series(1,${wallets}) n;
      ALTER TABLE "WalletEntry" DISABLE TRIGGER "WalletEntry_wrapped";
      INSERT INTO "WalletEntry" ("userDiscordId",delta,balance,kind,"createdAt")
        SELECT (900000000000000000::bigint+u)::text, CASE WHEN m%2=1 THEN 1 ELSE -1 END,
          CASE WHEN m%2=1 THEN 1001 ELSE 1000 END, 'scale_history',
          '2026-01-01'::timestamptz + m*interval '1 minute'
        FROM generate_series(1,${wallets}) u CROSS JOIN generate_series(1,${movementsPerWallet}) m;
      ALTER TABLE "WalletEntry" ENABLE TRIGGER "WalletEntry_wrapped";
      COMMIT; ANALYZE;`);
    const captureStart = performance.now();
    const capture = await captureWalletBaseline(source);
    const baselineMs = rounded(performance.now() - captureStart);
    assert.equal(capture.capture.walletCount, String(wallets));
    assert.equal(capture.capture.ledgerEntries, String(wallets * (movementsPerWallet + 1)));
    const archive = path.join(directory, 'synthetic.dump');
    const dumpStart = performance.now();
    run('pg_dump', [...connection, '-d', 'scale_source', '-Fc', '--no-owner', '--no-acl', '-f', archive]);
    const backupMs = rounded(performance.now() - dumpStart);
    const restoreStart = performance.now();
    run('pg_restore', [...connection, '-d', 'scale_restore', '--exit-on-error', '--no-owner', '--no-acl', archive], { stdio: 'ignore' });
    const restoreMs = rounded(performance.now() - restoreStart);
    restored = new PrismaClient({ datasources: { db: { url: url('scale_restore') } } });
    // Connect before measuring; no ANALYZE yet, as with a newly restored dump.
    await restored.$connect();
    const check = async () => {
      const start = performance.now();
      const report = await checkWalletBalances(restored);
      assert.equal(report.healthy, true); assert.equal(report.checkedWallets, String(wallets));
      return performance.now() - start;
    };
    const firstAfterRestoreMs = rounded(await check());
    sql('scale_restore', 'ANALYZE');
    const checks = [];
    for (let i = 0; i < 5; i++) checks.push(await check());
    const scoped = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      const report = await checkWalletBalances(restored, { userDiscordId: '900000000000000001' });
      assert.equal(report.healthy, true); assert.equal(report.checkedWallets, '1');
      scoped.push(performance.now() - start);
    }
    const transfers = async () => {
      const times = [];
      for (let i = 0; i < 30; i++) {
        const start = performance.now();
        await restored.$transaction(async tx => {
          await tx.user.update({ where: { discordId: '900000000000000001' }, data: { cash: { decrement: 1 } } });
          await tx.user.update({ where: { discordId: '900000000000000002' }, data: { cash: { increment: 1 } } });
        });
        times.push(performance.now() - start);
      }
      return times;
    };
    const paymentsAlone = await transfers();
    const [paymentsDuringChecks, concurrentChecks] = await Promise.all([
      transfers(), (async () => { const times = []; for (let i = 0; i < 5; i++) times.push(await check()); return times; })(),
    ]);
    await check();
    // Preserve a known 100-wallet discrepancy after restore to exercise bounded reports.
    sql('scale_restore', `BEGIN;
      ALTER TABLE "User" DISABLE TRIGGER botlog_wallet_history;
      UPDATE "User" SET cash=cash+1 WHERE "discordId"::bigint BETWEEN 900000000000000001 AND 900000000000000100;
      ALTER TABLE "User" ENABLE TRIGGER botlog_wallet_history;
      COMMIT;`);
    const driftStart = performance.now();
    const drift = await checkWalletBalances(restored, { limit: 10 });
    const driftMs = rounded(performance.now() - driftStart);
    assert.equal(drift.mismatchCount, '100'); assert.equal(drift.differences.length, 10); assert.equal(drift.truncated, true);
    assert.ok(drift.differences.every(row => row.difference === '1'));
    assert.equal(await restored.walletReconciliationRun.count(), 0);
    const [database] = await restored.$queryRaw`SELECT version() AS version, pg_database_size(current_database())::text AS bytes,
      current_setting('shared_buffers') AS "sharedBuffers", current_setting('work_mem') AS "workMem",
      current_setting('max_parallel_workers_per_gather') AS "maxParallelWorkersPerGather"`;
    console.log(JSON.stringify({ fixture: 'synthetic restored scale database; not a production performance estimate',
      wallets, ledgerEntriesAtCapture: capture.capture.ledgerEntries, movementsPerWallet,
      node: process.version, cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, totalMemoryGiB: rounded(os.totalmem() / 1024 ** 3),
      database, archiveBytes: fs.statSync(archive).size, baselineMs, backupMs, restoreMs, firstAfterRestoreMs,
      fullChecksAfterAnalyze: summarize(checks), scopedChecksAfterAnalyze: summarize(scoped),
      paymentsAlone: summarize(paymentsAlone), paymentsDuringChecks: summarize(paymentsDuringChecks),
      concurrentFullChecks: summarize(concurrentChecks), driftCheck: { ms: driftMs, mismatchCount: drift.mismatchCount, returned: drift.differences.length },
      savedReports: 0, result: 'Restored baseline and history reconcile; concurrent payments remain consistent; injected drift is reported without repair.' }, null, 2));
  } finally {
    if (source) await source.$disconnect();
    if (restored) await restored.$disconnect();
    if (started && fs.existsSync(path.join(cluster, 'postmaster.pid'))) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    const resolved = fs.realpathSync(directory);
    assert.equal(resolved, directory); assert.equal(path.dirname(resolved), tempRoot);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
if (require.main === module) main().catch(error => {
  console.error('Disposable reconciliation benchmark failed:', error.code ?? error.name);
  process.exitCode = 1;
});
