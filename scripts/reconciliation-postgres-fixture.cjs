const assert = require('node:assert/strict');
const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');
const { restoreGrantsSql } = require('../docker/database-grants.cjs');

// Fault injection is confined to audit-postgres.cjs's throwaway loopback cluster.
async function verifyReconciliation({ prisma, sql, restore, cli }) {
  const legacy = '923456789012345670', closed = '923456789012345671', late = '923456789012345672';
  const newer = '923456789012345673', recreated = '923456789012345674', zero = '923456789012345675';
  await assert.rejects(checkWalletBalances(prisma), /No wallet baseline/);
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('ALTER TABLE "User" DISABLE TRIGGER botlog_wallet_history');
    await tx.user.createMany({ data: [{ discordId: legacy, cash: 1000 }, { discordId: closed, cash: 70 }, { discordId: zero, cash: 0 }] });
    await tx.$executeRawUnsafe('ALTER TABLE "User" ENABLE TRIGGER botlog_wallet_history');
  });
  await prisma.user.delete({ where: { discordId: closed } });
  await prisma.user.create({ data: { discordId: late, cash: -11 } });
  await prisma.walletEntry.createMany({ data: [7n, -7n].map(delta => ({ userDiscordId: late, delta, balance: -11, kind: 'fixture-net-zero' })) });

  let failCapture = true;
  prisma.$use(async (params, next) => {
    if (failCapture && params.model === 'WalletBaselineCapture' && params.action === 'create') throw Error('Injected capture failure');
    return next(params);
  });
  await assert.rejects(captureWalletBaseline(prisma), /Injected capture failure/);
  failCapture = false;
  assert.equal(await prisma.walletBaseline.count(), 0, 'A failed seal must roll back all anchors');
  assert.equal(await prisma.walletBaselineCapture.count(), 0);
  await assert.rejects(prisma.walletBaseline.create({ data: { userDiscordId: legacy, balance: 1000, ledgerDelta: 0, ledgerEntries: 0n, active: true } }),
    /Foreign key constraint/, 'Unsealed orphan anchors cannot commit');

  let ready, release;
  const waiting = new Promise(resolve => { ready = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const writer = prisma.$transaction(async tx => {
    await tx.user.update({ where: { discordId: late }, data: { cash: { increment: 6 } } });
    ready(); await gate;
  }, { timeout: 30000 });
  let captured;
  try {
    await waiting;
    // This higher sequence ID commits first. Capturing by MAX(id) would lose +6.
    await prisma.user.create({ data: { discordId: newer, cash: 4 } });
    const captures = await Promise.all([captureWalletBaseline(prisma), captureWalletBaseline(prisma)]);
    assert.equal(captures.filter(result => result.created).length, 1);
    assert.deepEqual(captures[0].capture, captures[1].capture);
    captured = captures[0].capture;
    const anchor = await prisma.walletBaseline.findUnique({ where: { userDiscordId: late } });
    assert.equal(anchor.balance, -11);
    assert.equal(anchor.ledgerDelta.toString(), '-11');
  } finally { release(); await writer; }
  assert.equal((await checkWalletBalances(prisma)).healthy, true);
  const legacyAnchor = await prisma.walletBaseline.findUnique({ where: { userDiscordId: legacy } });
  assert.equal(legacyAnchor.balance, 1000);
  assert.equal(legacyAnchor.ledgerDelta.toString(), '0');
  const deletedAnchor = await prisma.walletBaseline.findUnique({ where: { userDiscordId: closed } });
  assert.equal(deletedAnchor.balance, 0);
  assert.equal(deletedAnchor.active, false);
  assert.equal(deletedAnchor.ledgerDelta.toString(), '-70');
  await prisma.user.update({ where: { discordId: legacy }, data: { cash: { decrement: 25 } } });
  await prisma.user.create({ data: { discordId: recreated, cash: 12 } });
  await prisma.user.delete({ where: { discordId: recreated } });
  assert.equal((await checkWalletBalances(prisma)).healthy, true);
  await prisma.user.create({ data: { discordId: recreated, cash: 8 } });
  assert.equal((await checkWalletBalances(prisma)).healthy, true);
  assert.equal(await prisma.walletReconciliationRun.count(), 0, 'Default checks never save history');
  assert.equal(cli(['check']).status, 0);
  const duplicateCapture = cli(['baseline', '--approved-baseline']);
  assert.equal(duplicateCapture.status, 0);
  assert.equal(JSON.parse(duplicateCapture.stdout).created, false);

  // Validate both the runtime grants and owner-level immutable history triggers.
  sql(restoreGrantsSql);
  for (const table of ['WalletBaseline', 'WalletBaselineCapture', 'WalletReconciliationRun']) {
    const [permissions] = await prisma.$queryRaw`SELECT has_table_privilege('botlog_app', ${'public."' + table + '"'}, 'SELECT') AS read,
      has_table_privilege('botlog_app', ${'public."' + table + '"'}, 'INSERT') AS write`;
    assert.equal(permissions.read, true); assert.equal(permissions.write, false);
    for (const verb of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      const statement = verb === 'UPDATE' ? `UPDATE "${table}" SET "captureKey" = 'v1'` :
        verb === 'DELETE' ? `DELETE FROM "${table}"` : `TRUNCATE "${table}" CASCADE`;
      // Capture has key instead of captureKey; even empty run tables reject statement mutation.
      await assert.rejects(prisma.$executeRawUnsafe(table === 'WalletBaselineCapture' && verb === 'UPDATE'
        ? 'UPDATE "WalletBaselineCapture" SET key = key' : statement), /cannot be updated/);
    }
  }
  await assert.rejects(prisma.walletBaseline.create({ data: { userDiscordId: recreated, balance: 8, ledgerDelta: 8, ledgerEntries: 1n, active: true } }), /already sealed/);
  const app = { $transaction: (fn, options) => prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app'); return fn(tx);
  }, options) };
  assert.equal((await checkWalletBalances(app)).healthy, true);
  await assert.rejects(checkWalletBalances(app, { record: true }), /permission denied/);
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
    await tx.user.update({ where: { discordId: newer }, data: { cash: { increment: 3 } } });
  });
  assert.equal((await checkWalletBalances(prisma)).healthy, true, 'Baseline grants must not break normal wallet recording');
  console.log('PASS: Reconciliation atomic capture/rollback, legacy offsets, late commits, concurrent captures, wallet lifecycle and role/immutability guards.');

  // Deliberate corruption, only in the disposable fixture, must be visible and never repaired.
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('ALTER TABLE "User" DISABLE TRIGGER botlog_wallet_history');
    await tx.user.update({ where: { discordId: legacy }, data: { cash: { increment: 9 } } });
    await tx.user.update({ where: { discordId: newer }, data: { cash: { decrement: 2 } } });
    await tx.user.create({ data: { discordId: '923456789012345676', cash: 0 } });
    await tx.$executeRawUnsafe('ALTER TABLE "User" ENABLE TRIGGER botlog_wallet_history');
    await tx.$executeRawUnsafe('ALTER TABLE "WalletEntry" DISABLE TRIGGER "WalletEntry_append_only"');
    await tx.walletEntry.deleteMany({ where: { userDiscordId: late, kind: 'fixture-net-zero' } });
    await tx.$executeRawUnsafe('ALTER TABLE "WalletEntry" ENABLE TRIGGER "WalletEntry_append_only"');
  });
  const before = await prisma.user.findMany({ orderBy: { discordId: 'asc' } });
  const report = await checkWalletBalances(prisma);
  assert.equal(report.healthy, false); assert.equal(report.mismatchCount, '4');
  const cliReport = cli(['check', '--limit=1']);
  assert.equal(cliReport.status, 2);
  assert.equal(JSON.parse(cliReport.stdout).mismatchCount, '4');
  assert.equal(JSON.parse(cliReport.stdout).truncated, true);
  assert.equal(report.differences.find(row => row.userDiscordId === legacy).difference, '9');
  assert.equal(report.differences.find(row => row.userDiscordId === newer).difference, '-2');
  assert.deepEqual(report.differences.find(row => row.userDiscordId === late).reasons, ['history_missing']);
  assert.deepEqual(report.differences.find(row => row.userDiscordId === '923456789012345676').reasons, ['missing_opening_history']);
  assert.equal((await checkWalletBalances(prisma, { limit: 1 })).truncated, true);
  const scoped = await checkWalletBalances(prisma, { userDiscordId: newer, record: true });
  assert.equal(scoped.checkedWallets, '1'); assert.equal(scoped.differences[0].difference, '-2');
  await assert.rejects(checkWalletBalances(prisma, { userDiscordId: '999999999999999999' }), /no balance/);
  const saved = await checkWalletBalances(prisma, { record: true });
  assert.equal(saved.mismatchCount, '4');
  const run = await prisma.walletReconciliationRun.findUnique({ where: { id: saved.runId } });
  assert.deepEqual(run.differences, saved.differences);
  assert.equal(run.userDiscordId, null); assert.equal(run.mismatchCount, 4n);
  assert.deepEqual((await captureWalletBaseline(prisma)).capture, captured, 'Recapture must never hide a discrepancy');
  assert.deepEqual(await prisma.user.findMany({ orderBy: { discordId: 'asc' } }), before);
  await restore(async restored => {
    const replay = await checkWalletBalances(restored);
    assert.deepEqual(replay.differences, saved.differences);
    assert.deepEqual((await captureWalletBaseline(restored)).capture, captured);
    assert.equal(await restored.walletReconciliationRun.count(), 2);
    await assert.rejects(restored.walletBaseline.deleteMany(), /cannot be updated/);
  }, 'reconciliation_restore');
  console.log('PASS: Reconciliation detects positive/negative drift, missing net-zero history and missing openings; bounded/scoped reports, saved evidence and backup/restore preserve findings without repairs.');
}
module.exports = { verifyReconciliation };
