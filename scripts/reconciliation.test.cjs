const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { parseOptions, checkWalletBalances, captureWalletBaseline } = require('./reconciliation.cjs');

test('operator options require an explicit target and affirmative baseline flag before opening files', () => {
  for (const args of [[], ['check'], ['baseline', '--database-url-file=missing'],
    ['baseline', '--database-url-file=missing', '--approved-baseline=false'],
    ['baseline', '--database-url-file=missing', '--approved-baseline', '--user=123456789012345678'],
    ['check', '--database-url-file=missing', '--record=false'], ['check', '--database-url-file=missing', '--user'],
    ['check', '--database-url-file=missing', '--limit=101'], ['check', '--database-url-file=missing', '--limit=1.5'],
    ['check', '--database-url-file=missing', '--limit=1', '--limit=2'], ['check', '--database-url-file=missing', '--approved-baseline']])
    assert.throws(() => parseOptions(args));
  assert.deepEqual(parseOptions(['check', '--database-url-file=private', '--record', '--user=123456789012345678', '--limit=7']),
    { action: 'check', file: 'private', check: { record: true, userDiscordId: '123456789012345678', limit: 7 } });
  assert.equal(parseOptions(['baseline', '--database-url-file=private', '--approved-baseline']).action, 'baseline');
  const child = spawnSync(process.execPath, [require.resolve('./reconciliation.cjs'), 'baseline', '--database-url-file=missing'],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, DATABASE_URL: 'postgresql://secret:never-print@invalid/db' } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /requires --approved-baseline/);
  assert.doesNotMatch(child.stderr, /secret|ENOENT|invalid\/db/);
});

test('checks refuse an absent baseline and invalid inputs without reporting healthy', async () => {
  let transactions = 0;
  const prisma = { $transaction: async fn => { transactions++; return fn({
    $executeRawUnsafe: async () => {}, walletBaselineCapture: { findUnique: async () => null },
    $queryRaw: () => assert.fail('Cannot check without a baseline'),
  }); } };
  await assert.rejects(checkWalletBalances(prisma), /No wallet baseline/);
  for (const options of [{ limit: 0 }, { limit: 101 }, { userDiscordId: '' }, { record: 'yes' }])
    await assert.rejects(checkWalletBalances(prisma, options));
  assert.equal(transactions, 1);
});

test('reports retain exact decimal strings and save evidence only when requested', async () => {
  const saved = [], commands = [], options = [];
  const source = { checkedAt: new Date('2026-12-14T00:00:00Z'), snapshot: '10:20:', checkedWallets: '9007199254740993',
    activeWallets: '3', mismatchCount: '2', differences: [{ userDiscordId: '123456789012345678', actual: '10',
      expected: '9007199254740993', difference: '-9007199254740983', reasons: ['balance_mismatch'] }] };
  const prisma = { $transaction: async (fn, config) => { options.push(config); return fn({
    $executeRawUnsafe: async sql => commands.push(sql), walletBaselineCapture: { findUnique: async () => ({ key: 'v1', capturedAt: source.checkedAt }) },
    $queryRaw: async () => [{ ...source }], walletReconciliationRun: { create: async ({ data }) => saved.push(data) },
  }); } };
  const report = await checkWalletBalances(prisma);
  assert.equal(report.healthy, false);
  assert.equal(report.truncated, true);
  assert.equal(report.differences[0].difference, '-9007199254740983');
  assert.equal(saved.length, 0);
  assert.deepEqual(commands, ['SET TRANSACTION READ ONLY']);
  const recorded = await checkWalletBalances(prisma, { record: true });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].checkedWallets, 9007199254740993n);
  assert.equal(recorded.runId, saved[0].id);
  assert.equal(commands.length, 1);
  assert.ok(options.every(option => option.isolationLevel === 'RepeatableRead'));
});

test('idempotent capture returns the existing anchor without scanning or extending it', async () => {
  const existing = { key: 'v1', capturedAt: new Date('2026-12-14'), walletCount: 2n };
  const prisma = { $transaction: async fn => fn({
    $executeRaw: async () => {}, walletBaselineCapture: { findUnique: async () => existing },
    $queryRaw: () => assert.fail('A sealed baseline must never be rebuilt'),
  }) };
  assert.deepEqual(await captureWalletBaseline(prisma), { created: false, capture: { key: 'v1', capturedAt: '2026-12-14T00:00:00.000Z', walletCount: '2' } });
});
