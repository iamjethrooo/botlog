// Opt-in packaged startup against the allowlisted development Discord gateway.
// REST writes are blocked by default. --audio-registration temporarily allows
// only guild command registration and restores the original registry afterward.
// No source database, production credential file, push or deployment is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { parse } = require('dotenv');
const root = path.resolve(__dirname, '..');
const source = parse(fs.readFileSync(process.env.BOTLOG_DEVELOPMENT_ENV_FILE || path.join(root, '.env')));
const app = '734333321231859847', guild = '1223433266237935818', owner = '496523098439548929';
assert.equal(source.DISCORD_CLIENT_ID, app); assert.equal(source.GUILD_ID, guild);
assert.equal(Buffer.from(source.DISCORD_TOKEN.split('.')[0], 'base64').toString(), app);
const botImage = process.argv[2], dashboardImage = process.argv[3];
for (const image of [botImage, dashboardImage]) assert.match(image || '', /^sha256:[a-f0-9]{64}$/);
const suffix = crypto.randomBytes(6).toString('hex'), prefix = 'botlog-dev-gateway-check-' + suffix;
const label = 'botlog.dev-gateway-check=' + suffix;
const dockerPrefix = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(DOCKER_|COMPOSE_|PG|DATABASE_URL$|NODE_OPTIONS$)/.test(key)));
function docker(args, options = {}) {
  return execFileSync('docker', [...dockerPrefix, ...args], { env: environment, windowsHide: true,
    encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const containers = [], volumes = [];
let network = false;
const password = crypto.randomBytes(24).toString('hex'), secret = crypto.randomBytes(32).toString('hex');
const url = `postgresql://gateway_fixture:${password}@postgres:5432/gateway_fixture`;
const report = { startedAt: new Date().toISOString(), botImage, dashboardImage, app, guild, audio: 'Not contacted; loopback unavailable endpoint used' };
const audioOnly = process.argv.includes('--audio-only');
const audioRegistration = process.argv.includes('--audio-registration') || audioOnly;
const providerPlayback = process.argv.includes('--music-providers');
const youtubeCompatibility = process.argv.includes('--youtube-compatibility');
assert.ok(!(providerPlayback && youtubeCompatibility), 'Compatibility checks must not run provider playback');
const musicProviders = providerPlayback || youtubeCompatibility;
const youtubeOauthEnv = process.env.BOTLOG_YOUTUBE_OAUTH_ENV_FILE;
if (youtubeOauthEnv) {
  assert.ok(musicProviders && path.isAbsolute(youtubeOauthEnv), 'OAuth env file requires provider mode and an absolute path');
  const oauth = parse(fs.readFileSync(youtubeOauthEnv));
  assert.deepEqual(Object.keys(oauth), ['YOUTUBE_REFRESH_TOKEN'], 'OAuth file must contain only the YouTube refresh token');
  assert.ok(oauth.YOUTUBE_REFRESH_TOKEN, 'YouTube refresh token is required');
}
let youtubePluginSha256 = 'dd4b3bce50dbc7582c80776bad47bad87bef1dc683c69d66ab4a084aa3006238';
let youtubePluginVersion = '1.18.2';
let youtubePlugin;
if (musicProviders) {
  assert.ok(audioOnly, 'Provider checks require --audio-only to block Discord REST writes');
  if (providerPlayback) assert.ok(source.SPOTIFY_CLIENT_ID && source.SPOTIFY_CLIENT_SECRET, 'Development Spotify credentials are required');
  if (youtubeCompatibility) {
    const manifest = JSON.parse(fs.readFileSync(process.env.BOTLOG_YOUTUBE_COMPATIBILITY_MANIFEST));
    assert.match(manifest.sha256, /^[a-f0-9]{64}$/);
    assert.match(manifest.version, /^[a-f0-9]{40}$/);
    youtubePlugin = manifest.file;
    youtubePluginSha256 = manifest.sha256;
    youtubePluginVersion = manifest.version;
  } else youtubePlugin = process.env.BOTLOG_YOUTUBE_PLUGIN_FILE;
  assert.ok(youtubePlugin && path.isAbsolute(youtubePlugin), 'Supply an absolute BOTLOG_YOUTUBE_PLUGIN_FILE');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(youtubePlugin)).digest('hex'), youtubePluginSha256,
    'YouTube plugin does not match the reviewed checksum');
}
const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix + '-'));
let originalCommands, originalPermissions, originalGlobals, registryTouched = false;
const commandRoute = `/applications/${app}/guilds/${guild}/commands`;
async function discord(route, method = 'GET', body) {
  assert.ok(route === `/applications/${app}/commands` || route === commandRoute + '/permissions' ||
    route === commandRoute || new RegExp(`^${commandRoute}/\\d+$`).test(route));
  if (method !== 'GET') assert.ok(route.startsWith(commandRoute) && !route.endsWith('/permissions'));
  for (let attempt = 0; attempt < 100; attempt++) {
  const response = await fetch('https://discord.com/api/v10' + route, {
    method, headers: { Authorization: 'Bot ' + source.DISCORD_TOKEN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (response.status === 429) {
    const rateLimit = await response.json();
    await new Promise(resolve => setTimeout(resolve, Math.min(30000, Math.max(1000, Number(rateLimit.retry_after) * 1000))));
    continue;
  }
  assert.ok(response.ok, `Development Discord ${method} returned ${response.status}`);
  return response.status === 204 ? null : response.json();
  }
  throw Error('Development Discord rate limit did not clear');
}
const fields = ['name', 'description', 'type', 'options', 'name_localizations', 'description_localizations', 'default_member_permissions', 'nsfw'];
// Discord PATCH leaves omitted fields unchanged. Send [] to remove new options
// when restoring an older command that originally had no options.
const payload = row => ({ options: row.options ?? [], ...Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, row[key]])) });
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .filter(key => value[key] !== undefined && value[key] !== null && value[key] !== false &&
      !(Array.isArray(value[key]) && !value[key].length)).map(key => [key, canonical(value[key])]));
  return value;
}
const registryState = rows => rows.map(row => ({ id: row.id, ...canonical(payload(row)) })).sort((a, b) => a.id.localeCompare(b.id));
let stage = 'isolation preflight';
function run(name, args) {
  const full = prefix + '-' + name; docker(['run', '-d', '--label', label, '--name', full, ...args]); containers.push(full); return full;
}
function volume(name) {
  const full = prefix + '-' + name; docker(['volume', 'create', '--label', label, full]); volumes.push(full); return full;
}
function owned(name, kind) {
  assert.ok(name === prefix || name.startsWith(prefix + '-'));
  const [item] = JSON.parse(docker(kind === 'container' ? ['inspect', name] : [kind, 'inspect', name]));
  assert.equal((kind === 'container' ? item.Config.Labels : item.Labels)['botlog.dev-gateway-check'], suffix);
}
async function ready(check, message, attempts = 60) {
  for (let i = 0; i < attempts; i++) { try { if (check()) return; } catch {} await wait(1000); }
  throw Error(message);
}
async function main() {
  for (const image of [botImage, dashboardImage]) docker(['image', 'inspect', image]);
  const headers = { Authorization: 'Bot ' + source.DISCORD_TOKEN };
  const user = await fetch('https://discord.com/api/v10/users/@me', { headers, signal: AbortSignal.timeout(15000) });
  assert.equal(user.status, 200); assert.equal((await user.json()).id, app);
  const guilds = await fetch('https://discord.com/api/v10/users/@me/guilds', { headers, signal: AbortSignal.timeout(15000) });
  assert.equal(guilds.status, 200); assert.deepEqual((await guilds.json()).map(row => row.id), [guild]);
  if (audioRegistration) {
    originalCommands = await discord(commandRoute);
    originalPermissions = await discord(commandRoute + '/permissions');
    originalGlobals = await discord(`/applications/${app}/commands`);
    fs.mkdirSync(path.join(root, 'docs/private'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/private', 'development-registry-backup-' + suffix + '.json'),
      JSON.stringify({ app, guild, commands: originalCommands, permissions: originalPermissions }, null, 2));
  }
  docker(['network', 'create', '--label', label, prefix]); network = true;
  const pg = run('postgres', ['--network', prefix, '--network-alias', 'postgres',
    '-e', 'POSTGRES_USER=gateway_fixture', '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=gateway_fixture',
    'postgres@sha256:0cb925629e7eb35c77276f3165440d1670c35c2ddbe92b346c579299b75a520f', '-c', 'timezone=UTC']);
  await ready(() => docker(['exec', pg, 'pg_isready', '-U', 'gateway_fixture']).includes('accepting'), 'Fixture PostgreSQL startup failed');
  stage = 'fixture migrations';
  docker(['run', '--rm', '--network', prefix, '--mount', `type=bind,source=${path.join(root, 'prisma')},target=/schema,readonly`,
    '-e', 'DATABASE_URL=' + url, '-e', 'SHADOW_DB_URL=postgresql://unused@127.0.0.1:1/unused', '--entrypoint', 'node',
    'botlog-migration-tools:dev-rehearsal-1e11ead8', '/app/node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', '/schema/schema.prisma']);
  const sql = `INSERT INTO "User" (id,"discordId",cash) VALUES ('gateway-owner','${owner}',0);
    INSERT INTO "Guild" (id,name,"ownerId") VALUES ('${guild}','Development gateway fixture','${owner}');
    INSERT INTO "Setting" ("guildId","settingKey","settingValue") VALUES ('${guild}','roleIdInmate','');`;
  docker(['exec', '-i', pg, 'psql', '-U', 'gateway_fixture', '-d', 'gateway_fixture', '-v', 'ON_ERROR_STOP=1'], { input: sql });
  const redis = run('redis', ['--network', prefix, '--network-alias', 'redis', 'redis:7.4-bookworm']);
  await ready(() => docker(['exec', redis, 'redis-cli', 'ping']) === 'PONG', 'Fixture Redis startup failed');
  if (audioRegistration) {
    stage = 'fixture Lavalink startup';
    const config = path.join(directory, 'application.yml');
    fs.writeFileSync(config, `server:\n  port: 2333\n  address: 0.0.0.0\nlavalink:\n  server:\n    password: development-audio-only\n    sources:\n      youtube: false\n      soundcloud: false\n      bandcamp: false\n      twitch: false\n      vimeo: false\n      nico: false\n      http: true\n      local: false\nlogging:\n  level:\n    root: WARN\n`);
    if (musicProviders) fs.writeFileSync(config, fs.readFileSync(path.join(root,
      youtubeOauthEnv ? 'docker/lavalink.oauth.application.example.yml' : 'docker/lavalink.application.example.yml'), 'utf8')
      .replace('${LAVALINK_SERVER_PASSWORD}', 'development-audio-only'));
    if (youtubeCompatibility && youtubeOauthEnv) {
      const migrated = fs.readFileSync(config, 'utf8').replace('      refreshToken:', '      tv:\n        refreshToken:');
      fs.writeFileSync(config, migrated);
    }
    run('lavalink', ['--network', prefix, '--network-alias', 'lavalink',
      '--mount', `type=bind,source=${config},target=/opt/Lavalink/application.yml,readonly`,
      ...(musicProviders ? ['--mount', `type=bind,source=${youtubePlugin},target=/opt/Lavalink/plugins/youtube-plugin-1.18.2.jar,readonly`] : []),
      ...(youtubeOauthEnv ? ['--env-file', youtubeOauthEnv] : []),
      '-e', 'JAVA_TOOL_OPTIONS=-Xmx512M',
      'ghcr.io/lavalink-devs/lavalink@sha256:87ae53e60dc147c9dddb28e126ce503a26bc8d1477ed8d99543614677882afff']);
    // The JVM can take longer than the dashboard to start. The audio client
    // connects once at startup, so wait for this fixture's HTTP listener first.
    await ready(() => docker(['run', '--rm', '--network', prefix, '--entrypoint', 'node', botImage, '-e',
      "fetch('http://lavalink:2333/version', {headers: {Authorization: 'development-audio-only'}, signal: AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]) === '', 'Fixture Lavalink readiness failed');
  }
  const data = volume('bot-data');
  stage = 'fixture bot data permissions';
  docker(['run', '--rm', '--network', 'none', '--user', 'root', '--mount', `type=volume,source=${data},target=/state`,
    '--entrypoint', 'chown', botImage, 'node:node', '/state']);
  const common = { DATABASE_URL: url, BOT_API_SECRET: secret, GUILD_ID: guild, DISCORD_CLIENT_ID: app,
    DISCORD_CLIENT_SECRET: source.DISCORD_CLIENT_SECRET, DISCORD_TOKEN: source.DISCORD_TOKEN, DISCORD_BOT_TOKEN: source.DISCORD_TOKEN,
    NEXTAUTH_SECRET: crypto.randomBytes(32).toString('hex'), NEXTAUTH_URL: 'http://127.0.0.1:3902',
    NEXTAUTH_URL_INTERNAL: 'http://dashboard:3000', API_INTERNAL_URL: 'http://dashboard:3000', NEXT_PUBLIC_INVITE_URL: 'https://discord.com/' };
  const envFile = path.join(directory, 'development.env');
  fs.writeFileSync(envFile, Object.entries(common).map(([key, value]) => key + '=' + value).join('\n') + '\n', { mode: 0o600 });
  const providerEnvFile = path.join(directory, 'spotify.env');
  if (providerPlayback) fs.writeFileSync(providerEnvFile,
    `SPOTIFY_CLIENT_ID=${source.SPOTIFY_CLIENT_ID}\nSPOTIFY_CLIENT_SECRET=${source.SPOTIFY_CLIENT_SECRET}\n`, { mode: 0o600 });
  stage = 'packaged dashboard startup';
  const dashboard = run('dashboard', ['--network', prefix, '--network-alias', 'dashboard', '--env-file', envFile, dashboardImage]);
  await ready(() => docker(['exec', dashboard, 'node', '-e', "fetch('http://dashboard:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]) === '', 'Packaged dashboard readiness failed');
  stage = 'actual development gateway startup';
  registryTouched = audioRegistration && !audioOnly;
  const bot = run('bot', ['--network', prefix, '--network-alias', 'bot', '--env-file', envFile, '--mount', `type=volume,source=${data},target=/app/packages/bot/data`,
    '--mount', `type=bind,source=${path.join(root, audioRegistration ? 'docker/verify-audio-preload.cjs' : 'docker/verify-gateway-preload.cjs')},target=/app/verify-gateway-preload.cjs,readonly`,
    ...(providerPlayback ? ['--env-file', providerEnvFile,
      '--mount', `type=bind,source=${path.join(root, 'docker/verify-music-providers.cjs')},target=/app/verify-music-providers.cjs,readonly`] : []),
    ...(youtubeCompatibility ? ['--mount', `type=bind,source=${path.join(root, 'docker/verify-youtube-compatibility.cjs')},target=/app/verify-youtube-compatibility.cjs,readonly`] : []),
    '-e', 'NODE_OPTIONS=--require=/app/verify-gateway-preload.cjs', '-e', 'REDIS_HOST=redis', '-e', 'BOT_DATA_DIR=/app/packages/bot/data',
    '-e', 'LAVA_HOST=' + (audioRegistration ? 'lavalink' : '127.0.0.1'), '-e', 'LAVA_PORT=' + (audioRegistration ? '2333' : '1'),
    '-e', 'LAVA_PASS=' + (audioRegistration ? 'development-audio-only' : 'synthetic-unused'), '-e', 'LOG_TO_CONSOLE_ONLY=true',
    '-e', 'DEV_AUDIO_ONLY=' + String(audioOnly),
    '-e', 'DEV_MUSIC_PROVIDERS=' + String(providerPlayback),
    '-e', 'DEV_YOUTUBE_COMPATIBILITY=' + String(youtubeCompatibility),
    '-e', 'GENERAL_CHANNEL_ID=1223433266686595154', '-e', 'GIVEAWAY_CHANNEL_ID=1385254193404837919',
    '-e', 'PREFIX=release-check-' + suffix, botImage]);
  let evidence;
  await ready(() => {
    evidence = JSON.parse(docker(['exec', bot, 'node', '-e', "process.stdout.write(require('fs').readFileSync('/tmp/bbc21-gateway-evidence.json','utf8'))"]));
    report.evidence = evidence;
    return audioRegistration ? evidence.completed : evidence.gatewayReady && evidence.coreReady;
  }, 'Packaged development checks did not complete', audioRegistration ? 900 : 90);
  report.evidence = evidence; report.node = docker(['exec', bot, 'node', '--version']);
  stage = 'startup warning verification';
  const startup = spawnSync('docker', [...dockerPrefix, 'logs', bot], {
    env: environment, windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(startup.status, 0, 'Development startup diagnostics unavailable');
  const logs = String(startup.stdout || '') + String(startup.stderr || '');
  // Keep private logs out of reports; retain only the warning counts being checked.
  report.startupWarnings = {
    emptyModules: (logs.match(/\[EMPTY_MODULE\]/g) || []).length,
    deprecatedReady: (logs.match(/DeprecationWarning: The ready event/g) || []).length,
  };
  assert.equal(report.startupWarnings.emptyModules, 0, 'Development bot has empty loader modules');
  assert.equal(report.startupWarnings.deprecatedReady, 0, 'Development bot uses deprecated Discord ready');
  console.log('PASS: actual development startup has no empty-module or deprecated-ready warnings');
  if (audioRegistration) {
    stage = 'development command readback';
    assert.deepEqual(evidence.commandErrors, []);
    const commands = await discord(commandRoute);
    const names = evidence.expected.map(command => command.name);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.includes('music-test') && names.includes('daily') && names.includes('room') && names.includes('color-role'));
    for (const expected of audioOnly ? [] : evidence.expected) {
      const actual = commands.find(command => command.name === expected.name && command.type === expected.type);
      assert.ok(actual, 'Missing registered command ' + expected.name);
      assert.deepEqual(canonical(payload(actual)), canonical(payload(expected)), 'Registered command differs: ' + expected.name);
    }
    assert.deepEqual(await discord(`/applications/${app}/commands`), originalGlobals, 'Global commands changed');
    if (audioOnly) assert.deepEqual(registryState(commands), registryState(originalCommands));
    report.registration = audioOnly ? { unchanged: true, writes: evidence.commandWrites }
      : { verified: true, count: names.length, writes: evidence.commandWrites, globalCommandsUnchanged: true };
    report.audio = evidence.audio;
    assert.equal(evidence.audio.completed, true, 'Audio: ' + (evidence.audio.failure || 'not completed'));
    assert.equal(evidence.audio.cleanedUp, true);
    if (!audioOnly) console.log(`PASS: ${names.length} real development guild commands match their current handlers; global commands unchanged`);
    else console.log('PASS: audio-only check left guild and global command definitions unchanged');
    console.log(`PASS: Lavalink ${evidence.audio.version} connected, played and finished; ${evidence.audio.framesSent} audio frames sent; pause/resume/seek/filters passed`);
    if (youtubeCompatibility) {
      stage = 'snapshot compatibility verification';
      report.youtubePlugin = { version: youtubePluginVersion, sha256: youtubePluginSha256 };
      report.compatibility = evidence.compatibility;
      assert.equal(evidence.compatibility?.completed, true, 'YouTube compatibility checks failed');
      console.log('PASS: snapshot startup, OAuth token loading/refresh, metadata, and HTTP audio; YouTube playback excluded');
    }
    if (providerPlayback) {
      stage = 'provider playback verification';
      report.providers = evidence.providers;
      report.youtubePlugin = { version: youtubePluginVersion, sha256: youtubePluginSha256 };
      report.youtubeOauth = Boolean(youtubeOauthEnv);
      for (const provider of ['youtube', 'spotify', 'youtube-reported', 'youtube-reported-long']) {
        const result = evidence.providers?.[provider];
        assert.equal(result?.completed, true, `${provider}: ${result?.failure || result?.stage || 'not tested'}`);
        assert.equal(result.cleanedUp, true);
        console.log(`PASS: ${provider} search resolved through the packaged app and sent ${result.framesSent} audio frames`);
      }
    }
    return;
  }
  console.log('PASS: actual packaged Node 22 bot reached development Discord gateway and core readiness with real Redis/API connectivity');
  console.log('PASS: Discord REST writes were blocked; command registration, messages and roles were not changed');
}
main().catch(error => {
  console.error('Development gateway check failed during ' + stage + ': ' + (error instanceof assert.AssertionError ? error.message : error.code || error.name));
  if (stage === 'fixture migrations') {
    // This command receives only the new disposable database credential.
    const diagnostic = String(error.stderr || '').replaceAll(url, '[fixture database]').replaceAll(password, '[fixture password]');
    console.error(diagnostic.slice(-2000));
  }
  process.exitCode = 1;
})
  .finally(async () => {
    if (providerPlayback) {
      const audio = containers.find(name => name.endsWith('-lavalink'));
      if (audio) {
        try {
          const logs = docker(['logs', audio]);
          report.providerExceptionSummary = logs.split('\n')
            .filter(line => /^Client \[|^Caused by:|^dev\.lavalink\.youtube\.[A-Za-z]+Exception/.test(line))
            .filter(line => !/refresh.?token|access.?token/i.test(line))
            .map(line => line.replace(/https?:\/\/\S+/g, '[url]').slice(0, 500));
          console.log(JSON.stringify({ providerExceptionSummary: report.providerExceptionSummary }));
        } catch {
          report.providerExceptionSummaryUnavailable = true;
        }
      }
    }
    for (const name of [...containers].reverse()) { owned(name, 'container'); docker(['rm', '-f', name]); }
    if (registryTouched && originalCommands) {
      stage = 'development registry restoration';
      try {
        const current = await discord(commandRoute);
        for (const row of current) if (!originalCommands.some(previous => previous.id === row.id)) await discord(commandRoute + '/' + row.id, 'DELETE');
        for (const row of originalCommands) {
          const saved = canonical(payload(row));
          const live = current.find(command => command.id === row.id);
          if (!live || JSON.stringify(canonical(payload(live))) !== JSON.stringify(saved))
            await discord(commandRoute + '/' + row.id, 'PATCH', payload(row));
        }
        assert.deepEqual(registryState(await discord(commandRoute)), registryState(originalCommands));
        assert.deepEqual(await discord(commandRoute + '/permissions'), originalPermissions);
        report.registryRestored = true;
        console.log('CLEANUP: original development command IDs, definitions and permission overrides restored');
      } catch (error) { report.registryRestored = false; process.exitCode = 1; console.error('Development registry restoration needs review; private backup retained (' + error.name + (error instanceof assert.AssertionError ? ': ' + error.message.slice(0, 200) : '') + ')'); }
    }
    for (const name of volumes) { owned(name, 'volume'); docker(['volume', 'rm', name]); }
    if (network) { owned(prefix, 'network'); docker(['network', 'rm', prefix]); }
    assert.equal(path.dirname(fs.realpathSync(directory)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    report.finishedAt = new Date().toISOString(); report.cleanupCompleted = true;
    fs.mkdirSync(path.join(root, 'docs/private'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/private', 'development-gateway-check-' + suffix + '.json'), JSON.stringify(report, null, 2));
    console.log('CLEANUP: only the labelled development gateway-check resources and temporary credentials removed');
  });
