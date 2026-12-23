// Pure, versioned Wrapped calculations shared by compaction, previews and tests.
// All accumulated coin/counter values are decimal strings, never floating point.
const { createHash } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const organicKinds = new Set(['message_reward','daily_reward','starboard_reward','quest_reward','transfer','web_purchase','shop_purchase',
  'robbery','holdup','heist','coinflip','roulette','giveaway_fee','bail','snipe','snipe_refund','starboard_fee','starboard_refund','community_contribution']);

function integer(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error('Invalid Wrapped integer');
  if (!/^-?\d+$/.test(String(value))) throw Error('Invalid Wrapped integer');
  return BigInt(value);
}
function manilaDay(date) { return new Date(new Date(date).getTime() + 8 * 3600000).toISOString().slice(0, 10); }
function key(row) { return JSON.stringify([row.guildId, row.userDiscordId, row.day, row.metric, row.dimension]); }
function packEvents(events) {
  const raw = Buffer.from(JSON.stringify({ version: 1, events }, (_, value) => typeof value === 'bigint' ? value.toString() : value));
  if (raw.length > MAX_ARCHIVE_BYTES) throw Error('Wrapped archive batch is too large; use a smaller batch');
  const payload = gzipSync(raw);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  return { payload, sha256 };
}
function unpackEvents(archive) {
  if (archive.version !== 1 || createHash('sha256').update(archive.payload).digest('hex') !== archive.sha256)
    throw Error('Wrapped archive version/checksum mismatch');
  const decoded = JSON.parse(gunzipSync(archive.payload, { maxOutputLength: MAX_ARCHIVE_BYTES }).toString('utf8'));
  if (decoded.version !== 1 || !Array.isArray(decoded.events) || decoded.events.length !== archive.eventCount)
    throw Error('Invalid Wrapped archive contents');
  return decoded.events;
}
function reference(event) { return { source: event.source, sourceId: event.sourceId, at: new Date(event.happenedAt).toISOString() }; }

function add(daily, event, userId, metric, { count = 1, wins = 0, amount = 0, jail = 0, dimension = '', label } = {}) {
  const identity = { guildId: event.guildId, userDiscordId: userId ?? '', day: manilaDay(event.happenedAt), metric, dimension: String(dimension) };
  const id = key(identity);
  const row = daily.get(id) ?? { ...identity, totals: {
    count: '0', wins: '0', coinsIn: '0', coinsOut: '0', jailSeconds: '0', maxIn: '0', maxOut: '0',
  } };
  const totals = { ...row.totals };
  const signed = integer(amount), incoming = signed > 0n ? signed : 0n, outgoing = signed < 0n ? -signed : 0n;
  for (const [field, value] of Object.entries({ count, wins, coinsIn: incoming, coinsOut: outgoing, jailSeconds: jail }))
    totals[field] = (integer(totals[field]) + integer(value)).toString();
  for (const [field, value] of [['maxIn', incoming], ['maxOut', outgoing]]) {
    if (value > integer(totals[field])) { totals[field] = value.toString(); totals[field + 'Event'] = reference(event); }
  }
  if (label !== undefined) totals.label = label;
  daily.set(id, { ...identity, totals });
}

function observeBalance(balances, event) {
  const d = event.details, year = Number(manilaDay(event.happenedAt).slice(0, 4));
  const identity = JSON.stringify([event.userDiscordId, year]);
  const delta = integer(d.delta), current = integer(d.balance), before = current - delta;
  const at = new Date(event.happenedAt).toISOString();
  const row = balances.get(identity) ?? { userDiscordId: event.userDiscordId, year, state: {
    lastWalletId: '0', highestBalance: before.toString(), highestAt: at,
    cumulative: '0', low: '0', lowAt: at, totals: {}, lowTotals: {},
    comeback: { amount: '0', from: at, to: at, sources: {} },
  } };
  const s = structuredClone(row.state);
  if (integer(d.walletId) <= integer(s.lastWalletId)) throw Error('Wrapped wallet observations arrived out of order');
  s.lastWalletId = String(d.walletId);
  if (current > integer(s.highestBalance)) { s.highestBalance = current.toString(); s.highestAt = at; }
  if (!d.opening && organicKinds.has(d.kind)) {
    s.cumulative = (integer(s.cumulative) + delta).toString();
    s.totals[d.kind] = (integer(s.totals[d.kind] ?? '0') + delta).toString();
    if (integer(s.cumulative) < integer(s.low)) {
      s.low = s.cumulative; s.lowAt = at; s.lowTotals = { ...s.totals };
    }
    const recovery = integer(s.cumulative) - integer(s.low);
    if (recovery > integer(s.comeback.amount)) s.comeback = {
      amount: recovery.toString(), from: s.lowAt, to: at,
      sources: Object.fromEntries(Object.entries(s.totals).map(([kind, amount]) => [kind,
        (integer(amount) - integer(s.lowTotals[kind] ?? '0')).toString()])),
    };
  }
  balances.set(identity, { ...row, state: s });
}

function foldEvent(event, daily, balances) {
  const d = event.details, user = event.userDiscordId;
  const both = (metric, options) => { add(daily, event, user, metric, options); if (user) add(daily, event, '', metric, options); };
  if (event.kind === 'wallet') {
    observeBalance(balances, event);
    if (!d.opening && organicKinds.has(d.kind)) both('wallet.' + d.kind, { amount: d.delta });
    if (!d.opening && d.kind === 'starboard_reward') both('reward.starboard', { amount: d.delta });
    return;
  }
  // Unattributed legacy operations are retained, but never assigned to a server by guessing.
  if (!event.guildId) return;
  if (event.kind === 'message_reward' || event.kind === 'daily_reward') {
    both(event.kind === 'message_reward' ? 'reward.chat' : 'reward.daily', { amount: d.amount });
  } else if (event.kind === 'purchase') {
    both('purchase', { dimension: d.itemId, label: d.itemName, amount: -integer(d.paid) });
  } else if (event.kind === 'transfer') {
    add(daily, event, d.sourceId, 'transfer.sent', { dimension: d.recipientId, amount: -integer(d.amount) });
    add(daily, event, d.recipientId, 'transfer.received', { dimension: d.sourceId, amount: d.amount });
    add(daily, event, '', 'transfer', { amount: d.amount });
  } else if (event.kind === 'community_contribution') {
    both('contribution', { dimension: d.goalId, amount: -integer(d.amount) });
  } else if (event.kind === 'quest_claim') {
    both('quest', { dimension: d.questId, label: d.title, amount: d.reward });
  } else if (event.kind === 'attendance') {
    both('attendance', { dimension: d.eventId, count: d.count });
  } else if (event.kind === 'goal_achieved') {
    add(daily, event, '', 'goal', { dimension: d.goalId, label: d.title, count: d.count });
  } else if (event.kind === 'bail') {
    both('bail', { amount: -integer(d.amount) });
  } else if (event.kind === 'economy_flow') {
    add(daily, event, '', 'supply', { dimension: d.kind, count: 0, amount: d.supplyDelta });
    add(daily, event, '', 'bank', { dimension: d.kind, count: 0, amount: d.bankDelta });
  } else if (['robbery', 'holdup', 'heist', 'coinflip', 'roulette'].includes(event.kind)) {
    let players;
    if (event.kind === 'robbery') players = [{ id: user, amount: d.success ? d.amount : -integer(d.amount) }];
    else if (['holdup', 'heist'].includes(event.kind)) players = d.shares.map(share => ({ id: share.id,
      amount: d.success ? share.amount : event.kind === 'holdup' ? -integer(share.amount) : 0 }));
    else players = [...d.shares, { id: d.loserId, amount: -integer(d.bet) }];
    const metric = 'game.' + event.kind;
    for (const player of players) add(daily, event, player.id, metric, {
      dimension: ['holdup', 'heist'].includes(event.kind) ? player.id === d.leaderId ? 'leader' : 'member' : 'player',
      wins: ['coinflip', 'roulette'].includes(event.kind) ? Number(player.id !== d.loserId) : Number(d.success),
      amount: player.amount, jail: event.kind === 'heist' ? d.jailTime : 0,
    });
    let gain = 0n, loss = 0n;
    for (const player of players) { const value = integer(player.amount); if (value > 0n) gain += value; else loss -= value; }
    // One server event, irrespective of crew size. Incoming/outgoing are separate.
    add(daily, event, '', metric, { dimension: 'event', wins: Number(d.success ?? true),
      amount: gain, jail: event.kind === 'heist' ? integer(d.jailTime) * BigInt(players.length) : 0 });
    if (loss) add(daily, event, '', metric, { dimension: 'event', count: 0, amount: -loss });
    if (d.victimId) add(daily, event, d.victimId, metric, { dimension: 'victim', wins: Number(!d.success),
      amount: event.kind === 'holdup' ? d.success ? -integer(d.total) : d.total : d.success ? -integer(d.amount) : 0 });
  } else throw Error('Unsupported Wrapped fact kind');
}

function orderedEvents(events) { return [...events].sort((a, b) => integer(a.id) < integer(b.id) ? -1 : integer(a.id) > integer(b.id) ? 1 : 0); }
function rank(map, field) {
  return [...map.values()].sort((a, b) => integer(b[field]) > integer(a[field]) ? 1 : integer(b[field]) < integer(a[field]) ? -1 : a.userId.localeCompare(b.userId));
}
function relationships(events, userId) {
  const partners = new Map(), rivals = new Map(), gifts = new Map();
  const get = (map, id, defaults) => {
    if (!map.has(id)) map.set(id, { userId: id, ...defaults });
    return map.get(id);
  };
  const increment = (row, field, amount = 1) => { row[field] = (integer(row[field]) + integer(amount)).toString(); };
  for (const event of events) {
    const d = event.details;
    if (['holdup', 'heist'].includes(event.kind) && d.shares.some(share => share.id === userId)) {
      for (const peer of d.shares.filter(share => share.id !== userId)) {
        const row = get(partners, peer.id, { attempts: '0', wins: '0', holdups: '0', heists: '0' });
        increment(row, 'attempts'); increment(row, event.kind === 'holdup' ? 'holdups' : 'heists');
        if (d.success) increment(row, 'wins');
      }
    }
    if (['robbery', 'holdup'].includes(event.kind)) {
      const attackers = event.kind === 'robbery' ? [{ id: event.userDiscordId, amount: d.amount }] : d.shares;
      for (const attacker of attackers) {
        if (userId !== attacker.id && userId !== d.victimId) continue;
        const attacking = userId === attacker.id;
        const row = get(rivals, attacking ? d.victimId : attacker.id,
          { encounters: '0', attacksByYou: '0', attacksAgainstYou: '0', coinsTaken: '0', coinsLost: '0', compensationSent: '0', compensationReceived: '0' });
        increment(row, 'encounters'); increment(row, attacking ? 'attacksByYou' : 'attacksAgainstYou');
        if (d.success) increment(row, attacking ? 'coinsTaken' : 'coinsLost', attacker.amount);
        else if (event.kind === 'holdup') increment(row, attacking ? 'compensationSent' : 'compensationReceived', attacker.amount);
      }
    }
    if (event.kind === 'transfer' && d.sourceId === userId) {
      const row = get(gifts, d.recipientId, { transfers: '0', coins: '0' });
      increment(row, 'transfers'); increment(row, 'coins', d.amount);
    }
  }
  return { partners: rank(partners, 'attempts'), rivals: rank(rivals, 'encounters'), favoritePeople: rank(gifts, 'coins') };
}

function summarizeDaily(rows) {
  const totals = {}, months = new Map(), activeDays = new Set(), dailyClaims = new Set();
  for (const row of [...rows].sort((a,b) => a.day.localeCompare(b.day) || key(a).localeCompare(key(b)))) {
    const name = row.metric + (row.dimension ? ':' + row.dimension : '');
    const previous = totals[name] ?? { count: '0', wins: '0', coinsIn: '0', coinsOut: '0', jailSeconds: '0', maxIn: '0', maxOut: '0' };
    for (const field of ['count', 'wins', 'coinsIn', 'coinsOut', 'jailSeconds']) previous[field] = (integer(previous[field]) + integer(row.totals[field])).toString();
    for (const field of ['maxIn', 'maxOut']) if (integer(row.totals[field]) > integer(previous[field])) {
      previous[field] = row.totals[field]; previous[field + 'Event'] = row.totals[field + 'Event'];
    }
    if (row.totals.label) previous.label = row.totals.label;
    totals[name] = previous;
    if (row.metric === 'reward.daily' && integer(row.totals.count) > 0n) dailyClaims.add(row.day);
    const active = row.metric.startsWith('reward.') || ['purchase','contribution','quest','attendance','transfer.sent'].includes(row.metric) ||
      (row.metric.startsWith('game.') && row.dimension !== 'victim');
    if (active) {
      const date = Date.parse(row.day + 'T00:00:00Z');
      months.set(row.day.slice(0,7), (months.get(row.day.slice(0,7)) ?? 0n) + integer(row.totals.count));
      if (integer(row.totals.count) > 0n) activeDays.add(date);
    }
  }
  let longest = 0, streak = 0, last;
  for (const day of [...dailyClaims].sort()) {
    const date = Date.parse(day + 'T00:00:00Z'); streak = date - last === 86400000 ? streak + 1 : 1;
    longest = Math.max(longest, streak); last = date;
  }
  return { totals, activeDays: activeDays.size, dailyClaimDays: dailyClaims.size, longestDailyStreak: longest,
    months: [...months].map(([month, activity]) => ({ month, activity: activity.toString() })).sort((a,b) =>
      integer(b.activity) > integer(a.activity) ? 1 : integer(b.activity) < integer(a.activity) ? -1 : a.month.localeCompare(b.month)) };
}

module.exports = { MAX_ARCHIVE_BYTES, integer, manilaDay, key, packEvents, unpackEvents, foldEvent, orderedEvents, relationships, summarizeDaily };
