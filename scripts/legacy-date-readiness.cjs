// Explicit-target, read-only preflight. No environment files, backfills, or migrations are run.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const userDates = { lastMessageDate: 'lastMessageRewardAt', lastRobDate: 'lastRobAt', lastHeistDate: 'lastHeistAt', lastCoinFlipDate: 'lastCoinFlipAt', lastBodyguardDate: 'lastBodyguardAt' };
const columns = { User: [...Object.keys(userDates), 'jailTime'], Giveaway: ['dateStarted', 'endsAt', 'entryFee'], Reminder: ['dateTime'] };
function epoch(value, scale = 1) {
  if (!/^\d{1,15}$/.test(String(value).trim())) return undefined;
  const result = Number(value) * scale;
  return Number.isSafeInteger(result) && result <= 253402300799000 ? result : undefined;
}
function integer(value) {
  if (!/^-?\d{1,10}$/.test(String(value).trim())) return undefined;
  const result = Number(value);
  return result >= -2147483648 && result <= 2147483647 ? result : undefined;
}
function compareDate(oldValue, typed, scale = 1) {
  const expected = epoch(oldValue, scale);
  return expected !== undefined && (expected === 0 ? typed === null : typed instanceof Date && typed.getTime() === expected);
}
function reminderInstant(text) {
  text = text.trim();
  if (/^\d{11,15}$/.test(text)) return epoch(text);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(text)) return undefined;
  const day = new Date(text.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== text.slice(0, 10)) return undefined;
  const result = Date.parse(text);
  return Number.isFinite(result) && result >= -62135596800000 && result <= 253402300799000 ? result : undefined;
}

function inspectLegacyRows(entity, rows, report = { issues: {}, backfills: {} }) {
  const add = (collection, field) => { collection[entity + '.' + field] = (collection[entity + '.' + field] ?? 0) + 1; };
  function date(field, value, typed, scale = 1, roundedSeconds = false) {
    const expected = epoch(value, scale);
    if (expected === undefined) { add(report.issues, field); return; }
    if (typed === null && expected > 0) { add(report.backfills, field); return; }
    const matches = expected === 0 ? typed === null : typed instanceof Date && (roundedSeconds ? Math.round(typed.getTime() / 1000) === expected / 1000 : typed.getTime() === expected);
    if (!matches) add(report.issues, field);
  }
  for (const row of rows) {
    if (entity === 'User') {
      for (const [old, typed] of Object.entries(userDates)) date(old, row[old], row[typed]);
      const expected = integer(row.jailTime);
      if (expected === undefined) add(report.issues, 'jailTime');
      else if (row.jailDurationSeconds === null) add(report.backfills, 'jailTime');
      else if (expected !== row.jailDurationSeconds) add(report.issues, 'jailTime');
    } else if (entity === 'Giveaway') {
      date('endsAt', row.endsAt, row.endsAtTimestamp);
      date('dateStarted', row.dateStarted, row.startedAt, 1000, true);
      const expected = integer(row.entryFee);
      if (expected === undefined || expected < 0) add(report.issues, 'entryFee');
      else if (row.entryFeeCoins === null) add(report.backfills, 'entryFee');
      else if (expected !== row.entryFeeCoins) add(report.issues, 'entryFee');
    } else if (entity === 'Reminder') {
      const expected = reminderInstant(row.dateTime);
      if (expected === undefined) add(report.issues, 'dateTime');
      else if (row.scheduledAt === null) add(report.backfills, 'dateTime');
      else if (!(row.scheduledAt instanceof Date) || row.scheduledAt.getTime() !== expected) add(report.issues, 'dateTime');
    }
  }
  return report;
}

async function auditLegacyDates(prisma) {
  const present = await prisma.$queryRawUnsafe(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name IN ('User','Giveaway','Reminder','LegacyDateArchive')`);
  const actual = new Set(present.map(row => row.table_name + '.' + row.column_name));
  const required = Object.entries(columns).flatMap(([entity, names]) => names.map(name => entity + '.' + name));
  const found = required.filter(name => actual.has(name));
  if (!found.length) return { phase: actual.has('LegacyDateArchive.legacy') ? 'retired' : 'missing', issues: {}, backfills: {}, dataReady: false };
  if (found.length !== required.length) return { phase: 'partial', missingColumns: required.filter(name => !actual.has(name)), issues: {}, backfills: {}, dataReady: false };
  const report = { issues: {}, backfills: {} };
  const tables = [
    ['User', 'id', [...Object.keys(userDates), ...Object.values(userDates), 'jailTime', 'jailDurationSeconds']],
    ['Giveaway', 'giveawayId', ['dateStarted', 'startedAt', 'endsAt', 'endsAtTimestamp', 'entryFee', 'entryFeeCoins']],
    ['Reminder', 'id', ['dateTime', 'scheduledAt']],
  ];
  // Identifiers come only from this fixed manifest. Cursor values are SQL parameters.
  for (const [entity, key, names] of tables) {
    let cursor;
    for (;;) {
      const sql = `SELECT "${key}", ${names.map(name => '"' + name + '"').join(', ')} FROM "${entity}"` +
        (cursor === undefined ? '' : ` WHERE "${key}" > $1`) + ` ORDER BY "${key}" LIMIT 1000`;
      const rows = await prisma.$queryRawUnsafe(sql, ...(cursor === undefined ? [] : [cursor]));
      inspectLegacyRows(entity, rows, report);
      if (rows.length < 1000) break;
      cursor = rows.at(-1)[key];
    }
  }
  return { phase: 'legacy', ...report, dataReady: !Object.keys(report.issues).length };
}

function codeReferences(root) {
  const references = [];
  function inspect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { inspect(file); continue; }
      if (!/\.tsx?$/.test(file) || file.endsWith('.d.ts')) continue;
      const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const model = node.expression.expression;
          const entity = ts.isPropertyAccessExpression(model) ? { user: 'User', giveaway: 'Giveaway', reminder: 'Reminder' }[model.name.text] : undefined;
          if (entity && /^(find|create|update|upsert|delete|count|aggregate|groupBy)/.test(node.expression.name.text)) {
            function inspectArgument(part) {
              if ((ts.isPropertyAssignment(part) || ts.isShorthandPropertyAssignment(part)) && columns[entity].includes(part.name.getText(ast).replace(/["']/g, ''))) {
                references.push({ file: path.relative(root, file), line: ast.getLineAndCharacterOfPosition(part.getStart(ast)).line + 1, field: entity + '.' + part.name.getText(ast) });
              }
              ts.forEachChild(part, inspectArgument);
            }
            for (const argument of node.arguments) inspectArgument(argument);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
    }
  }
  for (const component of ['api', 'bot', 'dashboard']) inspect(path.join(root, 'packages', component, 'src'));
  return references;
}

async function main() {
  const index = process.argv.indexOf('--database-url-file');
  if (index < 0 || !process.argv[index + 1]) throw Error('Usage: node scripts/legacy-date-readiness.cjs --database-url-file C:/private/target-url.txt [--rollback-window-closed --backup-verified]');
  const url = fs.readFileSync(process.argv[index + 1], 'utf8').trim();
  if (!/^postgres(ql)?:\/\/[^\r\n]+$/.test(url)) throw Error('The file must contain only the approved target database URL.');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const report = await prisma.$transaction(async tx => { await tx.$executeRaw`SET TRANSACTION READ ONLY`; return auditLegacyDates(tx); }, { timeout: 120000, isolationLevel: 'RepeatableRead' });
    const sourceReferences = codeReferences(path.resolve(__dirname, '..'));
    const rollbackWindowConfirmedClosed = process.argv.includes('--rollback-window-closed'), backupVerified = process.argv.includes('--backup-verified');
    console.log(JSON.stringify({ ...report, sourceReferences, rollbackWindowConfirmedClosed, backupVerified,
      readyToRemove: report.phase === 'legacy' && report.dataReady && !sourceReferences.length && rollbackWindowConfirmedClosed && backupVerified,
      nextStep: report.phase === 'retired' ? 'Legacy columns are already retired. Preserve the archive and verified backup.' : 'Review conflicts; valid missing typed values are listed as backfills. Confirm the backup, closed rollback window, and coordinated cutover before approving the guarded migration.' }, null, 2));
    if (!['legacy', 'retired'].includes(report.phase) || Object.keys(report.issues).length || sourceReferences.length) process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
}
module.exports = { auditLegacyDates, inspectLegacyRows, codeReferences, compareDate, reminderInstant };
if (require.main === module) main().catch(() => { console.error('Readiness check failed. Verify PostgreSQL access and the explicit target URL; no data was changed.'); process.exitCode = 1; });
