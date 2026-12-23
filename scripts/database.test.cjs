const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Operator, backupId, retention, validateMetadata, verifyArchive, canonicalSchema, sha256, withLock, claimDirectory, sourceFile, status, notify, loadConfig } = require('./database.cjs');
const { policy } = require('./deployment.cjs');

function scratch(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'botlog-backup-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function metadata(id = backupId(), values = {}) {
  return { format: 1, id, environment: 'development', database: 'botlog_development', major: 15,
    snapshotAt: new Date().toISOString(), archiveBytes: 4, databaseBytes: 1048576, sha256: 'a'.repeat(64), ...values };
}
function config(directory) {
  return { environment: 'development', backupDirectory: directory, archiveEstimateBytes: 1024, minFreeBytes: 1024,
    rcloneRemote: 'crypt:', driveRemote: 'drive:', rcloneConfigFile: 'private', protectedBackups: [],
    release: { database: { image: 'sha256:' + 'a'.repeat(64), major: 15 }, botImage: 'bot', dashboardImage: 'dashboard' } };
}

function operatorConfig(t, environment = 'development') {
  const directory = scratch(t), identity = policy[environment];
  fs.chmodSync(directory, 0o700);
  const write = (name, value) => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, value, { mode: 0o600 });
    return file;
  };
  const passwords = Object.fromEntries(['POSTGRES_PASSWORD', 'OWNER_PASSWORD', 'APP_PASSWORD', 'BACKUP_PASSWORD'].map(key => [key, environment + '-' + key + '-012345678901234567890123456789']));
  const token = Buffer.from(identity.app).toString('base64') + '.synthetic.' + environment;
  const secret = environment + '-api-secret-012345678901234567890123456789';
  const credentialsFile = write('postgres.env', Object.entries(passwords).map(([key, value]) => key + '=' + value).join('\n'));
  const release = {
    botEnvFile: write('bot.env', `DISCORD_TOKEN=${token}\nBOT_API_SECRET=${secret}\nGUILD_ID=${identity.guild}\nGENERAL_CHANNEL_ID=1\nGIVEAWAY_CHANNEL_ID=2\nLAVA_HOST=127.0.0.1\nLAVA_PORT=1\nLAVA_PASS=synthetic\n`),
    dashboardEnvFile: write('dashboard.env', `DATABASE_URL=postgresql://botlog_app:${passwords.APP_PASSWORD}@postgres/botlog_${environment}?sslmode=disable\nNEXTAUTH_SECRET=${environment}-auth\nBOT_API_SECRET=${secret}\nDISCORD_CLIENT_ID=${identity.app}\nDISCORD_CLIENT_SECRET=${environment}-discord\nDISCORD_TOKEN=${token}\nDISCORD_BOT_TOKEN=${token}\nGUILD_ID=${identity.guild}\n`),
    botImage: 'sha256:' + 'a'.repeat(64), dashboardImage: 'sha256:' + 'b'.repeat(64), redisImage: 'sha256:' + 'c'.repeat(64), inviteUrl: 'https://discord.com/',
    database: { mode: 'docker', image: 'sha256:' + 'd'.repeat(64), major: 15, credentialsFile }
  };
  const input = { ...config(directory), environment, minFreeBytes: 1024 ** 3, release,
    rcloneConfigFile: write('rclone.conf', 'synthetic'),
    backupHeartbeatFile: write('backup-heartbeat.txt', 'https://hc-ping.com/1234-abcd'),
    verifyHeartbeatFile: write('verify-heartbeat.txt', 'https://hc-ping.com/5678-abcd') };
  const file = path.join(directory, 'database.json');
  return { directory, input, release, write, load() { fs.writeFileSync(file, JSON.stringify(input), { mode: 0o600 }); return loadConfig(file, environment); } };
}

for (const environment of ['development', 'production']) test(environment + ' backup config needs only its own release and Healthchecks files', t => {
  const f = operatorConfig(t, environment), loaded = f.load();
  assert.equal(loaded.release.database.mode, 'docker');
  assert.equal(loaded.releaseManifest, undefined);
  assert.equal(loaded.discordWebhookFile, undefined);
});

test('single-environment backup config preserves target, role, image and override checks', t => {
  for (const mutate of [
    f => { const file = f.release.dashboardEnvFile; fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('botlog_development?', 'botlog_production?')); },
    f => { const file = f.release.dashboardEnvFile; fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('postgresql://botlog_app:', 'postgresql://postgres:')); },
    f => { f.release.botImage = 'bot:latest'; },
    f => { fs.appendFileSync(f.release.botEnvFile, 'NODE_OPTIONS=unsafe\n'); },
    f => { f.release.database.volume = 'botlog-production_postgres_data'; }
  ]) {
    const f = operatorConfig(t); mutate(f); assert.throws(() => f.load());
  }
});

test('backup config rejects ambiguous release sources and malformed optional webhooks', t => {
  const both = operatorConfig(t);
  both.input.releaseManifest = path.join(both.directory, 'unused.json');
  assert.throws(() => both.load(), /exactly one/);
  delete both.input.releaseManifest; delete both.input.release;
  assert.throws(() => both.load(), /exactly one/);
  const webhook = operatorConfig(t);
  webhook.input.discordWebhookFile = webhook.write('webhook.txt', 'https://example.com/');
  assert.throws(() => webhook.load(), /notification URL/);
});

test('legacy paired manifest remains supported and validates both environments', t => {
  const dev = operatorConfig(t), prod = operatorConfig(t, 'production');
  delete dev.input.release;
  const manifest = { development: dev.release, production: prod.release };
  dev.input.releaseManifest = dev.write('releases.json', JSON.stringify(manifest));
  assert.equal(dev.load().release.database.mode, 'docker');
  manifest.production.botImage = 'bot:latest';
  fs.writeFileSync(dev.input.releaseManifest, JSON.stringify(manifest));
  assert.throws(() => dev.load(), /immutable/);
});
test('backup identifiers and metadata refuse traversal, other environments and corrupt shapes', () => {
  const id = backupId();
  assert.equal(validateMetadata(metadata(id), 'development', id).id, id);
  for (const change of [{ id: '../production' }, { environment: 'production' }, { database: 'botlog_production' }, { sha256: 'bad' }, { archiveBytes: -1 }, { snapshotAt: 'bad' }]) {
    assert.throws(() => validateMetadata(metadata(id, change), 'development', id));
  }
});
test('retention preserves recent snapshots, UTC daily/weekly boundaries and protected points', () => {
  const backups = Array.from({ length: 1000 }, (_, index) => metadata(backupId(), { snapshotAt: new Date(Date.UTC(2026, 11, 1) - index * 30 * 60000).toISOString() }));
  const old = metadata(backupId(), { snapshotAt: '2024-01-01T00:00:00.000Z' });
  backups.push(old);
  const keep = retention(backups, [old.id]);
  assert.ok(backups.slice(0, 48).every(b => keep.has(b.id)));
  assert.ok(keep.has(old.id));
  assert.ok(keep.size <= 48 + 14 + 4 + 1);
  assert.ok(keep.size > 48);
  const latestPerDay = new Map();
  for (const b of backups) if (!latestPerDay.has(b.snapshotAt.slice(0, 10))) latestPerDay.set(b.snapshotAt.slice(0, 10), b.id);
  for (const id of [...latestPerDay.values()].slice(0, 14)) assert.ok(keep.has(id));
  old.keep = true;
  assert.ok(retention(backups).has(old.id));
});
test('locking prevents overlapping operations and releases after failure', t => {
  const directory = scratch(t);
  withLock(directory, () => assert.throws(() => withLock(directory, () => {}), /locked/));
  assert.throws(() => withLock(directory, () => { throw new Error('interruption'); }));
  assert.equal(withLock(directory, () => 42), 42);
});

test('remote inventory batches completion markers and leaves archives untouched', t => {
  const directory = scratch(t), op = new Operator(config(directory)), calls = [];
  const backups = Array.from({ length: 99 }, () => metadata());
  op.rclone = args => {
    calls.push(args);
    if (args[0] === 'lsjson') return JSON.stringify([{ Name: 'development' }]);
    assert.equal(args[0], 'copy');
    assert.equal(args[1], 'crypt:development');
    assert.equal(args[args.indexOf('--include') + 1], '/*/complete.json');
    assert.equal(args[args.indexOf('--max-depth') + 1], '2');
    for (const backup of backups) {
      const folder = path.join(args[2], backup.id);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'complete.json'), JSON.stringify(backup));
    }
    fs.mkdirSync(path.join(args[2], backupId())); // An incomplete backup.
    fs.mkdirSync(path.join(args[2], 'unrelated'));
    fs.writeFileSync(path.join(args[2], 'unrelated', 'complete.json'), 'unrelated');
    return '';
  };
  const result = op.remoteBackups();
  assert.deepEqual(result.map(m => m.id).sort(), backups.map(m => m.id).sort());
  assert.equal(calls.length, 2);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('remote inventory propagates failed transfers and rejects invalid markers', t => {
  for (const failure of ['transfer', 'identity', 'json', 'oversized']) {
    const directory = scratch(t), op = new Operator(config(directory));
    op.rclone = args => {
      if (args[0] === 'lsjson') return JSON.stringify([{ Name: 'development' }]);
      const backup = metadata(), folder = path.join(args[2], backup.id);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'complete.json'), failure === 'json' ? '{partial' :
        JSON.stringify({ ...backup, environment: 'production' }));
      if (failure === 'oversized') fs.truncateSync(path.join(folder, 'complete.json'), 16 * 1024 * 1024 + 1);
      if (failure === 'transfer') throw new Error('transport unavailable');
      return '';
    };
    const expected = { transfer: /transport/, identity: /identity/, json: SyntaxError, oversized: /size limit/ };
    assert.throws(() => op.remoteBackups(), expected[failure]);
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});

test('remote inventory returns empty only when the environment is absent', t => {
  const directory = scratch(t), op = new Operator(config(directory));
  let calls = 0;
  op.rclone = () => { calls++; return JSON.stringify([{ Name: 'production' }]); };
  assert.deepEqual(op.remoteBackups(), []);
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(directory), []);
});
test('archive verification catches corruption and status distinguishes attempt from snapshot', t => {
  const directory = scratch(t), file = path.join(directory, 'database.dump');
  fs.writeFileSync(file, 'data');
  const m = metadata(undefined, { sha256: sha256(file) });
  verifyArchive(file, m);
  fs.writeFileSync(file, 'evil');
  assert.throws(() => verifyArchive(file, m), /checksum/);
  assert.equal(status(directory).stale, true);
  const snapshot = new Date(Date.now() - 46 * 60000).toISOString();
  fs.writeFileSync(path.join(directory, 'status.json'), JSON.stringify({ lastUploadedSnapshotAt: snapshot, lastAttemptAt: new Date().toISOString(), lastResult: 'failed' }));
  const s = status(directory);
  assert.equal(s.stale, true); assert.equal(s.uploadedSnapshotAgeMinutes, 46);
});
test('backup migration checks use the pinned deployed image instead of unreleased checkout migrations', t => {
  const c = config(scratch(t)); c.release.dashboardImage = 'sha256:' + 'e'.repeat(64);
  const op = new Operator(c); let command;
  op.docker = args => { command = args; return JSON.stringify([{ name: '20251111132000_init', checksums: ['a'.repeat(64)] }]); };
  op.sql = () => JSON.stringify([{ migration_name: '20251111132000_init', checksum: 'a'.repeat(64), finished: true }]);
  op.migrationHistory('reviewed-container', 'botlog_backup');
  assert.equal(command[command.indexOf('--network') + 1], 'none');
  assert.ok(command.includes('--pull=never') && command.includes('--read-only'));
  assert.equal(command[command.indexOf('--entrypoint') + 2], c.release.dashboardImage);
  assert.ok(!command.includes('--env-file') && !command.includes('--mount'));
});

test('backup migration checks fail closed for missing or invalid release-image metadata', t => {
  const c = config(scratch(t)); c.release.dashboardImage = 'sha256:' + 'e'.repeat(64);
  for (const response of ['not-json', '[]', '["../invalid"]', '["20251111132000_init","20251111132000_init"]']) {
    const op = new Operator(c); op.docker = () => response;
    op.sql = () => assert.fail('Do not query the database after invalid image metadata');
    assert.throws(() => op.migrationHistory('reviewed-container', 'botlog_backup'), /migrations|migration history/);
  }
  const unavailable = new Operator(c); unavailable.docker = () => { throw Error('private diagnostics'); };
  assert.throws(() => unavailable.migrationHistory('reviewed-container', 'botlog_backup'), /load the reviewed image locally/);
});

test('backup migration checks still reject missing release migrations and unfinished history', t => {
  const c = config(scratch(t)); c.release.dashboardImage = 'sha256:' + 'e'.repeat(64);
  for (const [applied, error] of [[[], /pending/], [[{ migration_name: '20251111132000_init', checksum: 'a'.repeat(64), finished: false }], /unfinished/],
    [[{ migration_name: '20251111132000_init', checksum: 'b'.repeat(64), finished: true }], /checksum/],
    [[{ migration_name: '20251111132000_init', checksum: 'a'.repeat(64), finished: true }, { migration_name: 'future', finished: true }], /unexpected/]]) {
    const op = new Operator(c); op.docker = () => JSON.stringify([{ name: '20251111132000_init', checksums: ['a'.repeat(64)] }]);
    op.sql = () => JSON.stringify(applied);
    assert.throws(() => op.migrationHistory('reviewed-container', 'botlog_backup'), error);
  }
});

test('child errors suppress secrets and enforce bounded execution', t => {
  let args;
  const op = new Operator(config(scratch(t)), { spawn: (...input) => { args = input; return { status: 1, stderr: 'password=secret' }; } });
  assert.throws(() => op.run('docker', ['version']), error => !error.message.includes('secret'));
  assert.ok(args[2].timeout <= 300000);
  op.deadline = 0;
  assert.throws(() => op.run('docker', []), /deadline/);
});
class FakeBackup extends Operator {
  constructor(c, failAt) { super(c); this.calls = []; this.failAt = failAt; }
  check() { return { databaseBytes: 1048576 }; }
  container() { return 'synthetic'; }
  sql() { return '15.10'; }
  docker() { return 'TABLE DATA public _prisma_migrations'; }
  pg(container, role, program, args, options) {
    assert.equal(role, 'botlog_backup');
    if (program === 'pg_dump') {
      fs.writeSync(options.stdio[1], 'synthetic archive');
      if (this.failAt === 'dump') throw new Error('interrupted');
    }
    return 'TABLE DATA public _prisma_migrations';
  }
  rclone(args) {
    this.calls.push(args);
    if (args[0] === this.failAt) throw new Error('upload failed');
    return '';
  }
  prune() { this.calls.push(['prune']); }
}
test('successful backup verifies upload before completion, then retention', t => {
  const op = new FakeBackup(config(scratch(t)));
  const result = op.backup(true);
  assert.equal(status(op.c.backupDirectory).lastBackupId, result.id);
  assert.deepEqual(op.calls.map(c => c[0]), ['copy', 'cryptcheck', 'copyto', 'cryptcheck', 'prune']);
  const m = JSON.parse(fs.readFileSync(path.join(op.c.backupDirectory, result.id, 'complete.json')));
  assert.equal(m.keep, true);
  verifyArchive(path.join(op.c.backupDirectory, result.id, 'database.dump'), m);
});
for (const stage of ['dump', 'copy', 'cryptcheck']) test(`${stage} failure never publishes completion or prunes`, t => {
  const op = new FakeBackup(config(scratch(t)), stage);
  assert.throws(() => op.backup());
  assert.ok(!op.calls.some(c => ['copyto', 'prune'].includes(c[0])));
  assert.equal(status(op.c.backupDirectory).lastResult, 'never-run');
});
test('transport refuses unencrypted destinations, shared client and insufficient quota', t => {
  const op = new Operator(config(scratch(t)));
  const remotes = { crypt: { type: 'crypt', remote: 'drive:botlog-backups', filename_encryption: 'standard', password: 'encrypted' }, drive: { type: 'drive', scope: 'drive.file', client_id: 'personal', client_secret: 'personal' } };
  op.remoteBackups = () => [];
  let free = 1024 * 100;
  op.rclone = args => JSON.stringify(args[0] === 'config' ? remotes : { free });
  assert.ok(op.transportCheck() > 0);
  free = 10;
  assert.throws(() => op.transportCheck(), /quota/);
  free = 1024 * 100; remotes.crypt.type = 'drive';
  assert.throws(() => op.transportCheck(), /encrypted/);
  remotes.crypt.type = 'crypt'; delete remotes.drive.client_id;
  assert.throws(() => op.transportCheck(), /personal OAuth/);
});
test('download rejects corrupt remote archive before any restore target is created', t => {
  const directory = scratch(t), op = new Operator(config(directory)), id = backupId();
  const m = metadata(id);
  op.rclone = () => {
    fs.writeFileSync(path.join(directory, 'database.dump'), 'evil');
    for (const file of ['manifest.json', 'complete.json']) fs.writeFileSync(path.join(directory, file), JSON.stringify(m));
  };
  assert.throws(() => op.download(id, directory), /checksum/);
});
test('backup directories cannot be reused by the other environment', t => {
  const directory = scratch(t);
  claimDirectory(directory, 'development');
  claimDirectory(directory, 'development');
  assert.throws(() => claimDirectory(directory, 'production'), /another environment/);
});
test('Neon export requires exact direct endpoint, TLS and allowed source fields', t => {
  const file = path.join(scratch(t), 'source.env');
  const endpoint = require('./deployment.cjs').policy.development.endpoint;
  const valid = `PGHOST=${endpoint}.ap-southeast-1.aws.neon.tech\nPGDATABASE=neondb\nPGUSER=neondb_owner\nPGPASSWORD=synthetic\nPGPORT=5432\nPGSSLMODE=require\n`;
  fs.writeFileSync(file, valid, { mode: 0o600 });
  assert.equal(sourceFile(file, 'development'), fs.realpathSync(file));
  for (const contents of [valid.replace(endpoint, endpoint + '-pooler'), valid.replace('require', 'disable'), valid + 'PGOPTIONS=unsafe\n']) {
    fs.writeFileSync(file, contents);
    assert.throws(() => sourceFile(file, 'development'));
  }
});
test('24-hour history metric requires a full run with bounded gaps and a current successful backup', t => {
  const directory = scratch(t), file = path.join(directory, 'status.json');
  const now = Date.now();
  const successfulSnapshots = Array.from({ length: 50 }, (_, index) => new Date(now - (49 - index) * 30 * 60000).toISOString());
  const s = { successfulSnapshots, lastResult: 'success', lastUploadedSnapshotAt: successfulSnapshots.at(-1) };
  fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(status(directory).healthy24Hours, true);
  s.successfulSnapshots.splice(20, 1);
  fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(status(directory).healthy24Hours, false);
});
test('schema comparison ignores dump random keys and patch versions, not actual schema changes', () => {
  const a = '-- Dumped from database version 15.10\n\\restrict secret\nCREATE TABLE t (id int);\n\\unrestrict secret\n';
  const b = '-- Dumped from database version 15.17\n\\restrict different\nCREATE TABLE t (id int);\n\\unrestrict different\n';
  assert.equal(canonicalSchema(a), canonicalSchema(b));
  assert.equal(canonicalSchema(a.trim()), canonicalSchema(b));
  assert.notEqual(canonicalSchema(a), canonicalSchema(b.replace('id int', 'id text')));
});
test('failure alerts are sanitized; only a successful operation emits success heartbeat', async t => {
  const directory = scratch(t), c = config(directory);
  for (const key of ['backupHeartbeatFile', 'verifyHeartbeatFile', 'discordWebhookFile']) {
    c[key] = path.join(directory, key);
    fs.writeFileSync(c[key], key === 'discordWebhookFile' ? 'https://discord.com/api/webhooks/123/synthetic' : 'https://hc-ping.com/1234-abcd');
  }
  const calls = [], original = global.fetch;
  global.fetch = async (url, options) => { calls.push({ url, options }); return { ok: true }; };
  t.after(() => { global.fetch = original; });
  await notify(c, 'backup', false);
  assert.equal(calls.length, 2); assert.ok(calls[0].url.endsWith('/fail'));
  const content = JSON.parse(calls[1].options.body).content;
  assert.ok(content.includes('development')); assert.ok(!content.includes('postgresql://'));
  calls.length = 0;
  await notify(c, 'verify', true);
  assert.equal(calls.length, 1); assert.ok(!calls[0].url.endsWith('/fail'));
  global.fetch = async () => ({ ok: false });
  await assert.rejects(notify(c, 'backup', true), /notification failed/);
});

test('Healthchecks-only configuration signals failures and recovery without a direct webhook', async t => {
  const c = config(scratch(t));
  for (const key of ['backupHeartbeatFile', 'verifyHeartbeatFile']) {
    c[key] = path.join(c.backupDirectory, key);
    fs.writeFileSync(c[key], 'https://hc-ping.com/1234-abcd');
  }
  const calls = [], original = global.fetch;
  global.fetch = async (url, options) => { calls.push({ url, options }); return { ok: true }; };
  t.after(() => { global.fetch = original; });
  await notify(c, 'backup', false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://hc-ping.com/1234-abcd/fail');
  calls.length = 0;
  await notify(c, 'backup', true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://hc-ping.com/1234-abcd');
});
test('failed restore cleans only its new isolated labeled resources', t => {
  const op = new Operator(config(scratch(t))), calls = [];
  let label;
  op.disk = () => {};
  op.download = (id, directory) => { fs.writeFileSync(path.join(directory, 'database.dump'), 'data'); return metadata(id); };
  op.docker = args => {
    calls.push(args);
    if (args[0] === 'image') return JSON.stringify([{ Id: op.c.release.database.image, Config: { Env: ['PG_MAJOR=15'] } }]);
    if (args[0] === 'volume' && args[1] === 'create') label = args[3].slice('botlog.restore='.length);
    if (args[0] === 'volume' && args[1] === 'inspect') return JSON.stringify([{ Labels: { 'botlog.restore': label } }]);
    if (args[0] === 'create') return 'a'.repeat(64);
    if (args[0] === 'run') return '1000000000';
    return '';
  };
  op.pg = () => { throw new Error('restore rejected'); };
  assert.throws(() => op.restore(backupId(), true), /restore rejected/);
  const create = calls.find(args => args[0] === 'create');
  assert.equal(create[create.indexOf('--network') + 1], 'none');
  assert.ok(calls.some(args => args[0] === 'stop' && args.at(-1) === 'a'.repeat(64)));
  assert.ok(calls.some(args => args[0] === 'volume' && args[1] === 'rm' && args[2].startsWith('botlog-development_postgres_restore_')));
});
