// Offline release-history checks. No environment files or database connections.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readReleaseMigrations, validateMigrationHistory } = require('../docker/migration-history.cjs');
const hash = text => createHash('sha256').update(text).digest('hex');
const expected = [{ name: '20261212000000_test', checksums: [hash('SELECT 1;\n')] }];
const applied = () => [{ migration_name: expected[0].name, checksum: expected[0].checksums[0], finished: true }];

test('release gate accepts matching history and rejects missing, unfinished, newer, edited, or duplicate history', () => {
  assert.doesNotThrow(() => validateMigrationHistory(expected, applied()));
  assert.throws(() => validateMigrationHistory(expected, []), /pending/);
  assert.throws(() => validateMigrationHistory(expected, [{ ...applied()[0], finished: false }]), /unfinished/);
  assert.throws(() => validateMigrationHistory(expected, [...applied(), { migration_name: 'future', finished: true }]), /unexpected/);
  assert.throws(() => validateMigrationHistory(expected, [{ ...applied()[0], checksum: hash('SELECT 2;\n') }]), /checksum mismatch/);
  assert.throws(() => validateMigrationHistory(expected, [...applied(), ...applied()]), /duplicate/);
  assert.throws(() => validateMigrationHistory([], []), /No release migrations/);
});

test('migration checksums allow LF/CRLF checkouts but reject changed SQL', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'botlog-migration-check-'));
  t.after(() => {
    const resolved = fs.realpathSync(directory);
    assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('botlog-migration-check-'));
    fs.rmSync(resolved, { recursive: true });
  });
  const migration = path.join(directory, expected[0].name);
  fs.mkdirSync(migration);
  fs.writeFileSync(path.join(migration, 'migration.sql'), 'SELECT 1;\r\n');
  const manifest = readReleaseMigrations(directory);
  for (const sql of ['SELECT 1;\n', 'SELECT 1;\r\n'])
    assert.doesNotThrow(() => validateMigrationHistory(manifest, [{ ...applied()[0], checksum: hash(sql) }]));
  assert.throws(() => validateMigrationHistory(manifest, [{ ...applied()[0], checksum: hash('SELECT 2;\r\n') }]), /checksum/);
});
