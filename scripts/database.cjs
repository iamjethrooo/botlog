// Operator-only database tooling. No checkout .env, shell interpolation, or live overwrite.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { DatabaseError, need, privatePath, databaseName } = require('./database-config.cjs');
const { validateRelease, validatePair, composeArgs, composeEnv, raw, policy } = require('./deployment.cjs');
const { MigrationCheckError, readReleaseMigrations, validateMigrationHistory } = require('../docker/migration-history.cjs');
const root = path.resolve(__dirname, '..');
const ID = /^\d{8}T\d{9}Z-[a-f0-9]{12}$/;
const HOUR = 3600000;
const MAX_COMMAND_MS = 5 * 60 * 1000;
const archiveOptions = ['--format=custom', '--compress=6', '--no-acl'];
// These options are used only with a newly created, isolated restore target.
// Some Neon dumps explicitly recreate public instead of assuming it exists.
const restoreOptions = ['--exit-on-error', '--single-transaction', '--clean', '--if-exists', '--no-owner', '--no-acl'];
const { restoreGrantsSql } = require('../docker/database-grants.cjs');
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function atomicJson(file, value) {
  const temporary = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
}
function sha256(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, bytes));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
function backupId(now = new Date()) {
  return now.toISOString().replace(/[-:.]/g, '') + '-' + crypto.randomBytes(6).toString('hex');
}
function validateMetadata(m, environment, id) {
  need(m && m.format === 1 && m.id === id && ID.test(id) && m.environment === environment, 'Backup identity mismatch');
  need(Number.isFinite(Date.parse(m.snapshotAt)) && m.snapshotAt === new Date(Date.parse(m.snapshotAt)).toISOString(), 'Invalid snapshot time');
  need(Number.isInteger(m.major) && m.major >= 15 && Number.isSafeInteger(m.archiveBytes) && m.archiveBytes > 0 && Number.isSafeInteger(m.databaseBytes) && m.databaseBytes > 0 && /^[a-f0-9]{64}$/.test(m.sha256), 'Invalid backup manifest');
  need(m.database === databaseName(environment), 'Backup database mismatch');
  return m;
}
function verifyArchive(file, metadata) {
  need(fs.statSync(file).size === metadata.archiveBytes && sha256(file) === metadata.sha256, 'Backup checksum/size mismatch');
}
function canonicalSchema(text) {
  return text.replace(/\r\n/g, '\n').replace(/^\\(?:un)?restrict .*(?:\n|$)/gm, '')
    .replace(/^-- Dumped (?:from database|by pg_dump) version .*(?:\n|$)/gm, '').trim();
}
function manifestSummary(file) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(file, 'r');
  let tablesRead = 0, sequencesRead = 0, carry = '';
  try {
    const buffer = Buffer.alloc(65536);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null))) {
      hash.update(buffer.subarray(0, bytes));
      const lines = (carry + buffer.subarray(0, bytes).toString('utf8')).split('\n');
      carry = lines.pop();
      for (const line of lines) {
        if (line.startsWith('table ')) tablesRead++;
        if (line.startsWith('sequence ')) sequencesRead++;
      }
    }
    need(tablesRead > 0, 'Empty restored data manifest');
    return { dataManifestSha256: hash.digest('hex'), tablesRead, sequencesRead };
  } finally { fs.closeSync(fd); }
}
function sourceFile(file, environment) {
  const resolved = privatePath(file), values = raw(fs.readFileSync(resolved, 'utf8'));
  need(Object.keys(values).sort().join() === 'PGDATABASE,PGHOST,PGPASSWORD,PGPORT,PGSSLMODE,PGUSER', 'Use only the six documented Neon source fields');
  need(values.PGHOST === policy[environment].endpoint + '.ap-southeast-1.aws.neon.tech' && values.PGDATABASE === 'neondb' && values.PGUSER === 'neondb_owner' && values.PGPORT === '5432' && values.PGSSLMODE === 'require' && values.PGPASSWORD.length > 0, 'Source must be the reviewed direct Neon endpoint with TLS');
  return resolved;
}
function retention(backups, protectedIds = []) {
  const sorted = [...backups].sort((a, b) => Date.parse(b.snapshotAt) - Date.parse(a.snapshotAt));
  const keep = new Set([...protectedIds, ...sorted.filter(b => b.keep === true).map(b => b.id), ...sorted.slice(0, 48).map(b => b.id)]);
  // UTC calendar days and ISO-style Monday weeks, not elapsed-time buckets.
  for (const [limit, bucket] of [[14, date => date.toISOString().slice(0, 10)], [4, date => {
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date.toISOString().slice(0, 10);
  }]]) {
    const seen = new Set();
    for (const b of sorted) {
      const key = bucket(new Date(b.snapshotAt));
      if (!seen.has(key) && seen.size < limit) { seen.add(key); keep.add(b.id); }
    }
  }
  return keep;
}
function loadConfig(file, environment) {
  const config = json(privatePath(file));
  const allowed = ['environment', 'release', 'releaseManifest', 'backupDirectory', 'rcloneConfigFile', 'rcloneRemote', 'driveRemote', 'minFreeBytes', 'archiveEstimateBytes', 'discordWebhookFile', 'backupHeartbeatFile', 'verifyHeartbeatFile', 'protectedBackups'];
  need(Object.keys(config).every(key => allowed.includes(key)), 'Unknown database configuration field');
  need(config.environment === environment, 'Configuration environment mismatch');
  databaseName(environment);
  const singleRelease = Object.hasOwn(config, 'release');
  need(singleRelease !== Object.hasOwn(config, 'releaseManifest'), 'Provide exactly one release or releaseManifest');
  config.rcloneConfigFile = privatePath(config.rcloneConfigFile);
  const notificationFiles = ['backupHeartbeatFile', 'verifyHeartbeatFile'];
  if (config.discordWebhookFile !== undefined) notificationFiles.push('discordWebhookFile');
  for (const key of notificationFiles) {
    config[key] = privatePath(config[key]);
    const value = fs.readFileSync(config[key], 'utf8').trim();
    need(key === 'discordWebhookFile' ? /^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(value) : /^https:\/\/hc-ping\.com\/[a-f0-9-]+$/.test(value), 'Invalid private notification URL');
  }
  need(typeof config.backupDirectory === 'string' && path.isAbsolute(config.backupDirectory), 'Absolute backup directory required');
  const directory = fs.realpathSync(config.backupDirectory);
  const relative = path.relative(root, directory);
  need((relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) && fs.statSync(directory).isDirectory(), 'Backup directory must exist outside checkout');
  if (process.platform !== 'win32') need((fs.statSync(directory).mode & 0o077) === 0, 'Backup directory must have owner-only permissions');
  config.backupDirectory = directory;
  const claim = path.join(directory, 'environment.json');
  if (fs.existsSync(claim)) need(json(claim).environment === environment, 'Backup directory belongs to another environment');
  need(/^[a-zA-Z0-9_-]+:$/.test(config.rcloneRemote) && /^[a-zA-Z0-9_-]+:$/.test(config.driveRemote) && config.rcloneRemote !== config.driveRemote, 'Use distinct crypt and Drive remote names without paths');
  need(Number.isSafeInteger(config.minFreeBytes) && config.minFreeBytes >= 1024 ** 3 && Number.isSafeInteger(config.archiveEstimateBytes) && config.archiveEstimateBytes > 0, 'Set disk reserve (at least 1 GiB) and measured archive estimate');
  need(Array.isArray(config.protectedBackups) && config.protectedBackups.every(id => ID.test(id)), 'Invalid protected backup IDs');
  let release;
  if (singleRelease) {
    release = config.release;
    validateRelease(environment, release);
  } else {
    config.releaseManifest = privatePath(config.releaseManifest);
    release = validatePair(json(config.releaseManifest))[environment];
  }
  need(release.database?.mode === 'docker', 'Database tooling requires a Docker-mode release');
  return { ...config, release };
}
function withLock(directory, callback) {
  const file = path.join(directory, 'operator.lock');
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); }
  catch { need(false, 'Database operation already locked; inspect stale lock manually'); }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString() }));
    return callback();
  } finally { fs.closeSync(fd); fs.unlinkSync(file); }
}
function claimDirectory(directory, environment) {
  const file = path.join(directory, 'environment.json');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ environment }) + '\n', { mode: 0o600, flag: 'wx' });
  need(json(file).environment === environment, 'Backup directory belongs to another environment');
}
class Operator {
  constructor(config, dependencies = {}) {
    this.c = config;
    this.deadline = Date.now() + 20 * 60 * 1000;
    this.spawn = dependencies.spawn || spawnSync;
    this.env = composeEnv(config.release, config.environment);
  }
  run(command, args, options = {}) {
    need(Date.now() < this.deadline, 'Database operation deadline exceeded');
    const result = this.spawn(command, args, {
      env: this.env, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      timeout: Math.max(1, Math.min(MAX_COMMAND_MS, this.deadline - Date.now())), ...options,
    });
    need(result.status === 0 && !result.error, command === 'docker' ? 'Docker database command failed' : 'Backup transport command failed');
    return result.stdout?.toString().trim() || '';
  }
  docker(args, options) {
    return this.run('docker', [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args], options);
  }
  image() {
    const image = JSON.parse(this.docker(['image', 'inspect', this.c.release.database.image]))[0];
    need(image.Id === this.c.release.database.image && image.Config.Env.includes('PG_MAJOR=' + this.c.release.database.major), 'Reviewed local PostgreSQL image/major mismatch');
    return image;
  }
  rclone(args) {
    // Copy token-refresh updates back to this explicit private file; no ambient config.
    const env = Object.fromEntries(Object.entries(this.env).filter(([key]) => !/^RCLONE_/i.test(key)));
    return this.run('rclone', ['--config', this.c.rcloneConfigFile, '--contimeout', '15s', '--timeout', '60s', '--retries', '3', '--low-level-retries', '3', ...args], { env });
  }
  remote(id = '') { return this.c.rcloneRemote + this.c.environment + (id ? '/' + id : ''); }
  disk(required = this.c.archiveEstimateBytes) {
    const stat = fs.statfsSync(this.c.backupDirectory, { bigint: true });
    need(stat.bavail * stat.bsize >= BigInt(this.c.minFreeBytes) + BigInt(required), 'Insufficient backup disk space');
  }
  container() {
    const id = this.docker([...composeArgs(this.c.environment, this.c.release), 'ps', '-q', 'postgres']);
    need(/^[a-f0-9]{12,64}$/.test(id), 'Exactly one running PostgreSQL container required');
    const inspect = JSON.parse(this.docker(['inspect', id]))[0];
    need(inspect.Image === this.c.release.database.image && inspect.Config.Labels['com.docker.compose.project'] === 'botlog-' + this.c.environment && inspect.Config.Labels['com.docker.compose.service'] === 'postgres', 'PostgreSQL container identity mismatch');
    const expected = require('./deployment.cjs').raw(fs.readFileSync(this.c.release.database.credentialsFile, 'utf8'));
    for (const [key, value] of Object.entries(expected)) need(inspect.Config.Env.includes(key + '=' + value), 'Running PostgreSQL credentials differ from reviewed configuration');
    need(inspect.Config.Env.includes('POSTGRES_DB=' + databaseName(this.c.environment)), 'Running database identity mismatch');
    const expectedVolume = this.c.release.database.volume || 'botlog-' + this.c.environment + '_postgres_data';
    need(inspect.Mounts.some(mount => mount.Type === 'volume' && mount.Name === expectedVolume && mount.Destination === '/var/lib/postgresql'), 'Running PostgreSQL volume mismatch');
    return id;
  }
  pg(container, role, program, args, options) {
    const passwords = { postgres: 'POSTGRES_PASSWORD', botlog_owner: 'OWNER_PASSWORD', botlog_app: 'APP_PASSWORD', botlog_backup: 'BACKUP_PASSWORD' };
    need(Object.hasOwn(passwords, role), 'Unknown database role');
    // Passwords remain in the container environment, never host argv or logs.
    return this.docker(['exec', '-i', container, 'sh', '-c', `export PGPASSWORD="$${passwords[role]}"; exec "$@"`, 'sh', program,
      '-w', '-h', '127.0.0.1', '-U', role, '-d', databaseName(this.c.environment), ...args], options);
  }
  sourcePg(file, program, args, options) {
    return this.docker(['run', '--pull=never', '--rm', '-i', '--network', 'bridge', '--env-file', file, '--entrypoint', program, this.c.release.database.image, ...args], options);
  }
  sql(container, role, sql) {
    return this.pg(container, role, 'psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql });
  }
  integrity(container, source) {
    const file = path.join(this.c.backupDirectory, 'integrity-' + crypto.randomBytes(8).toString('hex') + '.tmp');
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
      const options = { input: fs.readFileSync(path.join(__dirname, 'postgres-recovery-check.sql')), stdio: ['pipe', fd, 'pipe'] };
      if (source) this.sourcePg(source, 'psql', args, options);
      else this.pg(container, 'botlog_backup', 'psql', args, options);
    } finally { fs.closeSync(fd); }
    try {
      const schemaArgs = ['--schema-only', '--schema=public', '--no-owner', '--no-acl'];
      const schema = source ? this.sourcePg(source, 'pg_dump', schemaArgs) : this.pg(container, 'botlog_backup', 'pg_dump', schemaArgs);
      return { ...manifestSummary(file), schemaSha256: crypto.createHash('sha256').update(canonicalSchema(schema)).digest('hex') };
    } finally { fs.unlinkSync(file); }
  }
  transportCheck() {
    const remotes = JSON.parse(this.rclone(['config', 'dump']));
    const crypt = remotes[this.c.rcloneRemote.slice(0, -1)];
    const drive = remotes[this.c.driveRemote.slice(0, -1)];
    need(crypt?.type === 'crypt' && crypt.remote === this.c.driveRemote + 'botlog-backups' && crypt.filename_encryption === 'standard' && crypt.directory_name_encryption !== 'false' && crypt.password, 'Require encrypted contents and names under Drive botlog-backups');
    need(drive?.type === 'drive' && drive.client_id && drive.client_secret && drive.scope === 'drive.file', 'Require personal OAuth client and drive.file scope');
    const quota = JSON.parse(this.rclone(['about', this.c.driveRemote, '--json']));
    const retainedBytes = this.remoteBackups().filter(backup => !backup.keep && !this.c.protectedBackups.includes(backup.id)).reduce((total, backup) => total + backup.archiveBytes, 0);
    need(Number.isFinite(quota.free) && quota.free >= this.c.archiveEstimateBytes * 2 && quota.free + retainedBytes >= this.c.archiveEstimateBytes * 67, 'Drive quota cannot accommodate measured retention plus one upload');
    return quota.free;
  }
  check(source) {
    this.image();
    this.disk(this.c.archiveEstimateBytes * 2);
    const free = fs.statfsSync(this.c.backupDirectory, { bigint: true });
    let localBytes = 0;
    for (const entry of fs.readdirSync(this.c.backupDirectory, { withFileTypes: true })) {
      if (entry.isDirectory() && ID.test(entry.name) && !fs.lstatSync(path.join(this.c.backupDirectory, entry.name)).isSymbolicLink()) {
        const marker = path.join(this.c.backupDirectory, entry.name, 'complete.json');
        if (fs.existsSync(marker)) {
          const backup = validateMetadata(json(marker), this.c.environment, entry.name);
          if (!backup.keep && !this.c.protectedBackups.includes(backup.id)) localBytes += backup.archiveBytes;
        }
      }
    }
    need(free.bavail * free.bsize + BigInt(localBytes) >= BigInt(this.c.minFreeBytes) + BigInt(this.c.archiveEstimateBytes) * 50n, 'Local disk cannot accommodate 24-hour retention and scratch space');
    if (source) {
      const inventory = JSON.parse(this.sourcePg(source, 'psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', `SELECT json_build_object(
        'version', current_setting('server_version'), 'major', current_setting('server_version_num')::int / 10000,
        'databaseBytes', pg_database_size(current_database()),
        'schemas', (SELECT json_agg(nspname) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'),
        'extensions', (SELECT json_agg(extname) FROM pg_extension),
        'unfinishedMigrations', (SELECT count(*) FROM public."_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL),
        'otherClients', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()));`]));
      need(inventory.major === this.c.release.database.major && inventory.unfinishedMigrations === 0, 'Neon source version or migration history requires review');
      return { ...inventory, driveFreeBytes: this.transportCheck(), status: 'source-inventory-only; review schemas/extensions and stop all writers before final export' };
    }
    const container = this.container();
    const version = this.sql(container, 'botlog_backup', 'SHOW server_version_num;');
    need(Math.floor(Number(version) / 10000) === this.c.release.database.major, 'Source PostgreSQL major differs from release');
    this.sql(container, 'botlog_backup', 'SELECT count(*) FROM public."_prisma_migrations";');
    this.migrationHistory(container, 'botlog_backup');
    return { major: this.c.release.database.major, databaseBytes: Number(this.sql(container, 'botlog_backup', 'SELECT pg_database_size(current_database());')), driveFreeBytes: this.transportCheck(), status: 'ready' };
  }
  remoteBackups() {
    const result = [];
    const environments = JSON.parse(this.rclone(['lsjson', this.c.rcloneRemote, '--dirs-only']));
    if (!environments.some(entry => entry.Name === this.c.environment)) return result;
    const scratch = fs.mkdtempSync(path.join(this.c.backupDirectory, 'remote-markers-'));
    try {
      // Fetch only completion markers in one bounded-concurrency transfer. Two
      // subprocesses per retained backup made inventory exceed schedule windows.
      this.rclone(['copy', this.remote(), scratch, '--include', '/*/complete.json',
        '--max-depth', '2', '--transfers', '4', '--checkers', '4']);
      for (const entry of fs.readdirSync(scratch, { withFileTypes: true })) {
        if (!entry.isDirectory() || !ID.test(entry.name)) continue;
        const marker = path.join(scratch, entry.name, 'complete.json');
        if (!fs.existsSync(marker)) continue;
        need(fs.statSync(marker).size <= 16 * 1024 * 1024, 'Backup completion marker exceeds size limit');
        result.push(validateMetadata(json(marker), this.c.environment, entry.name));
      }
      return result;
    } finally {
      // Transport failures must abort inventory, never look like an empty set.
      need(path.dirname(fs.realpathSync(scratch)) === fs.realpathSync(this.c.backupDirectory), 'Unsafe inventory scratch cleanup');
      fs.rmSync(scratch, { recursive: true });
    }
  }
  prune() {
    const backups = this.remoteBackups();
    const keep = retention(backups, this.c.protectedBackups);
    for (const b of backups) if (!keep.has(b.id)) {
      // Exact known artifacts only. Never sync, purge, or empty unrelated Drive trash.
      for (const file of ['complete.json', 'manifest.json', 'database.dump']) this.rclone(['deletefile', this.remote(b.id) + '/' + file, '--drive-use-trash=false']);
      this.rclone(['rmdir', this.remote(b.id)]);
    }
    const cutoff = Date.now() - 24 * HOUR;
    for (const entry of fs.readdirSync(this.c.backupDirectory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const directory = path.join(this.c.backupDirectory, entry.name);
      if (fs.lstatSync(directory).isSymbolicLink() || !fs.existsSync(path.join(directory, 'complete.json'))) continue;
      const m = validateMetadata(json(path.join(directory, 'complete.json')), this.c.environment, entry.name);
      if (Date.parse(m.snapshotAt) < cutoff && !m.keep && !this.c.protectedBackups.includes(m.id)) {
        for (const file of ['database.dump', 'manifest.json', 'complete.json']) fs.unlinkSync(path.join(directory, file));
        fs.rmdirSync(directory);
      }
    }
  }
  backup(keep = false, source) {
    const preflight = this.check(source);
    const started = performance.now(), id = backupId();
    const directory = path.join(this.c.backupDirectory, id);
    fs.mkdirSync(directory, { mode: 0o700 });
    const partial = path.join(directory, 'database.dump.partial');
    const archive = path.join(directory, 'database.dump');
    const fd = fs.openSync(partial, 'wx', 0o600);
    const snapshotAt = new Date().toISOString();
    try {
      const options = { stdio: ['pipe', fd, 'pipe'] };
      if (source) this.sourcePg(source, 'pg_dump', ['-w', ...archiveOptions, '--schema=public'], options);
      else this.pg(this.container(), 'botlog_backup', 'pg_dump', archiveOptions, options);
    } finally { fs.closeSync(fd); }
    need(fs.statSync(partial).size > 0, 'Empty database archive');
    need(fs.statSync(partial).size <= this.c.archiveEstimateBytes, 'Archive exceeded estimate; increase measured capacity before upload');
    const listFd = fs.openSync(partial, 'r');
    try {
      const toc = this.docker(['run', '--pull=never', '--rm', '-i', '--network', 'none', '--entrypoint', 'pg_restore', this.c.release.database.image, '--list'], { stdio: [listFd, 'pipe', 'pipe'] });
      need(toc.includes('_prisma_migrations'), 'Archive is missing Prisma migration history');
    } finally { fs.closeSync(listFd); }
    fs.renameSync(partial, archive);
    const metadata = { format: 1, id, environment: this.c.environment, database: databaseName(this.c.environment), snapshotAt,
      major: this.c.release.database.major, databaseBytes: preflight.databaseBytes, sourceMode: source ? 'neon-public-schema' : 'docker',
      serverVersion: source ? this.sourcePg(source, 'psql', ['-X', '-qAt', '-c', 'SHOW server_version;']) : this.sql(this.container(), 'botlog_backup', 'SHOW server_version;'), postgresImage: this.c.release.database.image,
      botImage: this.c.release.botImage, dashboardImage: this.c.release.dashboardImage,
      archiveBytes: fs.statSync(archive).size, sha256: sha256(archive), keep };
    atomicJson(path.join(directory, 'manifest.json'), metadata);
    this.rclone(['copy', directory, this.remote(id), '--exclude', '*.partial']);
    this.rclone(['cryptcheck', directory, this.remote(id), '--one-way']);
    atomicJson(path.join(directory, 'complete.json'), metadata);
    this.rclone(['copyto', path.join(directory, 'complete.json'), this.remote(id) + '/complete.json']);
    this.rclone(['cryptcheck', directory, this.remote(id), '--one-way']);
    const previous = status(this.c.backupDirectory);
    const successfulSnapshots = [...(previous.successfulSnapshots || []), snapshotAt].filter(time => Date.now() - Date.parse(time) <= 48 * HOUR).slice(-100);
    atomicJson(path.join(this.c.backupDirectory, 'status.json'), { successfulSnapshots, lastAttemptAt: snapshotAt, lastUploadedSnapshotAt: snapshotAt, lastBackupId: id, lastResult: 'success', durationMs: Math.round(performance.now() - started) });
    this.prune();
    return { id, snapshotAt, archiveBytes: metadata.archiveBytes, durationMs: Math.round(performance.now() - started), peakNodeRssBytes: process.resourceUsage().maxRSS * 1024 };
  }
  download(id, directory) {
    need(ID.test(id), 'Invalid backup ID');
    this.rclone(['copy', this.remote(id), directory, '--include', '/database.dump', '--include', '/manifest.json', '--include', '/complete.json']);
    const m = validateMetadata(json(path.join(directory, 'complete.json')), this.c.environment, id);
    need(JSON.stringify(m) === JSON.stringify(json(path.join(directory, 'manifest.json'))), 'Backup manifest/marker mismatch');
    need(m.major === this.c.release.database.major, 'Restore requires matching PostgreSQL major');
    const archive = path.join(directory, 'database.dump');
    verifyArchive(archive, m);
    return m;
  }
  restore(id, keepVolume) {
    this.disk(this.c.archiveEstimateBytes * 2);
    const started = performance.now();
    const scratch = fs.mkdtempSync(path.join(this.c.backupDirectory, 'restore-'));
    const suffix = crypto.randomBytes(8).toString('hex');
    const volume = 'botlog-' + this.c.environment + '_postgres_restore_' + suffix;
    const name = 'botlog-restore-' + suffix;
    let container, createdVolume = false, success = false;
    try {
      const m = this.download(id, scratch);
      this.disk(m.archiveBytes * 2);
      this.image();
      this.docker(['volume', 'create', '--label', 'botlog.restore=' + suffix, volume]);
      createdVolume = true;
      const availableKiB = Number(this.docker(['run', '--pull=never', '--rm', '--network', 'none', '--mount', `type=volume,source=${volume},target=/var/lib/postgresql`, '--entrypoint', 'sh', this.c.release.database.image, '-c', "df -Pk /var/lib/postgresql | awk 'NR==2 {print $4}'"]));
      need(Number.isFinite(availableKiB) && availableKiB * 1024 >= this.c.minFreeBytes + Math.max(m.databaseBytes * 2, m.archiveBytes * 8), 'Insufficient Docker-volume disk for a safe isolated restore');
      container = this.docker(['create', '--pull=never', '--name', name, '--label', 'botlog.restore=' + suffix, '--network', 'none', '--memory', '1g', '--cpus', '1',
        '--env-file', this.c.release.database.credentialsFile, '--env', 'POSTGRES_DB=' + databaseName(this.c.environment),
        '--env', `PGDATA=/var/lib/postgresql/${m.major}/docker`, '--mount', `type=volume,source=${volume},target=/var/lib/postgresql`, this.c.release.database.image]);
      this.docker(['start', container]);
      // psql retries its own connection with a short bounded poll, no host shell.
      this.docker(['exec', container, 'sh', '-c', 'i=0; until pg_isready -U postgres -d "$POSTGRES_DB" >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 60 ] || exit 1; sleep 1; done']);
      // pg_isready can see the entrypoint's temporary server. Require TCP roles too.
      this.docker(['exec', container, 'sh', '-c', 'export PGPASSWORD="$OWNER_PASSWORD"; i=0; until psql -w -h 127.0.0.1 -U botlog_owner -d "$POSTGRES_DB" -c "SELECT 1" >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 60 ] || exit 1; sleep 1; done']);
      const fd = fs.openSync(path.join(scratch, 'database.dump'), 'r');
      try {
        this.pg(container, 'botlog_owner', 'pg_restore', restoreOptions, { stdio: [fd, 'pipe', 'pipe'] });
      } finally { fs.closeSync(fd); }
      // Dropping/recreating public also removes its schema-specific defaults.
      this.sql(container, 'botlog_owner', restoreGrantsSql);
      const integrity = this.validateRestored(container);
      this.sql(container, 'botlog_owner', 'ANALYZE;');
      success = true;
      let postgresPeakBytes = null;
      try { postgresPeakBytes = Number(this.docker(['exec', container, 'sh', '-c', 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes'])) || null; } catch { /* Older kernels may not expose memory peak. */ }
      const report = { id, volume: keepVolume ? volume : null, durationMs: Math.round(performance.now() - started), peakNodeRssBytes: process.resourceUsage().maxRSS * 1024, postgresPeakBytes, integrity, verified: true, verifiedAt: new Date().toISOString() };
      atomicJson(path.join(this.c.backupDirectory, 'verify-status.json'), report);
      return report;
    } finally {
      // Reserve a separate cleanup window even after the operation deadline.
      this.deadline = Math.max(this.deadline, Date.now() + 2 * 60 * 1000);
      // Only random resources created by this invocation are candidates for deletion.
      // A retained volume is stopped cleanly before becoming a promotion candidate.
      if (container) {
        this.docker(['stop', '--time', '60', container]);
        this.docker(['rm', '-v', container]);
      }
      if (createdVolume && (!keepVolume || !success)) {
        const inspected = JSON.parse(this.docker(['volume', 'inspect', volume]))[0];
        need(inspected.Labels?.['botlog.restore'] === suffix, 'Restore cleanup label mismatch');
        this.docker(['volume', 'rm', volume]);
      }
      need(path.dirname(fs.realpathSync(scratch)) === fs.realpathSync(this.c.backupDirectory), 'Unsafe scratch cleanup');
      fs.rmSync(scratch, { recursive: true });
    }
  }
  validateRestored(container) {
    this.migrationHistory(container, 'botlog_app');
    this.sql(container, 'botlog_app', 'SELECT count(*) FROM public."User"; SELECT count(*) FROM public."Guild"; SELECT count(*) FROM public."Inventory";');
    this.sql(container, 'botlog_app', 'BEGIN; UPDATE public."User" SET cash = cash WHERE false; UPDATE public."Guild" SET name = name WHERE false; ROLLBACK;');
    need(this.sql(container, 'botlog_owner', 'SELECT count(*) FROM pg_constraint WHERE connamespace = \'public\'::regnamespace AND NOT convalidated;') === '0', 'Restored constraints are not validated');
    return this.integrity(container);
  }
  releaseMigrations() {
    // Backup the configured release even when this checkout contains newer,
    // unapplied migrations. The immutable dashboard image is the release boundary.
    const image = this.c.release.dashboardImage;
    need(/^sha256:[a-f0-9]{64}$/.test(image || ''), 'Immutable dashboard image required for backup migration checks');
    // Read checksums directly from older pinned images too; they need not bundle
    // the current validator to remain usable as a recovery source.
    const inspectMigrations = `const fs = require('node:fs'), path = require('node:path');
      const { createHash } = require('node:crypto');
      console.log(JSON.stringify((${readReleaseMigrations.toString()})('/app/prisma/migrations')));`;
    let expected;
    try {
      expected = JSON.parse(this.docker(['run', '--pull=never', '--rm', '--network', 'none', '--read-only',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', 'node', image, '-e', inspectMigrations]));
    } catch { need(false, 'Cannot read migrations from the configured dashboard image; load the reviewed image locally'); }
    need(Array.isArray(expected) && expected.length > 0 && expected.every(migration =>
      migration && typeof migration.name === 'string' && /^\d{14}_[a-zA-Z0-9_]+$/.test(migration.name) &&
      Array.isArray(migration.checksums) && migration.checksums.length > 0 &&
      migration.checksums.every(checksum => typeof checksum === 'string' && /^[a-f0-9]{64}$/.test(checksum))) &&
      new Set(expected.map(migration => migration.name)).size === expected.length, 'Configured dashboard image has invalid migration history');
    return expected;
  }
  migrationHistory(container, role) {
    const expected = this.releaseMigrations();
    let applied;
    try {
      applied = JSON.parse(this.sql(container, role, `SELECT COALESCE(json_agg(history), '[]'::json) FROM
        (SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
          FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY migration_name) history;`));
    } catch { need(false, 'Cannot read database migration history'); }
    try { validateMigrationHistory(expected, applied); }
    catch (error) { need(false, error instanceof MigrationCheckError
      ? 'Database migration history is incompatible: ' + error.message : 'Invalid database migration history'); }
  }
}
function status(directory) {
  const file = path.join(directory, 'status.json');
  const s = fs.existsSync(file) ? json(file) : { lastResult: 'never-run' };
  const snapshots = (s.successfulSnapshots || []).map(Date.parse).sort((a, b) => a - b);
  const lastDay = snapshots.filter((time, index) => time >= Date.now() - 24 * HOUR || snapshots[index + 1] >= Date.now() - 24 * HOUR);
  const healthy24Hours = s.lastResult === 'success' && lastDay.length >= 49 && lastDay[0] <= Date.now() - 24 * HOUR && Date.now() - lastDay.at(-1) <= 45 * 60000 && lastDay.every((time, index) => !index || time - lastDay[index - 1] <= 45 * 60000);
  return { ...s, healthy24Hours, uploadedSnapshotAgeMinutes: s.lastUploadedSnapshotAt ? Math.floor((Date.now() - Date.parse(s.lastUploadedSnapshotAt)) / 60000) : null,
    stale: !s.lastUploadedSnapshotAt || Date.now() - Date.parse(s.lastUploadedSnapshotAt) > 45 * 60000 };
}
async function notify(config, action, ok) {
  const heartbeat = fs.readFileSync(action === 'verify' ? config.verifyHeartbeatFile : config.backupHeartbeatFile, 'utf8').trim();
  need(/^https:\/\/hc-ping\.com\/[a-f0-9-]+$/.test(heartbeat), 'Invalid Healthchecks ping URL');
  const requests = [{ url: heartbeat + (ok ? '' : '/fail'), options: { method: 'POST' } }];
  if (!ok && config.discordWebhookFile) {
    const hook = fs.readFileSync(config.discordWebhookFile, 'utf8').trim();
    need(/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(hook), 'Invalid Discord webhook URL');
    requests.push({ url: hook, options: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: `Botlog ${config.environment}: database ${action} failed. Inspect private operator logs; recovery target may be exceeded.` }) } });
  }
  const results = await Promise.allSettled(requests.map(async ({ url, options }) => {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' });
    need(response.ok, 'Backup notification failed');
  }));
  need(results.every(result => result.status === 'fulfilled'), 'Backup notification failed');
}
async function main(argv) {
  const [action, file, environment, ...flags] = argv;
  need(['check', 'backup', 'status', 'verify', 'restore'].includes(action) && file && environment, 'Usage: node scripts/database.cjs check|backup|status|verify|restore PRIVATE_CONFIG.json development|production [--backup=ID] [--keep] [--approved-restore]');
  need(flags.every(flag => ['--keep', '--approved-restore', '--approved-source-export', '--compare-quiescent', '--writers-stopped'].includes(flag) || flag.startsWith('--source-env-file=') || (flag.startsWith('--backup=') && ID.test(flag.slice(9)))), 'Unknown database option');
  need(new Set(flags.map(flag => flag.split('=')[0])).size === flags.length, 'Duplicate database option');
  need(!flags.includes('--keep') || action === 'backup', '--keep is only valid for backup');
  need(!flags.some(flag => flag.startsWith('--backup=')) || ['verify', 'restore'].includes(action), '--backup is only valid for verify or restore');
  const config = loadConfig(file, environment);
  const sourceOption = flags.find(flag => flag.startsWith('--source-env-file='));
  need(!sourceOption || ['check', 'backup'].includes(action), 'Source file is only valid for check or backup');
  need(!sourceOption || action !== 'backup' || flags.includes('--approved-source-export'), 'Neon export requires explicit --approved-source-export');
  const source = sourceOption ? sourceFile(sourceOption.slice(18), environment) : undefined;
  need(!flags.includes('--compare-quiescent') || (action === 'check' && source && flags.includes('--writers-stopped')), 'Quiescent comparison requires source check and --writers-stopped acknowledgement');
  if (action === 'status') { console.log(JSON.stringify(status(config.backupDirectory), null, 2)); return; }
  need(action !== 'restore' || flags.includes('--approved-restore'), 'Fresh-volume restore requires --approved-restore; never overwrites live data');
  const op = new Operator(config);
  let result;
  try {
    result = withLock(config.backupDirectory, () => {
      claimDirectory(config.backupDirectory, environment);
      try {
        if (action === 'check') return { ...op.check(source), ...(flags.includes('--compare-quiescent') ? { integrity: op.integrity(undefined, source) } : {}) };
        if (action === 'backup') return op.backup(flags.includes('--keep'), source);
        const selected = flags.find(flag => flag.startsWith('--backup='))?.slice(9);
        const backups = selected ? [] : op.remoteBackups().sort((a, b) => Date.parse(b.snapshotAt) - Date.parse(a.snapshotAt));
        const id = selected || backups[0]?.id;
        need(id, 'No completed remote backup available');
        return op.restore(id, action === 'restore');
      } catch (error) {
        if (action === 'backup') {
          const previous = status(config.backupDirectory);
          atomicJson(path.join(config.backupDirectory, 'status.json'), { ...previous, lastAttemptAt: new Date().toISOString(), lastResult: 'failed' });
        }
        throw error;
      }
    });
  } catch (error) {
    if (['backup', 'verify'].includes(action)) await notify(config, action, false).catch(() => {});
    throw error;
  }
  if (['backup', 'verify'].includes(action)) await notify(config, action, true);
  console.log(JSON.stringify(result, null, 2));
}
module.exports = { Operator, backupId, validateMetadata, verifyArchive, canonicalSchema, archiveOptions, restoreOptions, restoreGrantsSql, retention, withLock, claimDirectory, loadConfig, sourceFile, status, sha256, notify, main };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // Child process errors, OAuth config and PostgreSQL messages may contain secrets.
  console.error('Database operation failed: ' + (error instanceof DatabaseError ? error.message : 'private input or operation error (details suppressed)'));
  process.exitCode = 1;
});
