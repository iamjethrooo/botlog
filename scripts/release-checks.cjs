// Local-only packaged rehearsal. Uses new labelled resources and a read-only
// snapshot of the allowlisted development database. Never loads release files,
// production credentials, or application .env files, and never pushes images.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const root = path.resolve(__dirname, '..');
const suffix = crypto.randomBytes(6).toString('hex');
const prefix = 'botlog-release-check-' + suffix;
const label = 'botlog.release-check=' + suffix;
const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix + '-'));
const context = path.join(directory, 'context');
const checks = path.join(directory, 'checks');
fs.mkdirSync(context); fs.mkdirSync(checks);
const dockerPrefix = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const dockerEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(COMPOSE_|DOCKER_|PG|DATABASE_URL$|SHADOW_DB_URL$|NODE_OPTIONS$)/.test(key)));
function docker(args, options = {}) {
  return execFileSync('docker', [...dockerPrefix, ...args], { cwd: root, env: dockerEnv,
    windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, ...options }).trim();
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { checks: [], startedAt: new Date().toISOString(), source: 'allowlisted development rehearsal; authentication rows excluded' };
const pass = value => { report.checks.push(value); console.log('PASS: ' + value); };
const containers = [], volumes = [];
let networkCreated = false;
let stage = 'Node 22 verification';
const toolsImage = 'botlog-migration-tools:dev-rehearsal-1e11ead8';
const botImage = process.argv[2], dashboardImage = process.argv[3];
for (const image of [botImage, dashboardImage]) assert.match(image || '', /^sha256:[a-f0-9]{64}$/, 'Supply immutable locally built bot/dashboard image IDs');
const pgImage = 'postgres@sha256:0cb925629e7eb35c77276f3165440d1670c35c2ddbe92b346c579299b75a520f';
const password = crypto.randomBytes(24).toString('hex');
const appPassword = crypto.randomBytes(24).toString('hex');
const secret = crypto.randomBytes(32).toString('hex');
const url = name => `postgresql://fixture_owner:${password}@postgres:5432/${name}?connection_limit=4`;
const mount = `type=bind,source=${checks},target=/checks`;
function createVolume(name) {
  const full = prefix + '-' + name; docker(['volume', 'create', '--label', label, full]); volumes.push(full); return full;
}
function run(name, args) {
  const full = prefix + '-' + name;
  docker(['run', '-d', '--name', full, '--label', label, ...args]); containers.push(full); return full;
}
function verifyOwned(name, kind = 'container') {
  assert.ok(name.startsWith(prefix + '-') || (kind === 'network' && name === prefix));
  const [resource] = JSON.parse(docker([kind === 'container' ? 'inspect' : kind, ...(kind === 'container' ? [] : ['inspect']), name]));
  assert.equal((kind === 'container' ? resource.Config.Labels : resource.Labels)['botlog.release-check'], suffix);
}
async function ready(check, message) {
  for (let i = 0; i < 60; i++) { try { if (check()) return; } catch {} await wait(1000); }
  throw Error(message);
}
async function pipeDocker(from, to) {
  // Dumps remain in a pipe between containers; no backup, auth token, row, or
  // connection string is written to a host file or printed to the tool output.
  const source = spawn('docker', [...dockerPrefix, ...from], { env: dockerEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const target = spawn('docker', [...dockerPrefix, ...to], { env: dockerEnv, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const done = child => new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error('Development snapshot stream failed'))); });
  await Promise.all([pipeline(source.stdout, target.stdin), done(source), done(target)]);
}
function dbCheck(name, phase) {
  return docker(['run', '--rm', '--network', prefix, '--mount', mount, '-e', 'DATABASE_URL=' + url(name),
    '--entrypoint', 'node', report.testImage || toolsImage, '/checks/release-database.cjs', phase]);
}
function verifyImages() {
  // Git archives and Windows checkouts may differ only in text line endings.
  // Keep binary assets and production dependency records exact.
  const fingerprintSource = `const fs=require('fs'),crypto=require('crypto'),hash=crypto.createHash('sha256');
    function walk(dir){for(const name of fs.readdirSync(dir).sort()){const file=dir+'/'+name;if(fs.statSync(file).isDirectory())walk(file);else{
      hash.update(file);const bytes=fs.readFileSync(file);
      const text=['.ts','.tsx','.js','.jsx','.cjs','.mjs','.css','.json','.html'].some(extension=>file.endsWith(extension));
      hash.update(text?bytes.toString('utf8').split(String.fromCharCode(13,10)).join(String.fromCharCode(10)):bytes);
    }}}
    for(const dir of ['api','bot','dashboard'])walk('/app/packages/'+dir+'/src');
    const lock=JSON.parse(fs.readFileSync('/app/node_modules/.package-lock.json'));
    const dependencies=Object.entries(lock.packages).filter(([key,value])=>!value.dev).map(([key,value])=>[key,
      {version:value.version,integrity:value.integrity,resolved:value.resolved,link:value.link}]).sort(([a],[b])=>a.localeCompare(b));
    hash.update(JSON.stringify(dependencies));console.log(hash.digest('hex'));`;
  const fingerprint = image => docker(['run','--rm','--network','none','--entrypoint','node',image,'-e',fingerprintSource]);
  const verified = fingerprint(report.testImage);
  assert.equal(fingerprint(botImage), verified, 'Bot source or production dependencies differ from the verified test image');
  assert.equal(fingerprint(dashboardImage), verified, 'Dashboard source or production dependencies differ from the verified test image');
  report.sourceAndDependencyFingerprint = verified;
  pass('Both application images match the verified source and production dependencies');
}
async function nodeChecks() {
  const proofPath = process.argv[4];
  if (proofPath) {
    assert.equal(path.dirname(path.resolve(proofPath)), path.join(root, 'docs/private'));
    assert.match(path.basename(proofPath), /^release-check-[a-f0-9]+\.json$/);
    const previous = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
    assert.ok(previous.checks.some(value => value.startsWith('Node 22 type checks, lint and complete offline test suite passed')));
    assert.match(previous.testImage, /^sha256:[a-f0-9]{64}$/);
    report.testImage = previous.testImage;
    pass('Node 22 type checks, lint and complete offline test suite passed (verified immutable test image reused)');
    return;
  }
  // Reuse the exact dependency layers of the application Dockerfile, retaining
  // development tools only in this separate test image. No application env files.
  const source = fs.readFileSync(path.join(root, 'packages/dashboard/Dockerfile'), 'utf8').split('ARG NEXT_PUBLIC_INVITE_URL=')[0];
  const files = ['README.md', '.gitignore', 'docker-compose.yml'];
  for (const file of files) fs.copyFileSync(path.join(root, file), path.join(context, file));
  fs.mkdirSync(path.join(context, 'scripts'));
  for (const file of fs.readdirSync(path.join(root, 'scripts'))) if (/\.(cjs|sql)$/.test(file))
    fs.copyFileSync(path.join(root, 'scripts', file), path.join(context, 'scripts', file));
  fs.cpSync(path.join(root, 'scripts/fixtures'), path.join(context, 'scripts/fixtures'), { recursive: true });
  fs.cpSync(path.join(root, 'prisma/migrations'), path.join(context, 'prisma/migrations'), { recursive: true });
  fs.cpSync(path.join(root, '.github'), path.join(context, '.github'), { recursive: true });
  fs.mkdirSync(path.join(context, 'metadata'));
  fs.copyFileSync(path.join(root, '.dockerignore'), path.join(context, 'metadata/dockerignore'));
  // Runtime images exclude verification scripts; offline tests still need these fixtures.
  fs.mkdirSync(path.join(context, 'docker'), { recursive: true });
  for (const file of ['verify-music-providers.cjs', 'verify-youtube-compatibility.cjs'])
    fs.copyFileSync(path.join(root, 'docker', file), path.join(context, 'docker', file));
  const dockerfile = path.join(directory, 'checks.Dockerfile');
  fs.writeFileSync(dockerfile, source + '\nCOPY --from=fixture / /app/\nCOPY --from=fixture /metadata/dockerignore /app/.dockerignore\nRUN npx --no-install prisma generate\nCMD ["npm","run","check"]\n');
  const tag = 'botlog-release-check-tests:' + suffix;
  console.log('CHECK: building the separate Node 22 verification image from cached dependency layers');
  docker(['build', '--pull=false', '--label', label, '--build-context', 'fixture=' + context, '-f', dockerfile, '-t', tag, root], { timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'] });
  let output;
  try { output = docker(['run', '--rm', '--network', 'none', '-e', 'NEXTAUTH_URL=http://127.0.0.1:3901',
    '-e', 'NEXTAUTH_SECRET=synthetic-check-secret', '-e', 'DISCORD_CLIENT_ID=synthetic', '-e', 'DISCORD_CLIENT_SECRET=synthetic',
    '-e', 'NEXT_PUBLIC_INVITE_URL=https://discord.com/', '-e', 'DATABASE_URL=postgresql://unused@127.0.0.1:1/unused',
    '--workdir', '/app', tag], { timeout: 240000 }); }
  catch(error) {
    // This phase has no credentials, data snapshots, or network. Only synthetic
    // test diagnostics may be displayed; later application logs stay suppressed.
    console.error(String(error.stdout || '').slice(-6000));
    throw error;
  }
  console.log(output.split('\n').slice(-10).join('\n'));
  pass('Node 22 type checks, lint and complete offline test suite passed with networking disabled');
  report.testImage = JSON.parse(docker(['image', 'inspect', tag]))[0].Id;
}
async function main() {
  await nodeChecks();
  verifyImages();
  stage = 'development snapshot';
  for (const file of ['release-discord.cjs', 'release-database.cjs', 'release-workers.cjs'])
    fs.copyFileSync(path.join(root, 'scripts/fixtures', file), path.join(checks, file));
  fs.writeFileSync(path.join(checks, 'discord-state.json'), JSON.stringify({ staffRole: true }));
  const sourcePg = 'botlog-dev-rehearsal-postgres-1e11ead8';
  const sourceDash = 'botlog-dev-rehearsal-dashboard-1e11ead8';
  const [pgSource] = JSON.parse(docker(['inspect', sourcePg]));
  const [dashSource] = JSON.parse(docker(['inspect', sourceDash]));
  assert.equal(pgSource.Config.Labels['botlog.dev-rehearsal'], '1e11ead8');
  assert.equal(dashSource.Config.Labels['botlog.dev-rehearsal'], '1e11ead8');
  const settings = Object.fromEntries(dashSource.Config.Env.map(value => { const i = value.indexOf('='); return [value.slice(0, i), value.slice(i + 1)]; }));
  assert.equal(settings.DISCORD_CLIENT_ID, '734333321231859847'); assert.equal(settings.GUILD_ID, '1223433266237935818');
  assert.equal(new URL(settings.DATABASE_URL).hostname, 'postgres'); assert.equal(new URL(settings.DATABASE_URL).pathname, '/botlog_development');
  assert.ok(pgSource.Config.Env.includes('POSTGRES_DB=botlog_development'));
  docker(['network', 'create', '--internal', '--label', label, prefix]); networkCreated = true;
  const pg = run('postgres', ['--network', prefix, '--network-alias', 'postgres', '--mount', `type=volume,source=${createVolume('postgres')},target=/var/lib/postgresql/data`,
    '-e', 'POSTGRES_USER=fixture_owner', '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=release_snapshot', pgImage, '-c', 'timezone=UTC']);
  await ready(() => docker(['exec', pg, 'pg_isready', '-U', 'fixture_owner', '-d', 'release_snapshot']).includes('accepting'), 'Disposable PostgreSQL did not become ready');
  console.log('CHECK: streaming a read-only development snapshot into isolated PostgreSQL');
  await pipeDocker(['exec', sourcePg, 'sh', '-c', `export PGPASSWORD="$BACKUP_PASSWORD"; exec pg_dump -w -h 127.0.0.1 -U botlog_backup -d botlog_development -Fc --no-owner --no-acl --exclude-table-data='public."Account"' --exclude-table-data='public."Session"' --exclude-table-data='public."VerificationToken"'`],
    ['exec', '-i', pg, 'pg_restore', '-U', 'fixture_owner', '-d', 'release_snapshot', '--clean', '--if-exists', '--no-owner', '--no-acl']);
  report.snapshot = JSON.parse(dbCheck('release_snapshot', 'before'));
  docker(['exec', pg, 'createdb', '-U', 'fixture_owner', '-T', 'release_snapshot', 'release_fixture']);
  const began = Date.now();
  docker(['run', '--rm', '--network', prefix, '--mount', `type=bind,source=${path.join(root, 'prisma')},target=/schema,readonly`,
    '-e', 'DATABASE_URL=' + url('release_fixture'), '-e', 'SHADOW_DB_URL=postgresql://unused@127.0.0.1:1/unused',
    '--entrypoint', 'node', toolsImage, '/app/node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', '/schema/schema.prisma']);
  report.migrationMilliseconds = Date.now() - began;
  dbCheck('release_fixture', 'compare');
  docker(['exec', pg, 'createdb', '-U', 'fixture_owner', 'release_restored']);
  await pipeDocker(['exec', pg, 'pg_dump', '-U', 'fixture_owner', '-d', 'release_snapshot', '-Fc', '--no-owner', '--no-acl'],
    ['exec', '-i', pg, 'pg_restore', '-U', 'fixture_owner', '-d', 'release_restored', '--clean', '--if-exists', '--no-owner', '--no-acl']);
  dbCheck('release_restored', 'compare');
  pass('Read-only development snapshot upgraded without changing original values; pre-upgrade dump restored and compared');
  stage = 'clone sanitization';
  console.log(dbCheck('release_fixture', 'sanitize'));
  docker(['exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'fixture_owner', '-d', 'release_fixture'], { input:
    `CREATE ROLE fixture_app LOGIN PASSWORD '${appPassword}'; GRANT USAGE ON SCHEMA public TO fixture_app;
     GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO fixture_app;
     GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO fixture_app;` });
  let ddlDenied = false;
  try { docker(['exec', '-e', 'PGPASSWORD=' + appPassword, pg, 'psql', '-h', '127.0.0.1', '-U', 'fixture_app', '-d', 'release_fixture',
    '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE TABLE forbidden_schema_change(id int)'], { stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { ddlDenied = true; }
  assert.ok(ddlDenied, 'Application role must not create tables');
  const redisVolume = createVolume('redis'), dataVolume = createVolume('bot-data');
  const redis = run('redis', ['--network', prefix, '--network-alias', 'redis', '--mount', `type=volume,source=${redisVolume},target=/data`,
    'redis:7.4-bookworm', 'redis-server', '--appendonly', 'yes', '--appendfsync', 'always']);
  await ready(() => docker(['exec', redis, 'redis-cli', 'ping']) === 'PONG', 'Disposable Redis did not become ready');
  docker(['run', '--rm', '--network', 'none', '--user', 'root', '--mount', `type=volume,source=${dataVolume},target=/state`,
    '--entrypoint', 'chown', botImage, 'node:node', '/state']);
  docker(['run', '--rm', '--network', 'none', '--mount', `type=volume,source=${dataVolume},target=/state`, '--entrypoint', 'node', botImage,
    '-e', "require('fs').writeFileSync('/state/discord-state.json',JSON.stringify({staffRole:true}))"]);
  const env = ['-e', `DATABASE_URL=postgresql://fixture_app:${appPassword}@postgres:5432/release_fixture?connection_limit=4`, '-e', 'BOT_API_SECRET=' + secret,
    '-e', 'GUILD_ID=323456789012345678', '-e', 'NEXTAUTH_URL=http://127.0.0.1:3901', '-e', 'NEXTAUTH_URL_INTERNAL=http://dashboard:3000',
    '-e', 'API_INTERNAL_URL=http://dashboard:3000', '-e', 'NEXTAUTH_SECRET=synthetic-release-secret',
    '-e', 'DISCORD_CLIENT_ID=923456789012345678', '-e', 'DISCORD_CLIENT_SECRET=synthetic-unused', '-e', 'DISCORD_TOKEN=synthetic-unused',
    '-e', 'DISCORD_BOT_TOKEN=synthetic-unused', '-e', 'NEXT_PUBLIC_INVITE_URL=https://discord.com/'];
  const dashboard = run('dashboard', ['--network', prefix, '--network-alias', 'dashboard', '--mount', mount,
    '--mount', `type=volume,source=${dataVolume},target=/release-state,readonly`, ...env,
    '-e', 'BOTLOG_RELEASE_CHECK=synthetic-discord', '-e', 'NODE_OPTIONS=--require=/checks/release-discord.cjs', dashboardImage]);
  const dashboardReady = () => docker(['exec', dashboard, 'node', '-e', "fetch('http://dashboard:3000/api/health').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"]) === '';
  stage = 'packaged dashboard startup';
  await ready(dashboardReady, 'Packaged dashboard startup failed');
  const worker = phase => {
    const output = docker(['run', '--rm', '--network', prefix, '--mount', mount,
      '--mount', `type=volume,source=${dataVolume},target=/app/packages/bot/data`, ...env,
      '-e', 'BOT_DATA_DIR=/app/packages/bot/data', '-e', 'REDIS_HOST=redis', '-e', 'LAVA_HOST=127.0.0.1', '-e', 'LAVA_PORT=1', '-e', 'LAVA_PASS=synthetic-unused',
      '-e', 'LOG_TO_CONSOLE_ONLY=true',
      '--entrypoint', 'node', botImage, '/checks/release-workers.cjs', phase], { timeout: 120000 });
    console.log(output);
  };
  stage = 'packaged workers: prepare'; worker('prepare');
  verifyOwned(dashboard); verifyOwned(redis);
  docker(['stop', '--time', '30', dashboard, redis]);
  stage = 'packaged workers: outage'; worker('outage');
  docker(['start', redis, dashboard]);
  await ready(() => docker(['exec', redis, 'redis-cli', 'ping']) === 'PONG', 'Redis restart failed');
  await ready(dashboardReady, 'Dashboard restart failed');
  stage = 'packaged workers: resume'; worker('resume');
  pass('Packaged bot workers/dashboard/PostgreSQL/Redis passed restart, messaging, access revocation, alerts and expiry checks');
  report.botImage = botImage; report.dashboardImage = dashboardImage; report.nodeMajor = 22;
}
main().catch(error => {
  // Never serialize child output: the source snapshot can contain private data.
  console.error('Release rehearsal failed during ' + stage + ': ' + (error instanceof assert.AssertionError ? error.message : error.code || error.name));
  const safe = String(error.stderr || '').match(/(?:Database fixture failed:|Release worker check failed:) [^\r\n]+/g);
  if (safe) console.error(safe.join('\n'));
  process.exitCode = 1;
}).finally(() => {
  for (const name of [...containers].reverse()) { verifyOwned(name); docker(['rm', '-f', name]); }
  for (const name of volumes) { verifyOwned(name, 'volume'); docker(['volume', 'rm', name]); }
  if (networkCreated) { verifyOwned(prefix, 'network'); docker(['network', 'rm', prefix]); }
  assert.equal(path.dirname(fs.realpathSync(directory)), fs.realpathSync(os.tmpdir()));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  report.finishedAt = new Date().toISOString(); report.cleanupCompleted = true;
  fs.mkdirSync(path.join(root, 'docs/private'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/private', 'release-check-' + suffix + '.json'), JSON.stringify(report, null, 2));
  console.log('CLEANUP: only labelled release-check containers, volumes, network and temporary files removed');
});
