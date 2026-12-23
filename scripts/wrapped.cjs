// Explicit-target operator tooling. Never loads .env or runs automatically.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { readReleaseMigrations, validateMigrationHistory } = require('../docker/migration-history.cjs');
const { MAX_ARCHIVE_BYTES, key, packEvents, unpackEvents, foldEvent, relationships, summarizeDaily } = require('../packages/node/wrapped.cjs');

const DAY = 86400000;
const json = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item));
const identity = row => ({ guildId: row.guildId, userDiscordId: row.userDiscordId, day: row.day, metric: row.metric, dimension: row.dimension });

async function readState(tx, events) {
  const skeleton = new Map(), balanceSkeleton = new Map();
  for (const event of events) foldEvent(event, skeleton, balanceSkeleton);
  const daily = new Map(), balances = new Map(), keys = [...skeleton.values()].map(identity);
  for (let offset = 0; offset < keys.length; offset += 200) {
    const rows = await tx.wrappedDaily.findMany({ where: { OR: keys.slice(offset, offset + 200) } });
    for (const row of rows) daily.set(key(row), row);
  }
  const balanceKeys = [...balanceSkeleton.values()].map(({ userDiscordId, year }) => ({ userDiscordId, year }));
  if (balanceKeys.length) for (const row of await tx.wrappedBalanceYear.findMany({ where: { OR: balanceKeys } }))
    balances.set(JSON.stringify([row.userDiscordId, row.year]), row);
  for (const event of events) foldEvent(event, daily, balances);
  return { daily, balances };
}

async function compactResults(tx, before, batchSize) {
  const rows = await tx.$queryRaw`SELECT kind, "eventId", result, pg_column_size(result)::int AS "storedBytes"
    FROM "EconomyOperation" WHERE "resultCompactedAt" IS NULL AND "createdAt" < ${before}
    ORDER BY "createdAt", kind, "eventId" LIMIT ${batchSize} FOR UPDATE`;
  let compressed = 0;
  for (const row of rows) {
    const raw = Buffer.from(JSON.stringify({ version: 1, result: row.result }));
    if (raw.length > MAX_ARCHIVE_BYTES) throw Error('Economy replay result exceeds the supported archive size');
    const payload = gzipSync(raw);
    // SQL quest queries still read these fields; all response readers decode the full result.
    const projection = Object.fromEntries(['amount', 'status'].filter(field => Object.hasOwn(row.result, field)).map(field => [field, row.result[field]]));
    if (payload.length + Buffer.byteLength(JSON.stringify(projection)) + 64 >= row.storedBytes) {
      await tx.economyOperation.update({ where: { kind_eventId: { kind: row.kind, eventId: row.eventId } }, data: { resultCompactedAt: new Date() } });
      continue;
    }
    await tx.economyOperation.update({ where: { kind_eventId: { kind: row.kind, eventId: row.eventId } },
      data: { result: projection, compressedResult: payload, resultCompactedAt: new Date() } });
    compressed++;
  }
  return { examined: rows.length, compressed };
}

async function compactWrapped(prisma, { before, batchSize = 200, now = new Date() } = {}) {
  before = before ?? new Date(now.getTime() - 90 * DAY);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000 || !Number.isFinite(before.getTime()) || before >= now)
    throw Error('Choose a past cutoff and a batch size from 1 to 1000');
  return prisma.$transaction(async tx => {
    // Serialize compactors. In particular, never apply later wallet observations first.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(715681, 1)`;
    await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'UTC'");
    const rows = await tx.$queryRaw`SELECT * FROM "WrappedEvent" WHERE "recordedAt" < ${before}
      ORDER BY id LIMIT ${batchSize} FOR UPDATE`;
    let archiveId = null;
    if (rows.length) {
      const events = json(rows), encoded = packEvents(events);
      const at = events.map(event => Date.parse(event.happenedAt));
      archiveId = randomUUID();
      const archive = { id: archiveId, version: 1, eventCount: events.length,
        minAt: new Date(Math.min(...at)), maxAt: new Date(Math.max(...at)), ...encoded };
      const state = await readState(tx, events);
      await tx.wrappedArchive.create({ data: archive });
      // Read back and verify the exact stored bytes before removing staging facts.
      const stored = await tx.wrappedArchive.findUnique({ where: { id: archiveId } });
      if (JSON.stringify(unpackEvents(stored)) !== JSON.stringify(events)) throw Error('Wrapped archive round trip failed');
      for (const row of state.daily.values()) await tx.wrappedDaily.upsert({
        where: { guildId_userDiscordId_day_metric_dimension: identity(row) }, create: row, update: { totals: row.totals },
      });
      for (const row of state.balances.values()) await tx.wrappedBalanceYear.upsert({
        where: { userDiscordId_year: { userDiscordId: row.userDiscordId, year: row.year } }, create: row, update: { state: row.state },
      });
      const deleted = await tx.wrappedEvent.deleteMany({ where: { id: { in: rows.map(row => row.id) } } });
      if (deleted.count !== rows.length) throw Error('Wrapped staging facts changed during compaction');
    }
    const results = await compactResults(tx, before, batchSize);
    return { archivedEvents: rows.length, archiveId, examinedResults: results.examined, compressedResults: results.compressed, before };
  }, { timeout: 30000, isolationLevel: 'ReadCommitted' });
}

function yearWindow(year) {
  if (!Number.isInteger(year) || year < 2000 || year > 9998) throw Error('Choose a calendar year from 2000 to 9998');
  return { start: new Date(`${year}-01-01T00:00:00+08:00`), end: new Date(`${year + 1}-01-01T00:00:00+08:00`) };
}

async function previewWrapped(prisma, { guildId, userDiscordId, year }) {
  const { start, end } = yearWindow(year);
  if (!/^\d{17,20}$/.test(guildId) || (userDiscordId !== undefined && !/^\d{17,20}$/.test(userDiscordId)))
    throw Error('A Discord server ID and optional member ID are required');
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const hot = await tx.wrappedEvent.findMany({ orderBy: { id: 'asc' }, take: 10001 });
    if (hot.length > 10000) throw Error('Wrapped preview has too many pending facts; compact in reviewed batches first');
    // Include all pending wallet facts to advance the global wallet checkpoint correctly.
    // Preview never saves summaries; a concurrent compactor is isolated by this snapshot.
    const state = await readState(tx, json(hot));
    const storedDaily = await tx.wrappedDaily.findMany({ where: { guildId, day: { gte: `${year}-01-01`, lt: `${year + 1}-01-01` },
      ...(userDiscordId ? { userDiscordId } : {}) }, take: 100001 });
    if (storedDaily.length > 100000) throw Error('Wrapped preview summary limit exceeded');
    const daily = new Map(storedDaily.map(row => [key(row), row]));
    for (const [id, row] of state.daily) if (row.guildId === guildId && row.day >= `${year}-01-01` && row.day < `${year + 1}-01-01`) daily.set(id, row);
    const facts = [];
    let scanned = 0;
    const include = event => {
      if (++scanned > 200000) throw Error('Wrapped preview event limit exceeded; use the archive reader for an offline report');
      const at = new Date(event.happenedAt);
      if (event.guildId === guildId && at >= start && at < end) facts.push(event);
    };
    // Page compressed archives rather than loading all payloads at once.
    let cursor;
    do {
      const archives = await tx.wrappedArchive.findMany({ where: { minAt: { lt: end }, maxAt: { gte: start },
        ...(cursor ? { id: { gt: cursor } } : {}) }, orderBy: { id: 'asc' }, take: 20 });
      for (const archive of archives) for (const event of unpackEvents(archive)) include(event);
      cursor = archives.length === 20 ? archives.at(-1).id : undefined;
    } while (cursor);
    for (const event of json(hot)) include(event);
    const coverage = await tx.wrappedCoverage.findUnique({ where: { key: 'v1' } });
    const rows = [...daily.values()];
    const selected = rows.filter(row => row.userDiscordId === (userDiscordId ?? ''));
    let balance = null;
    if (userDiscordId) balance = state.balances.get(JSON.stringify([userDiscordId, year])) ??
      await tx.wrappedBalanceYear.findUnique({ where: { userDiscordId_year: { userDiscordId, year } } });
    const report = { year, guildId, userDiscordId: userDiscordId ?? null, timeZone: 'Asia/Manila',
      coverageStartedAt: coverage?.startedAt ?? null, partial: !coverage || coverage.startedAt > start || new Date() < end,
      ...summarizeDaily(selected), balance: balance?.state ?? null };
    if (userDiscordId) return { ...report, ...relationships(facts, userDiscordId) };
    const members = [...new Set(rows.filter(row => row.userDiscordId).map(row => row.userDiscordId))].sort();
    const memberStats = members.map(id => ({ userId: id, ...summarizeDaily(rows.filter(row => row.userDiscordId === id)) }));
    return { ...report, participatingMembers: memberStats.filter(member => member.activeDays > 0).length,
      members: memberStats,
      // Pair counts and source facts remain available for assembling public superlatives.
      relationships: members.map(id => ({ userId: id, ...relationships(facts, id) })) };
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 });
}

async function main(args) {
  const [action, ...options] = args;
  const allowed = new Set(['database-url-file', 'before', 'batch-size', 'guild', 'user', 'year', 'approved-compact']);
  const values = new Map();
  for (const option of options) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(option);
    if (!match || !allowed.has(match[1]) || values.has(match[1])) throw Error('Invalid or duplicate Wrapped option');
    values.set(match[1], match[2] ?? true);
  }
  if (!['status','preview','compact'].includes(action) || typeof values.get('database-url-file') !== 'string')
    throw Error('Use status, preview, or compact with --database-url-file=PRIVATE_FILE');
  if (action === 'compact' && values.get('approved-compact') !== true) throw Error('Compaction requires --approved-compact');
  const file = fs.readFileSync(values.get('database-url-file'), 'utf8').trim();
  const url = new URL(file);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw Error('Expected an explicit PostgreSQL target');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: file } } });
  try {
    const migrations = await prisma.$queryRaw`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
      FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`;
    validateMigrationHistory(readReleaseMigrations(), migrations);
    let result;
    if (action === 'compact') result = await compactWrapped(prisma, {
      before: values.has('before') ? new Date(values.get('before')) : undefined,
      batchSize: values.has('batch-size') ? Number(values.get('batch-size')) : undefined,
    });
    else if (action === 'preview') result = await previewWrapped(prisma, { guildId: values.get('guild'), userDiscordId: values.get('user'), year: Number(values.get('year')) });
    else result = { coverage: await prisma.wrappedCoverage.findUnique({ where: { key: 'v1' } }),
      pendingEvents: await prisma.wrappedEvent.count(), archives: await prisma.wrappedArchive.count() };
    console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
  } finally { await prisma.$disconnect(); }
}
if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Wrapped operation failed. Check the explicit target, migration version, options and private operator diagnostics. No connection details were printed.');
  process.exitCode = 1;
});
module.exports = { compactWrapped, previewWrapped, yearWindow, main };
