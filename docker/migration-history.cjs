const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

class MigrationCheckError extends Error {}

function readReleaseMigrations(directory = path.join(__dirname, '../prisma/migrations')) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(directory, entry.name, 'migration.sql')))
    .map(entry => {
      const source = fs.readFileSync(path.join(directory, entry.name, 'migration.sql'), 'utf8');
      const lf = source.replace(/\r\n/g, '\n');
      // Checkouts may use LF or CRLF; only line-ending equivalence is accepted.
      const checksums = [...new Set([source, lf, lf.replace(/\n/g, '\r\n')]
        .map(text => createHash('sha256').update(text).digest('hex')))];
      return { name: entry.name, checksums };
    }).sort((left, right) => left.name.localeCompare(right.name));
}

function validateMigrationHistory(expected, applied) {
  if (!expected.length) throw new MigrationCheckError('No release migrations found');
  if (applied.some(migration => !migration.finished))
    throw new MigrationCheckError('Prisma migration history contains an unfinished migration');
  const byName = new Map(applied.map(migration => [migration.migration_name, migration]));
  if (byName.size !== applied.length)
    throw new MigrationCheckError('Prisma migration history contains duplicate active migrations');
  const missing = expected.filter(migration => !byName.has(migration.name));
  if (missing.length)
    throw new MigrationCheckError(`Required Prisma migrations are pending: ${missing.map(migration => migration.name).join(', ')}`);
  const expectedNames = new Set(expected.map(migration => migration.name));
  if (applied.some(migration => !expectedNames.has(migration.migration_name)))
    throw new MigrationCheckError('Database migrations do not match this release: unexpected migrations are applied');
  for (const migration of expected) {
    if (!migration.checksums.includes(byName.get(migration.name).checksum))
      throw new MigrationCheckError(`Prisma migration checksum mismatch: ${migration.name}`);
  }
}

module.exports = { MigrationCheckError, readReleaseMigrations, validateMigrationHistory };
