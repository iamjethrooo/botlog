const { test } = require('node:test');
const assert = require('node:assert/strict');
const { foldEvent, key, relationships, summarizeDaily, packEvents, unpackEvents, manilaDay } = require('../packages/node/wrapped.cjs');
const { yearWindow, previewWrapped, main } = require('./wrapped.cjs');
let nextId = 0n;
function event(kind, user, details, at = '2026-12-01T00:00:00Z') {
  const id = String(++nextId);
  return { id, source: kind, sourceId: id, guildId: 'guild', userDiscordId: user, kind, happenedAt: at, recordedAt: at, details };
}
function calculate(events) {
  const daily = new Map(), balances = new Map();
  for (const e of events) foldEvent(e, daily, balances);
  return { rows: [...daily.values()], balances, daily };
}
const metric = (rows, user, name, dimension = '') => rows.find(row => row.userDiscordId === user && row.metric === name && row.dimension === dimension)?.totals;

test('holdups distinguish crew roles, penalties, victims and one server event', () => {
  const won = event('holdup', 'a', { leaderId: 'a', victimId: 'v', success: true, total: 21, shares: [{ id: 'a', amount: 11 }, { id: 'b', amount: 10 }] });
  const lost = event('holdup', 'a', { leaderId: 'a', victimId: 'v', success: false, total: 7, shares: [{ id: 'a', amount: 4 }, { id: 'b', amount: 3 }] });
  const { rows } = calculate([won, lost]);
  assert.equal(metric(rows, '', 'game.holdup', 'event').count, '2');
  assert.equal(metric(rows, '', 'game.holdup', 'event').coinsIn, '21');
  assert.equal(metric(rows, '', 'game.holdup', 'event').coinsOut, '7');
  assert.equal(metric(rows, 'a', 'game.holdup', 'leader').coinsIn, '11');
  assert.equal(metric(rows, 'a', 'game.holdup', 'leader').coinsOut, '4');
  assert.equal(metric(rows, 'b', 'game.holdup', 'member').wins, '1');
  assert.equal(metric(rows, 'v', 'game.holdup', 'victim').coinsOut, '21');
  assert.equal(metric(rows, 'v', 'game.holdup', 'victim').coinsIn, '7');
  const a = relationships([won, lost], 'a');
  assert.deepEqual(a.partners[0], { userId: 'b', attempts: '2', wins: '1', holdups: '2', heists: '0' });
  assert.equal(a.rivals[0].coinsTaken, '11');
  assert.equal(a.rivals[0].compensationSent, '4');
  const victim = relationships([won, lost], 'v');
  assert.equal(victim.rivals.reduce((sum, row) => sum + BigInt(row.coinsLost), 0n), 21n);
  assert.equal(victim.rivals.reduce((sum, row) => sum + BigInt(row.compensationReceived), 0n), 7n);
});

test('heists retain zero-sentence failures, individual shares and sentenced rather than served time', () => {
  const crew = [{ id: 'a', amount: 8 }, { id: 'b', amount: 7 }];
  const { rows } = calculate([
    event('heist', 'a', { leaderId: 'a', success: true, total: 15, shares: crew, jailTime: 0 }),
    event('heist', 'a', { leaderId: 'a', success: false, total: 0, shares: crew.map(s => ({ ...s, amount: 0 })), jailTime: 30 }),
    event('heist', 'a', { leaderId: 'a', success: false, total: 0, shares: crew.map(s => ({ ...s, amount: 0 })), jailTime: 0 }),
    event('bail', 'a', { amount: 3 }),
  ]);
  assert.equal(metric(rows, '', 'game.heist', 'event').count, '3');
  assert.equal(metric(rows, '', 'game.heist', 'event').jailSeconds, '60');
  assert.equal(metric(rows, 'a', 'game.heist', 'leader').jailSeconds, '30');
  assert.equal(metric(rows, 'a', 'game.heist', 'leader').maxIn, '8');
  assert.equal(metric(rows, 'a', 'bail').coinsOut, '3');
});

test('comeback retains ordered recovery, excludes opening cash and corrections, and survives batch boundaries', () => {
  const wallet = (id, delta, balance, kind, opening = false) => event('wallet', 'a', { walletId: id, delta, balance, kind, opening });
  const events = [wallet('1', 1000, 1000, 'daily_reward', true), wallet('2', -900, 100, 'shop_purchase'),
    wallet('3', 500, 600, 'daily_reward'), wallet('4', 1000, 1600, 'manual_correction'), wallet('5', 200, 1800, 'transfer')];
  const first = calculate(events.slice(0, 3));
  for (const e of events.slice(3)) foldEvent(e, first.daily, first.balances);
  const state = first.balances.get(JSON.stringify(['a', 2026])).state;
  assert.equal(state.highestBalance, '1800');
  assert.equal(state.comeback.amount, '700');
  assert.deepEqual(state.comeback.sources, { shop_purchase: '0', daily_reward: '500', transfer: '200' });
  assert.deepEqual(first.balances, calculate(events).balances);
  assert.throws(() => foldEvent(events[0], first.daily, first.balances), /out of order/);
});

test('daily buckets preserve favorite items, gifts, attendance corrections, streaks and Manila year boundaries', () => {
  const events = [event('purchase', 'a', { itemId: 1, itemName: 'Potion', paid: 20 }),
    event('transfer', 'a', { sourceId: 'a', recipientId: 'b', amount: 50 }),
    event('transfer', 'a', { sourceId: 'a', recipientId: 'c', amount: 25 }),
    event('attendance', 'a', { eventId: 'cancelled', count: 1 }), event('attendance', 'a', { eventId: 'cancelled', count: -1 }),
    event('quest_claim', 'a', { questId: 'q', title: 'Quest', reward: 10 }),
    event('daily_reward', 'a', { amount: 5 }, '2026-12-01T15:59:59Z'),
    event('daily_reward', 'a', { amount: 5 }, '2026-12-01T16:00:00Z')];
  const { rows } = calculate(events);
  assert.equal(metric(rows, 'a', 'attendance', 'cancelled').count, '0');
  assert.equal(metric(rows, 'a', 'purchase', '1').coinsOut, '20');
  assert.equal(metric(rows, 'a', 'quest', 'q').coinsIn, '10');
  assert.equal(summarizeDaily(rows.filter(row => row.userDiscordId === 'a')).longestDailyStreak, 2);
  assert.equal(relationships(events, 'a').favoritePeople[0].userId, 'b');
  assert.equal(manilaDay('2026-12-31T16:00:00Z'), '2027-01-01');
  assert.equal(yearWindow(2026).end.toISOString(), '2026-12-31T16:00:00.000Z');
  assert.throws(() => yearWindow(NaN));
});

test('lossless archives preserve relationship facts, reject corruption and retain integers beyond JS precision', () => {
  const events = [event('transfer', 'a', { sourceId: 'a', recipientId: 'b', amount: '9007199254740993' })];
  const encoded = packEvents(events);
  const archive = { version: 1, eventCount: 1, ...encoded };
  assert.deepEqual(unpackEvents(archive), events);
  assert.equal(metric(calculate(events).rows, 'b', 'transfer.received', 'a').coinsIn, '9007199254740993');
  assert.throws(() => unpackEvents({ ...archive, sha256: 'bad' }), /checksum/);
  assert.throws(() => unpackEvents({ ...archive, eventCount: 2 }), /contents/);
  assert.throws(() => unpackEvents({ ...archive, version: 2 }), /version/);
});

test('compaction CLI refuses implicit targets and missing acknowledgement before database access', async () => {
  await assert.rejects(main(['compact']), /database-url-file/);
  await assert.rejects(main(['compact', '--database-url-file=DO_NOT_READ']), /approved-compact/);
  await assert.rejects(main(['preview', '--unknown=1']), /Invalid/);
});

test('replay decoding accepts original results and rejects corrupt, future or oversized compressed data', () => {
  const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
  const { gzipSync } = require('node:zlib');
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../packages/api/src/economyResult.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('exports', 'require', compiled)(exports, require);
  const { readEconomyResult } = exports;
  const original = { paid: true, refunded: false, amount: 3, guildId: 'guild' };
  assert.equal(readEconomyResult({ result: original }), original);
  assert.deepEqual(readEconomyResult({ result: { amount: 3 }, compressedResult: gzipSync(JSON.stringify({ version: 1, result: original })) }), original);
  assert.throws(() => readEconomyResult({ result: {}, compressedResult: Buffer.from('corrupt') }));
  assert.throws(() => readEconomyResult({ result: {}, compressedResult: gzipSync(JSON.stringify({ version: 2, result: original })) }), /Unsupported/);
  assert.throws(() => readEconomyResult({ result: {}, compressedResult: gzipSync('x'.repeat(17 * 1024 * 1024)) }));
});

test('previews mark unfinished years partial and refuse incomplete results beyond their safety limit', async () => {
  const tx = { $executeRawUnsafe: async sql => assert.equal(sql, 'SET TRANSACTION READ ONLY'),
    wrappedEvent: { findMany: async () => [] }, wrappedDaily: { findMany: async () => [] },
    wrappedArchive: { findMany: async () => [] }, wrappedCoverage: { findUnique: async () => ({ startedAt: new Date('1999-01-01') }) } };
  const prisma = { $transaction: async (work, options) => {
    assert.equal(options.isolationLevel, 'RepeatableRead'); return work(tx);
  } };
  assert.equal((await previewWrapped(prisma, { guildId: '123456789012345678', year: 9998 })).partial, true);
  assert.equal((await previewWrapped(prisma, { guildId: '123456789012345678', year: 2000 })).partial, false);
  tx.wrappedEvent.findMany = async () => Array(10001).fill({});
  await assert.rejects(previewWrapped(prisma, { guildId: '123456789012345678', year: 2000 }), /too many pending facts/);
});
