// Explicit operator target only: never select a target from .env or ambient variables.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { readReleaseMigrations, validateMigrationHistory } = require('../docker/migration-history.cjs');

class ReconciliationError extends Error {}
const serialize = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item));

async function captureWalletBaseline(prisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(715681, 2)`;
    const existing = await tx.walletBaselineCapture.findUnique({ where: { key: 'v1' } });
    if (existing) return serialize({ created: false, capture: existing });
    // One statement observes balances and ledger totals at exactly the same snapshot.
    // Anchor totals, not an ID cutoff: sequence allocation is not commit order.
    const [capture] = await tx.$queryRaw`
      WITH point AS (SELECT statement_timestamp()::timestamptz(3) AS "capturedAt", pg_current_snapshot()::text AS snapshot),
      ledger AS (SELECT "userDiscordId", SUM(delta)::numeric AS delta, COUNT(*) AS entries FROM "WalletEntry" GROUP BY "userDiscordId"),
      inserted AS (
        INSERT INTO "WalletBaseline" ("userDiscordId", balance, "ledgerDelta", "ledgerEntries", active)
        SELECT COALESCE(u."discordId", l."userDiscordId"), COALESCE(u.cash, 0), COALESCE(l.delta, 0),
          COALESCE(l.entries, 0), u."discordId" IS NOT NULL
        FROM "User" u FULL JOIN ledger l ON l."userDiscordId" = u."discordId"
        RETURNING "userDiscordId", active, "ledgerEntries"
      )
      SELECT p."capturedAt", p.snapshot, COUNT(i."userDiscordId") AS "walletCount",
        COUNT(i."userDiscordId") FILTER (WHERE i.active) AS "activeWallets",
        COALESCE(SUM(i."ledgerEntries"), 0)::bigint AS "ledgerEntries"
      FROM point p LEFT JOIN inserted i ON TRUE GROUP BY p."capturedAt", p.snapshot`;
    await tx.walletBaselineCapture.create({ data: { key: 'v1', ...capture } });
    return serialize({ created: true, capture: { key: 'v1', ...capture } });
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 });
}

async function checkWalletBalances(prisma, { record = false, userDiscordId = null, limit = 100 } = {}) {
  if (typeof record !== 'boolean' || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (userDiscordId !== null && !/^\d{17,20}$/.test(userDiscordId)))
    throw new ReconciliationError('Choose an optional Discord user ID and a difference limit from 1 to 100');
  return prisma.$transaction(async tx => {
    if (!record) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const capture = await tx.walletBaselineCapture.findUnique({ where: { key: 'v1' } });
    if (!capture) throw new ReconciliationError('No wallet baseline exists; review and explicitly capture it before checking');
    const [report] = await tx.$queryRaw`
      WITH ledger AS (
        SELECT "userDiscordId", SUM(delta)::numeric AS delta, COUNT(*) AS entries
        FROM "WalletEntry" WHERE (${userDiscordId}::text IS NULL OR "userDiscordId" = ${userDiscordId}) GROUP BY "userDiscordId"
      ), identities AS (
        SELECT "userDiscordId" AS id FROM "WalletBaseline" UNION SELECT "discordId" FROM "User" UNION SELECT "userDiscordId" FROM ledger
      ), compared AS (
        SELECT i.id AS "userDiscordId", u."discordId" IS NOT NULL AS active, b."userDiscordId" IS NOT NULL AS "baselinePresent",
          COALESCE(u.cash, 0)::numeric AS actual,
          COALESCE(b.balance, 0)::numeric + COALESCE(l.delta, 0) - COALESCE(b."ledgerDelta", 0) AS expected,
          COALESCE(l.entries, 0) AS "ledgerEntries", COALESCE(b."ledgerEntries", 0) AS "baselineEntries"
        FROM identities i LEFT JOIN "User" u ON u."discordId" = i.id
          LEFT JOIN "WalletBaseline" b ON b."userDiscordId" = i.id LEFT JOIN ledger l ON l."userDiscordId" = i.id
        WHERE (${userDiscordId}::text IS NULL OR i.id = ${userDiscordId})
      ), assessed AS (
        SELECT *, array_remove(ARRAY[
          CASE WHEN actual <> expected THEN 'balance_mismatch' END,
          CASE WHEN "ledgerEntries" < "baselineEntries" THEN 'history_missing' END,
          CASE WHEN active AND NOT "baselinePresent" AND "ledgerEntries" = 0 THEN 'missing_opening_history' END
        ], NULL) AS reasons FROM compared
      ), mismatches AS (SELECT * FROM assessed WHERE cardinality(reasons) > 0),
      sample AS (
        SELECT "userDiscordId", active, "baselinePresent", actual::text, expected::text, (actual - expected)::text AS difference,
          "ledgerEntries"::text, "baselineEntries"::text, reasons
        FROM mismatches ORDER BY "userDiscordId" LIMIT ${limit}
      )
      SELECT statement_timestamp()::timestamptz(3) AS "checkedAt", pg_current_snapshot()::text AS snapshot,
        (SELECT COUNT(*)::text FROM assessed) AS "checkedWallets",
        (SELECT COUNT(*)::text FROM assessed WHERE active) AS "activeWallets",
        (SELECT COUNT(*)::text FROM mismatches) AS "mismatchCount",
        COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s."userDiscordId") FROM sample s), '[]'::jsonb) AS differences`;
    if (userDiscordId && report.checkedWallets === '0') throw new ReconciliationError('The requested wallet has no balance, baseline or retained history');
    const truncated = BigInt(report.mismatchCount) > BigInt(report.differences.length);
    let runId = null;
    if (record) {
      runId = randomUUID();
      await tx.walletReconciliationRun.create({ data: { id: runId, captureKey: capture.key, ...report,
        checkedWallets: BigInt(report.checkedWallets), activeWallets: BigInt(report.activeWallets),
        mismatchCount: BigInt(report.mismatchCount), userDiscordId, truncated } });
    }
    return serialize({ ...report, baselineCapturedAt: capture.capturedAt, userDiscordId,
      healthy: report.mismatchCount === '0', truncated, runId });
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 });
}

function parseOptions(args) {
  const [action, ...options] = args;
  const allowed = new Set(['database-url-file', 'approved-baseline', 'record', 'user', 'limit']);
  const values = new Map();
  for (const option of options) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(option);
    if (!match || !allowed.has(match[1]) || values.has(match[1])) throw new ReconciliationError('Invalid or duplicate reconciliation option');
    values.set(match[1], match[2] ?? true);
  }
  if (!['baseline', 'check'].includes(action) || typeof values.get('database-url-file') !== 'string' || !values.get('database-url-file'))
    throw new ReconciliationError('Use baseline or check with --database-url-file=PRIVATE_FILE');
  if (action === 'baseline') {
    if (values.get('approved-baseline') !== true) throw new ReconciliationError('Baseline capture requires --approved-baseline after reviewing the target and starting balances');
    if (['record', 'user', 'limit'].some(key => values.has(key))) throw new ReconciliationError('Baseline capture always covers all wallets; check options are not accepted');
  } else {
    if (values.has('approved-baseline') || (values.has('record') && values.get('record') !== true) ||
        (values.has('user') && !/^\d{17,20}$/.test(values.get('user'))) ||
        (values.has('limit') && !/^(?:[1-9]\d?|100)$/.test(values.get('limit'))))
      throw new ReconciliationError('Check accepts --record, --user=DISCORD_ID and --limit=1..100');
  }
  return { action, file: values.get('database-url-file'), check: { record: values.has('record'),
    userDiscordId: values.get('user') ?? null, limit: values.has('limit') ? Number(values.get('limit')) : 100 } };
}

async function main(args) {
  const options = parseOptions(args);
  const target = fs.readFileSync(options.file, 'utf8').trim();
  const url = new URL(target);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new ReconciliationError('Expected an explicit PostgreSQL target');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: target } } });
  try {
    const migrations = await prisma.$queryRaw`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
      FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`;
    validateMigrationHistory(readReleaseMigrations(), migrations);
    const result = options.action === 'baseline' ? await captureWalletBaseline(prisma) : await checkWalletBalances(prisma, options.check);
    console.log(JSON.stringify(result, null, 2));
    return result.healthy === false ? 2 : 0;
  } finally { await prisma.$disconnect(); }
}
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
  console.error(error instanceof ReconciliationError ? error.message :
    'Reconciliation failed. Check the explicit target, migration version and private operator diagnostics. No connection details were printed.');
  process.exitCode = 1;
});
module.exports = { captureWalletBaseline, checkWalletBalances, parseOptions, main };
