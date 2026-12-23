// Owner-approved BBC-22 disposable rehearsal only. Never touches production,
// authenticates Discord, modifies PostgreSQL, removes volumes or builds images.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const { raw, composeEnv } = require('./deployment.cjs');
const root = path.resolve(__dirname, '..');
const images = { bot: 'sha256:a3c11a0ce4f31f81bdd63db940e53eab8036ef85a4e178cf05e6d4115ccaecca', dashboard: 'sha256:f28e9efef150064ebd8da9025fa2601def13b6c4d036595c9fce8923509e34df', redis: 'sha256:4fa24486b8bcca8eec45ee0eb166edc674795e53a2b53d1a9ef263eecebaac85' };
const projects = ['bbc22-a', 'bbc22-b', 'bbc22-restore'];
let directory, release;
const started = new Set();
async function docker(args, env = process.env) {
  try { return (await exec('docker', args, { cwd: root, env, windowsHide: true, timeout: 210000, maxBuffer: 8 * 1024 * 1024 })).stdout; }
  catch { throw Error('Docker rehearsal command failed: ' + args.slice(0, 2).join(' ') + ' (private output withheld)'); }
}
function args(project) { return ['compose', '--env-file', process.platform === 'win32' ? 'NUL' : '/dev/null', '-p', project, '-f', path.join(root, 'docker-compose.yml'), '-f', path.join(root, 'docker/release.compose.yml'), '-f', path.join(directory, project + '.json')]; }
async function compose(project, command) { return docker([...args(project), ...command], composeEnv(release, 'development')); }
async function ready(project) {
  const id = (await compose(project, ['ps', '-q', 'bot'])).trim();
  const inspect = JSON.parse(await docker(['inspect', id]))[0];
  assert.equal(inspect.State.Health.Status, 'healthy');
  assert.equal((await docker(['exec', id, 'cat', '/tmp/bbc22-ready'])).trim(), 'ready');
  return id;
}
async function start(project, initialize) {
  fs.writeFileSync(path.join(directory, project + '.json'), JSON.stringify({ services: {
    bot: { command: ['node', '/app/verify-bbc22.cjs'], restart: 'no', environment: { BBC22_INITIALIZE: initialize ? 'yes' : 'no', BBC22_SENTINEL: project === 'bbc22-b' ? 'isolated-b' : 'isolated-a' },
      volumes: [path.join(root, 'docker/verify-bbc22.cjs').replaceAll('\\', '/') + ':/app/verify-bbc22.cjs:ro'],
      healthcheck: { test: ['CMD', 'test', '-f', '/tmp/bbc22-ready'], interval: '2s', timeout: '2s', retries: 30, start_period: '5s' } },
    dashboard: { ports: [{ target: 3000, published: String(project === 'bbc22-a' ? 3002 : project === 'bbc22-b' ? 3003 : 3004), host_ip: '127.0.0.1', protocol: 'tcp' }] }
  } }));
  // Override merge replaces port with !override via a tiny YAML document.
  const overlay = path.join(directory, project + '-port.yml');
  fs.writeFileSync(overlay, 'services:\n  dashboard:\n    ports: !override\n      - "127.0.0.1:' + (project === 'bbc22-a' ? 3002 : project === 'bbc22-b' ? 3003 : 3004) + ':3000"\n');
  // The JSON file intentionally contains no credentials, only probe controls.
  const command = [...args(project), '-f', overlay, 'up', '-d', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', '150'];
  started.add(project);
  await docker(command, composeEnv(release, 'development'));
  return ready(project);
}
(async () => {
  assert.ok(process.argv.includes('--approved-disposable'), 'Explicit owner approval required');
  const resume = process.argv.includes('--resume-snapshot');
  for (const p of projects) {
    if (resume && p !== 'bbc22-restore') {
      assert.equal((await docker(['ps', '--filter', 'label=com.docker.compose.project=' + p, '-q'])).trim(), '', 'Resume requires stopped source projects');
      const volumes = JSON.parse(await docker(['volume', 'inspect', p + '_bot_data', p + '_redis_data']));
      assert.ok(volumes.every(v => v.Labels['com.docker.compose.project'] === p), 'Unowned test volume');
    } else {
      assert.equal((await docker(['ps', '-a', '--filter', 'label=com.docker.compose.project=' + p, '-q'])).trim(), '', 'Existing test project; refuse reuse');
      assert.equal((await docker(['volume', 'ls', '--filter', 'name=' + p + '_', '-q'])).trim(), '', 'Existing test volume; refuse reuse');
    }
  }
  for (const image of Object.values(images)) assert.equal(JSON.parse(await docker(['image', 'inspect', image]))[0].Id, image);
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc22-rehearsal-'));
  fs.writeFileSync(path.join(os.tmpdir(), 'bbc22-rehearsal-path.txt'), directory);
  // Reuse the protected BBC-21 read-only connection; no new credential copying.
  const source = raw(fs.readFileSync(fs.readFileSync(path.join(os.tmpdir(), 'bbc21-compose-path.txt'), 'utf8').trim(), 'utf8'));
  const dashboard = raw(fs.readFileSync(source.DASHBOARD_ENV_FILE, 'utf8'));
  const db = new URL(dashboard.DATABASE_URL);
  assert.equal(db.hostname, 'ep-holy-bird-a17gcbdc-pooler.ap-southeast-1.aws.neon.tech');
  assert.equal(db.searchParams.get('options'), '-c default_transaction_read_only=on');
  release = { botEnvFile: source.BOT_ENV_FILE, dashboardEnvFile: source.DASHBOARD_ENV_FILE, botImage: images.bot, dashboardImage: images.dashboard, redisImage: images.redis, inviteUrl: 'https://discord.com/' };
  console.log('Fresh projects and retained images checked; read-only development database input verified.');
  const first = await start('bbc22-a', !resume), second = await start('bbc22-b', !resume);
  const inspect = JSON.parse(await docker(['inspect', first, second]));
  const volumes = inspect.map(c => c.Mounts.filter(m => m.Type === 'volume').map(m => m.Name));
  assert.equal(volumes.flat().length, new Set(volumes.flat()).size);
  const networks = inspect.map(c => Object.keys(c.NetworkSettings.Networks));
  assert.notEqual(networks[0][0], networks[1][0]);
  assert.equal((await compose('bbc22-a', ['exec', '-T', 'redis', 'redis-cli', 'GET', 'bbc22:sentinel'])).trim(), 'isolated-a');
  assert.equal((await compose('bbc22-b', ['exec', '-T', 'redis', 'redis-cli', 'GET', 'bbc22:sentinel'])).trim(), 'isolated-b');
  console.log('Concurrent synthetic projects: separate networks, volumes, loopback ports and distinct values verified.');
  await compose('bbc22-a', ['stop']);
  const snapshot = path.join(directory, 'snapshot'); fs.mkdirSync(snapshot);
  await docker(['run', '--name', resume ? 'bbc22-snapshot-a-2' : 'bbc22-snapshot-a', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--cap-add', 'DAC_OVERRIDE', '--security-opt', 'no-new-privileges', '--user', '0',
    '--mount', 'type=volume,source=bbc22-a_bot_data,target=/topics,readonly', '--mount', 'type=volume,source=bbc22-a_redis_data,target=/redis,readonly',
    '--mount', 'type=bind,source=' + snapshot + ',target=/backup', '--entrypoint', 'sh', images.bot, '-ceu', 'tar -C /topics -cpf /backup/topics.tar .; tar -C /redis -cpf /backup/redis.tar .']);
  const hashes = Object.fromEntries(['topics.tar', 'redis.tar'].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(snapshot, file))).digest('hex')]));
  const recreated = await start('bbc22-a', false); assert.notEqual(recreated, first);
  console.log('Offline snapshots created; recreated project read retained Redis/topic state.');
  // Fresh empty destination volumes only; original volumes are never overwritten.
  for (const volume of ['bot_data', 'redis_data']) await docker(['volume', 'create', '--label', 'com.docker.compose.project=bbc22-restore', '--label', 'com.docker.compose.volume=' + volume, 'bbc22-restore_' + volume]);
  await docker(['run', '--name', 'bbc22-restore-seed', '--network', 'none', '--read-only', '--security-opt', 'no-new-privileges', '--user', '0',
    '--mount', 'type=volume,source=bbc22-restore_bot_data,target=/topics', '--mount', 'type=volume,source=bbc22-restore_redis_data,target=/redis',
    '--mount', 'type=bind,source=' + snapshot + ',target=/backup,readonly', '--entrypoint', 'sh', images.bot, '-ceu',
    'test -z "$(ls -A /topics)"; test -z "$(ls -A /redis)"; tar -C /topics -xpf /backup/topics.tar; tar -C /redis -xpf /backup/redis.tar']);
  await start('bbc22-restore', false);
  assert.equal((await compose('bbc22-restore', ['exec', '-T', 'redis', 'redis-cli', 'GET', 'bbc22:sentinel'])).trim(), 'isolated-a');
  assert.equal((await compose('bbc22-b', ['exec', '-T', 'redis', 'redis-cli', 'GET', 'bbc22:sentinel'])).trim(), 'isolated-b');
  console.log('Recovered into fresh volumes; restored app client read both values; second project unchanged.');
  fs.writeFileSync(path.join(root, 'docs/bbc22-runtime-evidence.json'), JSON.stringify({ date: '2026-10-16', timezone: 'Asia/Manila', projects, images,
    concurrentSyntheticIsolation: true, distinctRedisAndTopicValues: true, containerRecreationRetainedState: true, offlineArchiveHashes: hashes,
    freshVolumeRecovery: true, unchangedSecondProject: true, database: 'Shared development target with enforced read-only sessions; no production runtime started',
    rollback: 'Blocked: distinct earlier application images are unavailable; no substitute or rebuild',
    postgresqlRestore: 'Not executed: requires an approved disposable PostgreSQL target and explicit write approval' }, null, 2) + '\n');
})().catch(error => { console.error(error instanceof assert.AssertionError ? error.message.split('\n')[0] : error.message); process.exitCode = 1; }).finally(async () => {
  for (const project of started) { try { await compose(project, ['stop']); console.log(project + ': stopped; volumes and archives retained.'); } catch { process.exitCode = 1; console.error(project + ': stop failed; inspect test project locally.'); } }
});
