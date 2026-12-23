const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Prisma } = require('@prisma/client');
const { inspectLegacyRows, codeReferences, reminderInstant } = require('./legacy-date-readiness.cjs');
const path = require('node:path');
const { cutoverArguments } = require('./legacy-date-cutover.cjs');
const { spawnSync } = require('node:child_process');

test('cutover refuses missing operator confirmations before reading a target or contacting PostgreSQL', () => {
  const required = ['--apply-approved', '--rollback-window-closed', '--backup-verified', '--services-stopped'];
  const target = ['--database-url-file', 'C:/nonexistent-private-target.txt'];
  for (const flag of required) assert.throws(() => cutoverArguments([...target, ...required.filter(item => item !== flag)]), /No database changes made/);
  assert.equal(cutoverArguments([...target, ...required]), target[1]);
  assert.throws(() => cutoverArguments(required), /explicit --database-url-file/);
  assert.throws(() => cutoverArguments([...target, ...required, '--surprise']), /Unexpected argument/);
  const result = spawnSync(process.execPath, [path.join(__dirname, 'legacy-date-cutover.cjs'), ...target], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No database changes made/);
  assert.doesNotMatch(result.stderr, /ENOENT|Prisma|password|postgresql:\/\//);
});

test('generated models and application storage queries do not contain retired fields', () => {
  const retired = { User: ['lastMessageDate', 'lastRobDate', 'lastHeistDate', 'lastCoinFlipDate', 'lastBodyguardDate', 'jailTime'],
    Giveaway: ['dateStarted', 'endsAt', 'entryFee'], Reminder: ['dateTime'] };
  for (const [entity, names] of Object.entries(retired)) {
    const model = Prisma.dmmf.datamodel.models.find(model => model.name === entity);
    for (const name of names) assert.ok(!model.fields.some(field => field.name === name), entity + '.' + name);
  }
  assert.deepEqual(codeReferences(path.resolve(__dirname, '..')), []);
});

test('readiness distinguishes safe missing values from genuine conflicts and preserves rounded start precision', () => {
  const report = inspectLegacyRows('Giveaway', [
    { endsAt: '1800000000123', endsAtTimestamp: null, dateStarted: '1700000000', startedAt: new Date(1700000000123), entryFee: '12', entryFeeCoins: null },
    { endsAt: '1800000000123', endsAtTimestamp: new Date(1800000000124), dateStarted: '1700000001', startedAt: new Date(1700000000999), entryFee: '-1', entryFeeCoins: null },
  ]);
  assert.deepEqual(report.backfills, { 'Giveaway.endsAt': 1, 'Giveaway.entryFee': 1 });
  assert.deepEqual(report.issues, { 'Giveaway.endsAt': 1, 'Giveaway.entryFee': 1 });
});

test('reminder readiness rejects impossible calendar dates and ambiguous text', () => {
  assert.equal(reminderInstant('2027-01-15T16:00:00+08:00'), Date.parse('2027-01-15T08:00:00Z'));
  assert.equal(reminderInstant('2027-02-30T16:00:00Z'), undefined);
  assert.equal(reminderInstant('someday'), undefined);
  assert.equal(reminderInstant('2027-01-15 16:00'), undefined);
  const report = inspectLegacyRows('Reminder', [{ dateTime: '2027-01-15T16:00:00+08:00', scheduledAt: null }]);
  assert.deepEqual(report.backfills, { 'Reminder.dateTime': 1 });
  assert.deepEqual(report.issues, {});
});
