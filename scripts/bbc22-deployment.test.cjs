// New deployment safety boundary only; BBC-21's passing suite is reused.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { raw, validatePair, composeArgs, composeEnv, policy } = require('./deployment.cjs');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc22-fixtures-'));
function fixture() {
  const releases = {}, files = {};
  for (const [name, p] of Object.entries(policy)) {
    const botEnvFile = path.join(directory, name + '-bot.env'), dashboardEnvFile = path.join(directory, name + '-dashboard.env');
    fs.writeFileSync(botEnvFile, '', { flag: 'a' }); fs.writeFileSync(dashboardEnvFile, '', { flag: 'a' });
    const token = Buffer.from(p.app).toString('base64') + '.synthetic.' + name;
    files[botEnvFile] = `DISCORD_TOKEN=${token}\nGUILD_ID=${p.guild}\nGENERAL_CHANNEL_ID=1\nGIVEAWAY_CHANNEL_ID=2\nLAVA_HOST=127.0.0.1\nLAVA_PORT=1\nLAVA_PASS=synthetic\n`;
    files[dashboardEnvFile] = `DATABASE_URL=postgresql://neondb_owner:${name}-synthetic@${p.endpoint}-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require\nNEXTAUTH_SECRET=${name}\nDISCORD_CLIENT_ID=${p.app}\nDISCORD_CLIENT_SECRET=${name}\nDISCORD_TOKEN=${token}\nDISCORD_BOT_TOKEN=${token}\n`;
    files[botEnvFile] += `BOT_API_SECRET=${name}-synthetic-secret-012345678901234567890\n`;
    files[dashboardEnvFile] += `BOT_API_SECRET=${name}-synthetic-secret-012345678901234567890\nGUILD_ID=${p.guild}\n`;
    releases[name] = { botEnvFile, dashboardEnvFile, botImage: 'sha256:' + 'a'.repeat(64), dashboardImage: 'sha256:' + 'b'.repeat(64), redisImage: 'sha256:' + 'c'.repeat(64), inviteUrl: 'https://discord.com/' };
  }
  return { releases, files, check() { return validatePair(releases, file => files[file]); } };
}
test('reviewed pair passes; raw dollar/quote secrets stay literal', () => {
  fixture().check(); assert.equal(raw('KEY=literal$with"quote')['KEY'], 'literal$with"quote');
});

test('live alerts may use a dev-channel webhook without changing the live Discord identity', () => {
  const f = fixture(), file = f.releases.production.botEnvFile;
  f.files[file] += 'OPERATOR_ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/123/synthetic\nOPERATOR_ALERT_CHANNEL_ID=623456789012345678\n';
  f.check();
  assert.equal(raw(f.files[file]).GUILD_ID, policy.production.guild);
});

test('alert routing accepts blank defaults and rejects incomplete or malformed destinations', () => {
  const f = fixture(), file = f.releases.production.botEnvFile;
  f.files[file] += 'OPERATOR_ALERT_WEBHOOK_URL=\nOPERATOR_ALERT_CHANNEL_ID=\n';
  f.check();
  for (const route of [
    'OPERATOR_ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/123/synthetic\n',
    'OPERATOR_ALERT_CHANNEL_ID=623456789012345678\n',
    'OPERATOR_ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/123/synthetic\nOPERATOR_ALERT_CHANNEL_ID=invalid\n',
    'OPERATOR_ALERT_WEBHOOK_URL=https://untrusted.invalid/webhook\nOPERATOR_ALERT_CHANNEL_ID=623456789012345678\n',
  ]) {
    const invalid = fixture();
    invalid.files[invalid.releases.production.botEnvFile] += route;
    assert.throws(() => invalid.check(), /set OPERATOR_ALERT_WEBHOOK_URL/);
  }
});

test('the optional dashboard query-log setting matches the runtime template and rejects invalid values', () => {
  for (const value of ['false', 'true']) {
    const f = fixture();
    f.files[f.releases.development.dashboardEnvFile] += 'PRISMA_QUERY_LOG=' + value + '\n';
    f.check();
  }
  const f = fixture();
  f.files[f.releases.development.dashboardEnvFile] += 'PRISMA_QUERY_LOG=typo\n';
  assert.throws(() => f.check(), /PRISMA_QUERY_LOG must be true or false/);
  const bot = fixture();
  bot.files[bot.releases.development.botEnvFile] += 'PRISMA_QUERY_LOG=false\n';
  assert.throws(() => bot.check(), /unexpected runtime key/);
});
test('internal bot authentication requires matching strong secrets and the same server', () => {
  for (const replacement of ['', 'short', 'different-strong-secret-01234567890123456789']) {
    const f = fixture(), file = f.releases.development.dashboardEnvFile;
    f.files[file] = f.files[file].replace(/^BOT_API_SECRET=.*$/m, 'BOT_API_SECRET=' + replacement);
    assert.throws(() => f.check(), /same bot API secret/);
  }
  const f = fixture(), release = f.releases.development;
  for (const file of [release.botEnvFile, release.dashboardEnvFile]) f.files[file] = f.files[file].replace(/^BOT_API_SECRET=.*$/m, 'BOT_API_SECRET=short');
  assert.throws(() => f.check(), /same bot API secret/);
  const other = fixture(), file = other.releases.development.dashboardEnvFile;
  other.files[file] = other.files[file].replace(/^GUILD_ID=.*$/m, 'GUILD_ID=999999999999999999');
  assert.throws(() => other.check(), /economy server must match/);
});
for (const key of ['DISCORD_TOKEN', 'NEXTAUTH_SECRET', 'DATABASE_URL']) test('missing ' + key + ' refuses', () => {
  const f = fixture(), file = f.releases.development.dashboardEnvFile;
  f.files[file] = f.files[file].replace(new RegExp('^' + key + '=.*\\n', 'm'), ''); assert.throws(() => f.check(), /missing/);
});
for (const key of ['NEXTAUTH_SECRET', 'DISCORD_CLIENT_SECRET']) test('shared ' + key + ' refuses', () => {
  const f = fixture(), file = f.releases.development.dashboardEnvFile;
  f.files[file] = f.files[file].replace(new RegExp('^' + key + '=.*$', 'm'), key + '=production'); assert.throws(() => f.check(), /Shared/);
});
for (const key of ['SHADOW_DB_URL', 'NODE_OPTIONS', 'API_INTERNAL_URL', 'REDIS_HOST']) test('unexpected override ' + key + ' refuses', () => {
  const f = fixture(); f.files[f.releases.development.botEnvFile] += key + '=unsafe\n'; assert.throws(() => f.check(), /unexpected runtime key/);
});
test('production DB used for development refuses even with different password', () => {
  const f = fixture(), file = f.releases.development.dashboardEnvFile;
  f.files[file] = f.files[file].replace(policy.development.endpoint, policy.production.endpoint); assert.throws(() => f.check(), /database outside/);
});
test('same endpoint with alternate database or PostgreSQL query override refuses', () => {
  for (const replacement of ['/other?sslmode=require', '/neondb?sslmode=require&host=unsafe']) {
    const f = fixture(), file = f.releases.development.dashboardEnvFile;
    f.files[file] = f.files[file].replace('/neondb?sslmode=require', replacement); assert.throws(() => f.check());
  }
});
test('accepts required Neon channel binding and rejects weaker values', () => {
  const f = fixture(), file = f.releases.development.dashboardEnvFile;
  f.files[file] = f.files[file].replace('sslmode=require', 'sslmode=require&channel_binding=require');
  f.check();
  f.files[file] = f.files[file].replace('channel_binding=require', 'channel_binding=disable');
  assert.throws(() => f.check(), /unexpected channel binding/);
});
test('shared database password refuses across separate endpoints', () => {
  const f = fixture(), file = f.releases.development.dashboardEnvFile;
  f.files[file] = f.files[file].replace('development-synthetic', 'production-synthetic'); assert.throws(() => f.check(), /shared database password/);
});
test('swapped identity/token or shared runtime path refuses', () => {
  for (const mutate of [f => { f.releases.development.botEnvFile = f.releases.production.botEnvFile; }, f => {
    const file = f.releases.development.botEnvFile; f.files[file] = f.files[file].replace(policy.development.guild, policy.production.guild);
  }, f => { const file = f.releases.development.botEnvFile; f.files[file] = f.files[file].replace(/DISCORD_TOKEN=.*/, 'DISCORD_TOKEN=invalid'); }]) {
    const f = fixture(); mutate(f); assert.throws(() => f.check());
  }
});
test('mutable tag, duplicate env assignment and wrong invite refuse', () => {
  const f = fixture(); f.releases.development.botImage = 'botlog:latest'; assert.throws(() => f.check(), /immutable/);
  assert.throws(() => raw('KEY=a\nKEY=b'), /duplicate/);
  const g = fixture(); g.releases.development.inviteUrl = 'https://discord.com/oauth2/authorize?client_id=' + policy.production.app; assert.throws(() => g.check(), /invite identity/);
});
test('explicit Compose inputs ignore ambient project/port/env overrides', () => {
  const f = fixture(); process.env.COMPOSE_PROJECT_NAME = 'production'; process.env.DASHBOARD_PORT = '9999'; process.env.DOCKER_HOST = 'tcp://untrusted:2375';
  try {
    const env = composeEnv(f.releases.development, 'development'); assert.equal(env.DASHBOARD_PORT, '3001'); assert.equal(env.COMPOSE_PROJECT_NAME, undefined); assert.equal(env.DOCKER_HOST, undefined);
    assert.ok(composeArgs('development').includes('botlog-development')); assert.ok(composeArgs('production').includes('botlog-production')); assert.throws(() => composeArgs('other')); assert.throws(() => composeArgs('constructor'));
  } finally { delete process.env.COMPOSE_PROJECT_NAME; delete process.env.DASHBOARD_PORT; delete process.env.DOCKER_HOST; }
});

function dockerFixture() {
  const f = fixture();
  for (const name of ['development', 'production']) {
    const credentialsFile = path.join(directory, name + '-postgres.env');
    fs.writeFileSync(credentialsFile, '', { mode: 0o600 });
    const passwords = { POSTGRES_PASSWORD: name + '-bootstrap-' + 'a'.repeat(32), OWNER_PASSWORD: name + '-owner-' + 'b'.repeat(32), APP_PASSWORD: name + '-app-$literal"-' + 'c'.repeat(32), BACKUP_PASSWORD: name + '-backup-' + 'd'.repeat(32) };
    f.files[credentialsFile] = Object.entries(passwords).map(([key, value]) => key + '=' + value).join('\n');
    f.releases[name].database = { mode: 'docker', image: 'sha256:' + 'd'.repeat(64), major: 15, credentialsFile };
    const file = f.releases[name].dashboardEnvFile;
    f.files[file] = f.files[file].replace(/^DATABASE_URL=.*$/m, 'DATABASE_URL=postgresql://botlog_app:' + encodeURIComponent(passwords.APP_PASSWORD) + '@postgres/botlog_' + name + '?sslmode=disable');
  }
  return f;
}
test('Docker release validates exact local identity and literal passwords', () => {
  const f = dockerFixture();
  f.check();
  const release = f.releases.development;
  assert.ok(composeArgs('development', release).some(arg => arg.endsWith('postgres.compose.yml')));
  assert.equal(composeEnv(release, 'development').POSTGRES_DATABASE, 'botlog_development');
  assert.equal(composeEnv(release, 'development').POSTGRES_VOLUME_NAME, 'botlog-development_postgres_data');
});
test('Docker database rejects cross-environment targets, roles, credentials and URL overrides', () => {
  for (const [before, after] of [['@postgres/', '@evil/'], ['botlog_development?', 'botlog_production?'], ['botlog_app:', 'postgres:'], ['sslmode=disable', 'sslmode=disable&host=evil'], ['sslmode=disable', 'sslmode=require']]) {
    const f = dockerFixture(), file = f.releases.development.dashboardEnvFile;
    f.files[file] = f.files[file].replace(before, after);
    assert.throws(() => f.check());
  }
  const f = dockerFixture();
  f.releases.development.database.volume = 'botlog-production_postgres_restore_123';
  assert.throws(() => f.check(), /Cross-environment/);
});
test('Docker release rejects mutable images, shared credentials and unknown fields', () => {
  for (const mutate of [f => { f.releases.development.database.image = 'postgres:latest'; }, f => {
    f.releases.development.database.credentialsFile = f.releases.production.database.credentialsFile;
  }, f => { f.releases.development.database.extra = true; }, f => {
    const dev = f.releases.development.database.credentialsFile, prod = f.releases.production.database.credentialsFile;
    f.files[dev] = f.files[dev].replace(/^BACKUP_PASSWORD=.*$/m, f.files[prod].match(/^BACKUP_PASSWORD=.*$/m)[0]);
  }]) {
    const f = dockerFixture(); mutate(f); assert.throws(() => f.check());
  }
});
