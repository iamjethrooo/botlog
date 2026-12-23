const assert = require('node:assert/strict');
const { withWalletFixture } = require('./wallet-history-postgres.cjs');
const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');
const { verifyWrappedIsolation, seedWrappedLegacy } = require('./wrapped-isolated-fixture.cjs');

let capture;
withWalletFixture(async fixture => {
  const reconciles = async prisma => {
    const report = await checkWalletBalances(prisma);
    assert.equal(report.healthy, true);
    assert.equal(report.mismatchCount, '0');
    assert.equal(report.runId, null, 'Routine integration checks must be read-only');
    assert.deepEqual((await captureWalletBaseline(prisma)).capture, capture, 'Wrapped must not reset or extend the baseline');
  };
  await reconciles(fixture.prisma);
  await verifyWrappedIsolation(fixture, { reconciles });
  const saved = await checkWalletBalances(fixture.prisma, { record: true });
  assert.equal(saved.healthy, true); assert.ok(saved.runId);
  assert.equal(await fixture.prisma.walletReconciliationRun.count(), 1);
  const cli = fixture.cli(['check']);
  assert.equal(cli.status, 0); assert.equal(JSON.parse(cli.stdout).healthy, true);
  console.log('PASS: Baseline captured before Wrapped survives its migration, financial tracking, failed/concurrent compaction, compressed replays, refunds, corrections and archive restore; optional saved check and CLI remain healthy.');
}, {
  holdMigration: '20261213000000_bbc_wrapped_tracking',
  beforeMigration: async fixture => {
    await seedWrappedLegacy(fixture);
    capture = (await captureWalletBaseline(fixture.prisma)).capture;
    assert.equal(capture.walletCount, '2');
    await fixture.prisma.user.update({ where: { discordId: '100000000000000001' }, data: { cash: { increment: 5 } } });
    assert.equal((await checkWalletBalances(fixture.prisma)).healthy, true);
  },
}).catch(error => {
  console.error('Disposable Wrapped/reconciliation integration failed:', error.code ?? error.name);
  if (error.code === 'ERR_ASSERTION') console.error(error.message, error.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 2).join('\n'));
  process.exitCode = 1;
});
