const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
class DatabaseError extends Error {}
function need(ok, message) { if (!ok) throw new DatabaseError(message); }
function privatePath(file) {
  need(typeof file === 'string' && path.isAbsolute(file), 'Absolute private path required');
  const resolved = fs.realpathSync(file);
  const relative = path.relative(root, resolved);
  need(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Private files must be outside checkout');
  need(fs.statSync(resolved).isFile(), 'Private input must be a regular file');
  if (process.platform !== 'win32') need((fs.statSync(resolved).mode & 0o077) === 0, 'Private input must have owner-only permissions');
  return resolved;
}
function databaseName(environment) {
  need(['development', 'production'].includes(environment), 'Choose development or production');
  return 'botlog_' + environment;
}
function validateDatabase(database, read, raw) {
  if (!database) return { mode: 'neon' };
  need(database && typeof database === 'object', 'Invalid database release');
  if (database.mode === 'neon') {
    need(Object.keys(database).join() === 'mode', 'Unknown Neon database field');
    return database;
  }
  need(database.mode === 'docker' && Object.keys(database).filter(key => key !== 'volume').sort().join() === 'credentialsFile,image,major,mode', 'Invalid Docker database fields');
  if (database.volume !== undefined) need(/^botlog-(development|production)_postgres_[a-z0-9_]+$/.test(database.volume), 'Invalid PostgreSQL volume name');
  need(/^sha256:[a-f0-9]{64}$/.test(database.image), 'Immutable PostgreSQL image ID required');
  need(Number.isInteger(database.major) && database.major >= 15 && database.major <= 99, 'PostgreSQL major 15 or newer required');
  database.credentialsFile = privatePath(database.credentialsFile);
  const credentials = raw(read(database.credentialsFile));
  const keys = ['APP_PASSWORD', 'BACKUP_PASSWORD', 'OWNER_PASSWORD', 'POSTGRES_PASSWORD'];
  need(Object.keys(credentials).sort().join() === keys.join(), 'Unknown or missing PostgreSQL credential');
  need(keys.every(key => credentials[key].length >= 24 && !credentials[key].includes('REPLACE')), 'Use random PostgreSQL passwords of at least 24 characters');
  need(new Set(Object.values(credentials)).size === keys.length, 'PostgreSQL roles must have different passwords');
  return database;
}
module.exports = { DatabaseError, need, privatePath, databaseName, validateDatabase };
