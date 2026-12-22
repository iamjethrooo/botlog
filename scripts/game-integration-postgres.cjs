const assert = require('node:assert/strict');
const { captureWalletBaseline, checkWalletBalances } = require('./reconciliation.cjs');
const { compactWrapped } = require('./wrapped.cjs');
const plain = value => JSON.parse(JSON.stringify(value));

// Invoked only by audit-postgres.cjs against its synthetic loopback database.
async function verifyGameIntegration({ prisma, load }) {
  const ids = ['823456789012345601', '823456789012345602', '823456789012345603'];
  const victimId = '823456789012345604', guildId = '823456789012345605';
  await prisma.user.createMany({ data: [...ids, victimId].map(discordId => ({ discordId, cash: 1000 })) });
  await prisma.guild.create({ data: { id: guildId, name: 'Synthetic crew integration', ownerDiscordId: ids[0], bank: 1001 } });
  for (const [settingKey, value] of Object.entries({ heistBaseRate: 1, heistAdditionalRate: 0, heistBaseChance: 1,
    heistAdditionalChance: 0, heistCooldown: 0, heistMaxMembers: 10, heistJailTime: 60, heistReducedJailTime: 0,
    holdupBaseRate: 0.1, holdupAdditionalRate: 0, holdupBaseChance: 0, holdupAdditionalChance: 0,
    holdupCooldown: 0, holdupMaxMembers: 5, roleIdInmate: '823456789012345606',
    coinflipCooldown: 0, rrMinBet: 1, rrMaxBet: 100, rrMaxPlayers: 10 })) {
    await prisma.setting.upsert({ where: { settingKey }, create: { guildId, settingKey, settingValue: String(value) }, update: { settingValue: String(value) } });
  }
  await captureWalletBaseline(prisma);
  const healthy = async () => assert.equal((await checkWalletBalances(prisma)).healthy, true);
  const restricted = new Proxy(prisma, { get(target, key) {
    if (key === '$transaction') return (work, options) => target.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE botlog_app');
      return work(tx);
    }, options);
    return Reflect.get(target, key);
  } });
  const api = load('routers/economyGame.ts').economyGameRouter.createCaller({ prisma: restricted, botAuthenticated: true, session: null });
  const heist = { guildId, eventId: '823456789012345610', leaderId: ids[0], playerIds: [ids[2], ids[0], ids[1]] };
  const [first, replay] = await Promise.all([api.settleHeist(heist), api.settleHeist(heist)]);
  assert.deepEqual(plain(first), plain(replay)); assert.equal(first.total, 1001);
  assert.deepEqual(Array.from(first.shares, share => share.id), heist.playerIds);
  assert.deepEqual(Array.from(first.shares, share => share.amount), [334, 334, 333]);
  await assert.rejects(api.settleHeist({ ...heist, playerIds: ids }), { code: 'CONFLICT' });
  assert.equal(await prisma.economyOperation.count({ where: { eventId: heist.eventId, kind: 'heist' } }), 1);
  assert.equal(await prisma.wrappedEvent.count({ where: { kind: 'heist', guildId } }), 1);
  await healthy();
  const holdup = { ...heist, eventId: '823456789012345611', victimId };
  const failed = await api.settleHoldup(holdup); assert.equal(failed.success, false);
  assert.deepEqual(Array.from(failed.shares, share => share.id), heist.playerIds);
  await assert.rejects(api.settleHoldup({ ...holdup, playerIds: ids }), { code: 'CONFLICT' });
  await assert.rejects(api.settleHoldup({ ...holdup, playerIds: ids.slice(0, 2) }), { code: 'CONFLICT' });
  await healthy();
  const future = new Date(Date.now() + 92 * 86400000);
  await compactWrapped(prisma, { now: future, before: new Date(future.getTime() - 86400000), batchSize: 1000 });
  assert.deepEqual(plain(await api.settleHeist(heist)), plain(first), 'Receipt replay remains valid after Wrapped compaction');
  await healthy();
  await prisma.user.update({ where: { discordId: ids[1] }, data: { lastHeistAt: new Date(), jailDurationSeconds: 3600 } });
  for (const kind of ['heist', 'holdup', 'coinflip', 'roulette']) {
    const request = { ...heist, eventId: '823456789012345612' };
    await assert.rejects(kind === 'heist' ? api.settleHeist(request) : kind === 'holdup'
      ? api.settleHoldup({ ...request, victimId })
      : api.settleWager({ ...request, kind, bet: 10, loserId: ids[1], playerIds: ids.slice(0, 2) }), /still serving jail/);
  }
  assert.deepEqual(plain(await api.settleHeist(heist)), plain(first), 'A later sentence cannot invalidate an already committed receipt');
  await prisma.user.update({ where: { discordId: ids[1] }, data: { jailDurationSeconds: 0 } });
  const wager = { ...heist, eventId: '823456789012345613', kind: 'coinflip', bet: 10, loserId: ids[1], playerIds: ids.slice(0, 2) };
  assert.equal((await api.settleWager(wager)).status, 'settled');
  assert.equal((await api.settleWager({ ...wager, eventId: '823456789012345614', kind: 'roulette' })).status, 'settled');
  await healthy();
  console.log('PASS: PostgreSQL crew ordering/concurrent replay/conflicts, Wrapped capture and compressed replay, typed jail guards, retained coinflip/roulette, and wallet reconciliation.');
}
module.exports = { verifyGameIntegration };
