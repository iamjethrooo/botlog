const assert = require('node:assert/strict');
const { withWalletFixture } = require('./wallet-history-postgres.cjs');
const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');
const { verifyReconciliation } = require('./reconciliation-postgres-fixture.cjs');

withWalletFixture(async fixture => {
  await fixture.empty(async prisma => {
    assert.equal((await captureWalletBaseline(prisma)).capture.walletCount, '0');
    assert.equal((await checkWalletBalances(prisma)).checkedWallets, '0');
    await prisma.user.create({ data: { discordId: '923456789012345699', cash: 15 } });
    assert.equal((await checkWalletBalances(prisma)).healthy, true);
    assert.equal(await prisma.walletBaseline.count(), 0);
  });
  await verifyReconciliation(fixture);
}).catch(error => {
  console.error('Disposable reconciliation check failed:', error.code ?? error.name);
  process.exitCode = 1;
});
