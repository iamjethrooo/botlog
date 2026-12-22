// BBC-22 operator boundary. No implicit checkout .env, build, pull or migration.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const { databaseName, validateDatabase } = require('./database-config.cjs');
const policy = {
  development: { app: '734333321231859847', guild: '1223433266237935818', endpoint: 'ep-holy-bird-a17gcbdc', port: 3001 },
  production: { app: '730410703378448394', guild: '669190303353143306', endpoint: 'ep-summer-hill-a15mzind', port: 3000 }
};
function need(ok, message) { if (!ok) throw new Error(message); }
function raw(text) {
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    need(m && !(m[1] in result), 'Invalid or duplicate runtime assignment');
    result[m[1]] = m[2];
  }
  return result;
}
const botKeys = 'DISCORD_TOKEN GUILD_ID PREFIX GENERAL_CHANNEL_ID GIVEAWAY_CHANNEL_ID OPERATOR_ALERT_WEBHOOK_URL OPERATOR_ALERT_CHANNEL_ID LAVA_HOST LAVA_PORT LAVA_PASS LAVA_SECURE SPOTIFY_CLIENT_ID SPOTIFY_CLIENT_SECRET TENOR_API WEATHER_API GENIUS_API RAWG_API COIN_EMOJI CHINESE'.split(' ');
const dashKeys = 'DATABASE_URL NEXTAUTH_SECRET DISCORD_CLIENT_ID DISCORD_CLIENT_SECRET DISCORD_TOKEN DISCORD_BOT_TOKEN GUILD_ID'.split(' ');
function validateRelease(name, r, read = file => fs.readFileSync(file, 'utf8'), seenPaths = new Set()) {
  need(Object.hasOwn(policy, name), 'Choose development or production');
  const p = policy[name];
  need(r && Object.keys(r).filter(key => key !== 'database').sort().join() === ['botEnvFile', 'dashboardEnvFile', 'botImage', 'dashboardImage', 'redisImage', 'inviteUrl'].sort().join(), name + ': incomplete/unknown release fields');
  const database = validateDatabase(r.database, read, raw);
  if (database.mode === 'docker') {
    need(!database.volume || database.volume.startsWith('botlog-' + name + '_postgres_'), 'Cross-environment PostgreSQL volume');
    const canonical = process.platform === 'win32' ? database.credentialsFile.toLowerCase() : database.credentialsFile;
    need(!seenPaths.has(canonical), 'Shared PostgreSQL credential file');
    seenPaths.add(canonical);
  }
  for (const key of ['botImage', 'dashboardImage', 'redisImage']) need(/^sha256:[a-f0-9]{64}$/.test(r[key]), name + ': immutable local image ID required for ' + key);
  for (const key of ['botEnvFile', 'dashboardEnvFile']) {
    need(path.isAbsolute(r[key]), name + ': absolute private env path required');
    const resolved = fs.realpathSync(r[key]);
    const relative = path.relative(root, resolved);
    need(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), name + ': runtime files must be outside checkout');
    const canonical = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    need(!seenPaths.has(canonical), 'Shared runtime env file'); seenPaths.add(canonical);
    r[key] = resolved;
  }
  const bot = raw(read(r.botEnvFile)), dashboard = raw(read(r.dashboardEnvFile));
  for (const [values, allowed, required] of [[bot, botKeys, ['DISCORD_TOKEN', 'GUILD_ID', 'GENERAL_CHANNEL_ID', 'GIVEAWAY_CHANNEL_ID', 'LAVA_HOST', 'LAVA_PORT', 'LAVA_PASS']], [dashboard, [...dashKeys, 'PRISMA_QUERY_LOG'], dashKeys]]) {
    need(Object.keys(values).every(k => allowed.includes(k) || k === 'BOT_API_SECRET'), name + ': unexpected runtime key (use only templates; no shadow URL or overrides)');
    for (const k of required) need(values[k]?.trim(), name + ': missing ' + k);
  }
  need(dashboard.PRISMA_QUERY_LOG === undefined || ['true', 'false'].includes(dashboard.PRISMA_QUERY_LOG), name + ': PRISMA_QUERY_LOG must be true or false');
  if (bot.OPERATOR_ALERT_WEBHOOK_URL || bot.OPERATOR_ALERT_CHANNEL_ID) {
    need(/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(bot.OPERATOR_ALERT_WEBHOOK_URL || '') && /^\d{17,20}$/.test(bot.OPERATOR_ALERT_CHANNEL_ID || ''), name + ': set OPERATOR_ALERT_WEBHOOK_URL to a Discord webhook and OPERATOR_ALERT_CHANNEL_ID to its channel ID');
  }
  need(bot.GUILD_ID === p.guild && dashboard.DISCORD_CLIENT_ID === p.app, name + ': Discord identity mismatch');
  need(dashboard.GUILD_ID === bot.GUILD_ID, name + ': dashboard economy server must match the bot server');
  need(Buffer.from(bot.DISCORD_TOKEN.split('.')[0], 'base64').toString() === p.app, name + ': bot token identity mismatch');
  need(bot.DISCORD_TOKEN === dashboard.DISCORD_TOKEN && bot.DISCORD_TOKEN === dashboard.DISCORD_BOT_TOKEN, name + ': dashboard/bot tokens differ');
  need(bot.BOT_API_SECRET?.length >= 32 && bot.BOT_API_SECRET === dashboard.BOT_API_SECRET, name + ': set the same bot API secret in both runtime files');
  let db, invite, credentials;
  try { db = new URL(dashboard.DATABASE_URL); invite = new URL(r.inviteUrl); } catch { throw new Error(name + ': invalid database/invite URL'); }
  need(!db.hash, name + ': unexpected database fragment');
  if (database.mode === 'docker') {
    credentials = raw(read(database.credentialsFile));
    need(db.protocol === 'postgresql:' && db.hostname === 'postgres' && db.pathname === '/' + databaseName(name) && decodeURIComponent(db.username) === 'botlog_app' && decodeURIComponent(db.password) === credentials.APP_PASSWORD && (!db.port || db.port === '5432'), name + ': local database identity/credentials mismatch');
    need([...db.searchParams.keys()].every(k => ['sslmode', 'connect_timeout', 'pool_timeout', 'connection_limit'].includes(k)) && db.searchParams.getAll('sslmode').every(v => v === 'disable'), name + ': unexpected local database override');
  } else {
    need(db.protocol === 'postgresql:' && [p.endpoint + '.ap-southeast-1.aws.neon.tech', p.endpoint + '-pooler.ap-southeast-1.aws.neon.tech'].includes(db.hostname) && db.pathname === '/neondb' && decodeURIComponent(db.username) === 'neondb_owner', name + ': database outside BBC-15 reviewed boundary');
    need(db.searchParams.get('sslmode') === 'require' && (!db.port || db.port === '5432'), name + ': expected Neon TLS/port');
    need([...db.searchParams.keys()].every(k => ['sslmode', 'connect_timeout', 'pool_timeout', 'pgbouncer', 'connection_limit', 'channel_binding'].includes(k)), name + ': unexpected database override');
    need(db.searchParams.getAll('channel_binding').every(value => value === 'require'), name + ': unexpected channel binding setting');
  }
  need(r.inviteUrl === 'https://discord.com/' || (invite.protocol === 'https:' && invite.hostname === 'discord.com' && !invite.username && !invite.password && invite.pathname === '/oauth2/authorize' && invite.searchParams.get('client_id') === p.app), name + ': invite identity mismatch');
  return { bot, dashboard, credentials, databasePassword: decodeURIComponent(db.password) };
}
function validatePair(releases, read = file => fs.readFileSync(file, 'utf8')) {
  const seenPaths = new Set(), parsed = {};
  for (const name of Object.keys(policy)) parsed[name] = validateRelease(name, releases[name], read, seenPaths);
  for (const k of ['DISCORD_TOKEN', 'DISCORD_CLIENT_SECRET', 'NEXTAUTH_SECRET']) need(parsed.development.dashboard[k] !== parsed.production.dashboard[k], 'Shared development/production secret: ' + k);
  if (parsed.production.dashboard.BOT_API_SECRET) need(parsed.development.dashboard.BOT_API_SECRET !== parsed.production.dashboard.BOT_API_SECRET, 'Shared development/production bot API secret');
  need(parsed.development.dashboard.DATABASE_URL !== parsed.production.dashboard.DATABASE_URL, 'Shared database');
  need(parsed.development.databasePassword && parsed.production.databasePassword && parsed.development.databasePassword !== parsed.production.databasePassword, 'Missing or shared database password');
  const devPasswords = Object.values(parsed.development.credentials || { app: parsed.development.databasePassword });
  const prodPasswords = Object.values(parsed.production.credentials || { app: parsed.production.databasePassword });
  need(!devPasswords.some(password => prodPasswords.includes(password)), 'Shared PostgreSQL role password between environments');
  return releases;
}
function composeArgs(name, release) {
  need(Object.hasOwn(policy, name), 'Choose development or production');
  const args = ['compose', '--env-file', process.platform === 'win32' ? 'NUL' : '/dev/null', '-p', 'botlog-' + name, '-f', path.join(root, 'docker-compose.yml'), '-f', path.join(root, 'docker/release.compose.yml')];
  if (release?.database?.mode === 'docker') args.push('-f', path.join(root, 'docker/postgres.compose.yml'));
  return args;
}
function composeEnv(r, name) {
  // Clear interpolation and Compose overrides inherited from the operator shell.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(COMPOSE_|DOCKER_|BOT_|DASHBOARD_|REDIS_|POSTGRES_|PG|NEXT_PUBLIC_)/i.test(k)));
  return { ...env, BOT_ENV_FILE: r.botEnvFile, DASHBOARD_ENV_FILE: r.dashboardEnvFile,
    BOT_IMAGE: r.botImage, DASHBOARD_IMAGE: r.dashboardImage, REDIS_IMAGE: r.redisImage,
    DASHBOARD_PORT: String(policy[name].port), NEXT_PUBLIC_INVITE_URL: r.inviteUrl,
    ...(r.database?.mode === 'docker' ? { POSTGRES_IMAGE: r.database.image, POSTGRES_ENV_FILE: r.database.credentialsFile,
      POSTGRES_MAJOR: String(r.database.major), POSTGRES_DATABASE: databaseName(name),
      POSTGRES_VOLUME_NAME: r.database.volume || 'botlog-' + name + '_postgres_data' } : {}) };
}
function docker(args, env) {
  const result = spawnSync('docker', [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args], { cwd: root, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  // Never forward config/environment/error output: it can contain credentials.
  need(result.status === 0, 'Docker command failed; inspect locally without publishing resolved env/config');
  return result.stdout;
}
function verifyConfig(c, r, name) {
  const project = 'botlog-' + name;
  const local = r.database?.mode === 'docker';
  need(c.name === project, 'Unexpected Compose project');
  need(Object.keys(c.services).sort().join() === (local ? 'bot,dashboard,postgres,redis' : 'bot,dashboard,redis'), 'Unexpected services');
  for (const service of ['bot', 'dashboard', 'redis', ...(local ? ['postgres'] : [])]) {
    const s = c.services[service];
    need(!s.build && s.image === (service === 'postgres' ? r.database.image : r[service + 'Image']) && s.pull_policy === 'never', 'Build/pull or unpinned service');
    need(!s.network_mode && Object.keys(s.networks).join() === 'default', 'Unexpected service network');
    need(!s.container_name, 'Fixed container name');
    if (service !== 'dashboard') need(!s.ports?.length, 'Unexpected published port');
  }
  const ports = c.services.dashboard.ports;
  need(ports?.length === 1 && ports[0].host_ip === '127.0.0.1' && Number(ports[0].published) === policy[name].port && ports[0].target === 3000, 'Unexpected dashboard binding');
  need(c.networks.default.name === project + '_default' && !c.networks.default.external, 'Shared network');
  for (const [service, volume, target] of [['bot', 'bot_data', '/app/packages/bot/data'], ['redis', 'redis_data', '/data']]) {
    const mounts = c.services[service].volumes;
    need(mounts?.length === 1 && mounts[0].type === 'volume' && mounts[0].source === volume && mounts[0].target === target, 'Unexpected persistent mount');
    need(c.volumes[volume].name === project + '_' + volume && !c.volumes[volume].external, 'Shared volume');
  }
  need(!c.services.dashboard.volumes?.length, 'Unexpected dashboard mount');
  if (local) {
    const pg = c.services.postgres;
    need(pg.volumes?.length === 1 && pg.volumes[0].type === 'volume' && pg.volumes[0].source === 'postgres_data' && pg.volumes[0].target === '/var/lib/postgresql', 'Unexpected PostgreSQL mount');
    need(c.volumes.postgres_data.name === (r.database.volume || project + '_postgres_data') && !c.volumes.postgres_data.external, 'Shared PostgreSQL volume');
    need(pg.environment.POSTGRES_DB === databaseName(name) && pg.environment.POSTGRES_USER === 'postgres' && pg.environment.PGDATA === `/var/lib/postgresql/${r.database.major}/docker`, 'Unexpected PostgreSQL identity/data directory');
    need(c.services.dashboard.depends_on?.postgres?.condition === 'service_healthy', 'Dashboard must wait for PostgreSQL');
  }
  need(c.services.bot.environment.REDIS_HOST === 'redis' && c.services.bot.environment.API_INTERNAL_URL === 'http://dashboard:3000', 'Unexpected service routing');
}
function main(argv) {
  const [action, manifest, name, ...flags] = argv;
  need(['check', 'up', 'database-up', 'writers-stop', 'stop', 'status', 'logs'].includes(action) && manifest && flags.every(f => f === '--approved-start' || f === '--approved-production-action'), 'Usage: node scripts/deployment.cjs check|up|database-up|writers-stop|stop|status|logs PRIVATE_RELEASES.json development|production [approval flags]');
  need(Object.hasOwn(policy, name), 'Choose development or production');
  const releases = validatePair(JSON.parse(fs.readFileSync(manifest, 'utf8')));
  for (const n of Object.keys(policy)) verifyConfig(JSON.parse(docker([...composeArgs(n, releases[n]), 'config', '--format', 'json'], composeEnv(releases[n], n))), releases[n], n);
  if (action === 'check') { console.log('Both environment identities, pinned images, private volumes/networks and loopback ports validated (configuration only).'); return; }
  if (['up', 'database-up'].includes(action)) need(flags.includes('--approved-start'), 'Startup can write database/Discord state: obtain explicit approval, then use --approved-start');
  if (name === 'production' && ['up', 'database-up', 'writers-stop', 'stop'].includes(action)) need(flags.includes('--approved-production-action'), 'Production change requires separate explicit approval');
  const r = releases[name], env = composeEnv(r, name);
  if (action === 'up') for (const key of ['botImage', 'dashboardImage', 'redisImage']) need(JSON.parse(docker(['image', 'inspect', r[key]], env))[0].Id === r[key], 'Reviewed image is not present locally');
  need(action !== 'database-up' || r.database?.mode === 'docker', 'database-up requires Docker database mode');
  if (['up', 'database-up'].includes(action) && r.database?.mode === 'docker') {
    const image = JSON.parse(docker(['image', 'inspect', r.database.image], env))[0];
    need(image.Id === r.database.image && image.Config.Env.includes('PG_MAJOR=' + r.database.major), 'PostgreSQL image major mismatch');
  }
  const command = { up: ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180'],
    'database-up': ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180', 'postgres'],
    'writers-stop': ['stop', 'bot', 'dashboard'], stop: ['stop'], status: ['ps', '-a'], logs: ['logs', '--tail', '50'] }[action];
  const output = docker([...composeArgs(name, r), ...command], env);
  // Logs are operator-only and may include application data; never put in Linear.
  console.log(['status', 'logs'].includes(action) ? output : name + ': ' + action + ' completed; volumes retained.');
}
module.exports = { raw, validateRelease, validatePair, composeArgs, composeEnv, verifyConfig, policy };
if (require.main === module) { try { main(process.argv.slice(2)); } catch (error) { console.error('Deployment refused: ' + (error.code || error instanceof SyntaxError ? 'file access/JSON/configuration failure' : error.message)); process.exitCode = 1; } }
