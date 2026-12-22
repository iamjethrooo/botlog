const { withWalletFixture } = require('./wallet-history-postgres.cjs');
const { verifyWrappedIsolation, seedWrappedLegacy } = require('./wrapped-isolated-fixture.cjs');

withWalletFixture(verifyWrappedIsolation, {
  holdMigration: '20261213000000_bbc_wrapped_tracking', beforeMigration: seedWrappedLegacy,
}).catch(error => {
  console.error('Disposable Wrapped check failed:', error.code ?? error.name);
  if (error.code === 'ERR_ASSERTION') console.error(error.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 2).join('\n'));
  process.exitCode = 1;
});
