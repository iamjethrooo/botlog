// Synthetic Docker-only rehearsal. No release manifest, application env or network.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { Operator, sha256, restoreGrantsSql } = require('./database.cjs');
const { policy, validatePair, composeArgs, composeEnv, verifyConfig } = require('./deployment.cjs');
const root = path.resolve(__dirname, '..');

function main() {
  const base = process.argv[2];
  assert.match(base || '', /^postgres@sha256:[a-f0-9]{64}$/, 'Supply an already-local reviewed PostgreSQL 15 base digest');
  const suffix = crypto.randomBytes(6).toString('hex');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'botlog-docker-recovery-'));
  const credentialsFile = path.join(temporary, 'postgres.env');
  fs.writeFileSync(credentialsFile, ['POSTGRES_PASSWORD', 'OWNER_PASSWORD', 'APP_PASSWORD', 'BACKUP_PASSWORD'].map(key => key + '=' + '$literal"single\'-' + crypto.randomBytes(32).toString('hex')).join('\n'), { mode: 0o600 });
  const tag = 'botlog-postgres-rehearsal:' + suffix;
  const sourceVolume = 'botlog-rehearsal-' + suffix;
  const c = { environment: 'development', backupDirectory: temporary, minFreeBytes: 1024 ** 3, archiveEstimateBytes: 1024 ** 2,
    release: { database: { image: '', major: 15, credentialsFile } } };
  const op = new Operator(c);
  let source, image, volumeCreated = false;
  try {
    op.docker(['build', '--pull=false', '--network', 'none', '-f', path.join(root, 'docker/postgres.Dockerfile'), '--build-arg', 'POSTGRES_BASE=' + base, '-t', tag, root]);
    image = op.docker(['image', 'inspect', tag, '--format', '{{.Id}}']);
    c.release.database.image = image;
    const releases = {};
    for (const environment of ['development', 'production']) {
      const token = Buffer.from(policy[environment].app).toString('base64') + '.synthetic.' + environment;
      const botEnvFile = path.join(temporary, environment + '-bot.env');
      const dashboardEnvFile = path.join(temporary, environment + '-dashboard.env');
      const pgFile = path.join(temporary, environment + '-postgres.env');
      const passwords = Object.fromEntries(['POSTGRES_PASSWORD', 'OWNER_PASSWORD', 'APP_PASSWORD', 'BACKUP_PASSWORD'].map(key => [key, crypto.randomBytes(32).toString('hex')]));
      fs.writeFileSync(pgFile, Object.entries(passwords).map(([key, value]) => key + '=' + value).join('\n'), { mode: 0o600 });
      const secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(botEnvFile, `DISCORD_TOKEN=${token}\nBOT_API_SECRET=${secret}\nGUILD_ID=${policy[environment].guild}\nGENERAL_CHANNEL_ID=1\nGIVEAWAY_CHANNEL_ID=2\nLAVA_HOST=127.0.0.1\nLAVA_PORT=1\nLAVA_PASS=synthetic\n`, { mode: 0o600 });
      fs.writeFileSync(dashboardEnvFile, `DATABASE_URL=postgresql://botlog_app:${passwords.APP_PASSWORD}@postgres/botlog_${environment}?sslmode=disable\nNEXTAUTH_SECRET=${environment}\nBOT_API_SECRET=${secret}\nDISCORD_CLIENT_ID=${policy[environment].app}\nDISCORD_CLIENT_SECRET=${environment}\nDISCORD_TOKEN=${token}\nDISCORD_BOT_TOKEN=${token}\nGUILD_ID=${policy[environment].guild}\n`, { mode: 0o600 });
      releases[environment] = { botEnvFile, dashboardEnvFile, botImage: 'sha256:' + 'a'.repeat(64), dashboardImage: 'sha256:' + 'b'.repeat(64), redisImage: 'sha256:' + 'c'.repeat(64), inviteUrl: 'https://discord.com/', database: { mode: 'docker', image, major: 15, credentialsFile: pgFile } };
    }
    validatePair(releases);
    for (const environment of ['development', 'production']) {
      const rendered = JSON.parse(op.docker([...composeArgs(environment, releases[environment]), 'config', '--format', 'json'], { env: composeEnv(releases[environment], environment) }));
      verifyConfig(rendered, releases[environment], environment);
      rendered.services.postgres.ports = [{ target: 5432, published: '5432' }];
      assert.throws(() => verifyConfig(rendered, releases[environment], environment), /published port/);
    }
    op.docker(['volume', 'create', '--label', 'botlog.rehearsal=' + suffix, sourceVolume]);
    volumeCreated = true;
    source = op.docker(['run', '-d', '--network', 'none', '--name', 'botlog-source-' + suffix, '--label', 'botlog.rehearsal=' + suffix,
      '--memory', '1g', '--cpus', '1', '--env-file', credentialsFile, '--env', 'POSTGRES_DB=botlog_development', '--env', 'PGDATA=/var/lib/postgresql/15/docker',
      '--mount', `type=volume,source=${sourceVolume},target=/var/lib/postgresql`, image]);
    op.docker(['exec', source, 'sh', '-c', 'export PGPASSWORD="$OWNER_PASSWORD"; i=0; until psql -w -h 127.0.0.1 -U botlog_owner -d "$POSTGRES_DB" -c "SELECT 1" >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 60 ] || exit 1; sleep 1; done']);
    // Reproduce provider archives that explicitly CREATE SCHEMA public.
    op.sql(source, 'botlog_owner', 'DROP SCHEMA public; CREATE SCHEMA public;');
    op.sql(source, 'botlog_owner', restoreGrantsSql);
    op.sql(source, 'botlog_owner', 'CREATE TABLE "_prisma_migrations" (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0);');
    const migrations = fs.readdirSync(path.join(root, 'prisma/migrations'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
    // This offline fixture uses fabricated application image IDs, like its transport adapter.
    op.releaseMigrations = () => require('../docker/migration-history.cjs').readReleaseMigrations();
    for (const name of migrations) {
      const file = path.join(root, 'prisma/migrations', name, 'migration.sql');
      if (!fs.existsSync(file)) continue;
      op.sql(source, 'botlog_owner', fs.readFileSync(file, 'utf8'));
      op.sql(source, 'botlog_owner', `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ('${crypto.randomUUID()}', '${sha256(file)}', '${name}', now(), 1);`);
    }
    op.sql(source, 'botlog_owner', 'CREATE TABLE backup_privilege_probe (id serial PRIMARY KEY, value text);');
    op.sql(source, 'botlog_app', "INSERT INTO backup_privilege_probe(value) VALUES ('synthetic');");
    assert.equal(op.sql(source, 'botlog_backup', 'SELECT value FROM backup_privilege_probe;'), 'synthetic');
    assert.throws(() => op.sql(source, 'botlog_backup', "UPDATE backup_privilege_probe SET value='forbidden';"));
    assert.throws(() => op.sql(source, 'botlog_app', 'CREATE TABLE forbidden (id int);'));
    op.sql(source, 'botlog_owner', 'DROP TABLE backup_privilege_probe;');
    op.sql(source, 'botlog_app', `INSERT INTO "User" (id, "discordId", cash) VALUES ('synthetic-user', 'synthetic-discord', 250);
INSERT INTO "Guild" (id, name, "ownerId") VALUES ('synthetic-guild', 'Synthetic', 'synthetic-discord');
INSERT INTO "Item" (name, "buyPrice", stock) VALUES ('Synthetic item', 20, 10);
INSERT INTO "Inventory" ("userId", "itemId", amount) VALUES ('synthetic-discord', 1, 3);`);
    const sourceIntegrity = op.validateRestored(source);
    const validateRestored = op.validateRestored.bind(op);
    op.validateRestored = container => {
      const integrity = validateRestored(container);
      // Restoring a recreated public schema must also restore future-object grants.
      op.sql(container, 'botlog_owner', 'CREATE TABLE restore_privilege_probe (id serial PRIMARY KEY, value text);');
      op.sql(container, 'botlog_app', "INSERT INTO restore_privilege_probe(value) VALUES ('synthetic');");
      assert.equal(op.sql(container, 'botlog_backup', 'SELECT value FROM restore_privilege_probe;'), 'synthetic');
      op.sql(container, 'botlog_owner', 'DROP TABLE restore_privilege_probe;');
      return integrity;
    };
    // A filesystem adapter exercises the production backup/download/restore flow.
    // Encryption/OAuth/quota still require real Google Drive operator acceptance.
    const mirror = path.join(temporary, 'offline-transport');
    fs.mkdirSync(mirror);
    c.rcloneRemote = 'offline:'; c.protectedBackups = [];
    c.release.botImage = releases.development.botImage;
    c.release.dashboardImage = releases.development.dashboardImage;
    op.check = () => ({ status: 'synthetic offline fixture', databaseBytes: Number(op.sql(source, 'botlog_backup', 'SELECT pg_database_size(current_database());')) });
    op.container = () => source;
    const local = input => input.startsWith('offline:') ? path.join(mirror, input.slice(8)) : input;
    op.rclone = args => {
      const [command, from, to] = args;
      if (command === 'copy') { fs.cpSync(local(from), local(to), { recursive: true }); return ''; }
      if (command === 'copyto') { fs.copyFileSync(local(from), local(to)); return ''; }
      if (command === 'cryptcheck') {
        for (const name of fs.readdirSync(local(from))) assert.equal(sha256(path.join(local(from), name)), sha256(path.join(local(to), name)));
        return '';
      }
      if (command === 'lsjson') return JSON.stringify(fs.readdirSync(local(from), { withFileTypes: true }).filter(entry => args.includes('--dirs-only') ? entry.isDirectory() : entry.isFile()).map(entry => ({ Name: entry.name })));
      if (command === 'cat') return fs.readFileSync(local(from), 'utf8');
      throw new Error('Unexpected offline transport operation');
    };
    const backup = op.backup(true);
    const restored = op.restore(backup.id, false);
    assert.deepEqual(restored.integrity, sourceIntegrity, 'All table row hashes and sequence values must match');
    console.log(JSON.stringify({ ...restored, archiveBytes: backup.archiveBytes, backupDurationMs: backup.durationMs, sourceAndRestoredDataMatch: true, roleIsolation: true, composeIsolation: true, transport: 'offline adapter; Google Drive not contacted' }, null, 2));
  } finally {
    if (source) { op.docker(['stop', '--time', '30', source]); op.docker(['rm', '-v', source]); }
    if (volumeCreated) {
      const inspected = JSON.parse(op.docker(['volume', 'inspect', sourceVolume]))[0];
      assert.equal(inspected.Labels['botlog.rehearsal'], suffix);
      op.docker(['volume', 'rm', sourceVolume]);
    }
    if (image) op.docker(['image', 'rm', tag]);
    assert.equal(path.dirname(fs.realpathSync(temporary)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(temporary, { recursive: true });
  }
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
