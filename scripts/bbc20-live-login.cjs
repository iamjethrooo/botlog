// Approved BBC-20 development OAuth smoke: bounded reads; server writes only via NextAuth.
// No production target, bot startup, migrations or automatic record cleanup.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const expected = { app: '734333321231859847', discordId: '496523098439548929', endpoint: 'ep-holy-bird-a17gcbdc', origin: 'http://127.0.0.1:3001' };
const statePath = path.join(__dirname, 'bbc20-live-login-state.json');
const mode = process.argv[2] || 'preflight';
assert.ok(['preflight', 'serve', 'bot-http', 'login1', 'logout1', 'login2', 'logout2'].includes(mode), 'Unknown phase');
const env = require('dotenv').parse(fs.readFileSync(path.join(root, '.env')));
const dashboardEnv = require('dotenv').parse(fs.readFileSync(path.join(root, 'packages/dashboard/.env')));
let database;
try { database = new URL(env.DATABASE_URL); } catch { throw new Error('Invalid development database configuration'); }
assert.equal(database.hostname, expected.endpoint + '-pooler.ap-southeast-1.aws.neon.tech', 'Refusing a non-development database');
assert.equal(database.pathname, '/neondb', 'Unexpected development database');
for (const key of ['DATABASE_URL', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'NEXTAUTH_URL', 'NEXTAUTH_URL_INTERNAL', 'API_INTERNAL_URL']) {
  assert.ok(env[key] === dashboardEnv[key], 'Development env copies differ: ' + key);
}
assert.equal(env.DISCORD_CLIENT_ID, expected.app, 'Refusing another Discord application');
for (const key of ['NEXTAUTH_URL', 'NEXTAUTH_URL_INTERNAL', 'API_INTERNAL_URL']) assert.equal(env[key], expected.origin, 'Unexpected URL: ' + key);
assert.ok(!env.AUTH_TRUST_HOST && !env.VERCEL && !process.env.AUTH_TRUST_HOST && !process.env.VERCEL, 'Unexpected host-trust override');
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sources = ['packages/dashboard/src/pages/api/auth/[...nextauth].ts', 'packages/dashboard/src/server/discord-identity.ts', 'packages/dashboard/src/env/schema.mjs', 'scripts/dashboard-local.cjs'];
const hashes = Object.fromEntries(sources.map(file => [file, digest(fs.readFileSync(path.join(root, file), 'utf8'))]));

if (mode === 'bot-http') {
  const vm = require('node:vm');
  const ts = require('typescript');
  Object.assign(process.env, env);
  const exports = {};
  const source = path.join(root, 'packages/bot/src/trpc.ts');
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
  } }).outputText, { exports, process, __dirname: path.dirname(source), require(id) {
    assert.ok(['@trpc/client', '@trpc/client/links/httpLink', '@bbc-bot/node/api-url.cjs', 'superjson', 'node-fetch', 'dotenv', 'path'].includes(id), 'Unexpected client import');
    return require(id);
  } });
  exports.trpcNode.user.getUserById.query({ id: expected.discordId }).then(({ user }) => {
    assert.equal(user.discordId, expected.discordId, 'HTTP returned a different identity');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(user.id, state.baseline.userId, 'Bot HTTP returned a different User ID');
    state.botHttp = { at: new Date().toISOString(), route: 'user.getUserById', correctIdentity: true, sessionCookie: false };
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
    console.log('Verified actual bot HTTP client -> configured local dashboard API -> approved development user (read-only, no session cookie)');
  }).catch(() => { console.error('BBC-20 bot HTTP read-only check failed'); process.exitCode = 1; });
} else if (mode === 'serve') {
  assert.ok(process.argv.includes('--approved-dev-test'), 'Explicit approval flag required');
  const baseline = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.deepEqual(baseline.expected, expected, 'Baseline target mismatch');
  assert.deepEqual(baseline.hashes, hashes, 'Source changed after preflight');
  const child = spawn(process.execPath, [path.join(root, 'scripts/dashboard-local.cjs'), 'dev'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...env, NEXT_TELEMETRY_DISABLED: '1' }
  });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } }, log: [] });
  (async () => {
    const snapshot = await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 15000');
      const user = await tx.user.findUnique({ where: { discordId: expected.discordId }, include: {
        items: { orderBy: { itemId: 'asc' } }, guilds: { orderBy: { id: 'asc' } }, reminders: { orderBy: { id: 'asc' } }
      } });
      const accounts = await tx.account.findMany({ where: { provider: 'discord', providerAccountId: expected.discordId }, select: {
        id: true, userId: true, expires_at: true, access_token: true
      } });
      const sessions = user ? await tx.session.findMany({ where: { userId: user.id }, select: { id: true, expires: true }, orderBy: { id: 'asc' } }) : [];
      return {
        userExists: !!user, userId: user?.id ?? null, userHash: digest(user),
        inventoryRows: user?.items.length ?? 0, ownedGuildRows: user?.guilds.length ?? 0, reminderRows: user?.reminders.length ?? 0,
        accounts: accounts.map(a => ({ id: a.id, userId: a.userId, expires_at: a.expires_at, hasAccessToken: !!a.access_token })), sessions
      };
    }, { timeout: 20000, maxWait: 10000, isolationLevel: 'RepeatableRead' });
    if (mode === 'preflight') {
      assert.ok(!fs.existsSync(statePath), 'Refusing to overwrite the existing baseline');
      fs.writeFileSync(statePath, JSON.stringify({ expected, hashes, baseline: snapshot, phases: [] }, null, 2) + '\n');
      console.log(JSON.stringify({ phase: mode, developmentTargetVerified: true, userExists: snapshot.userExists,
        existingAccounts: snapshot.accounts.length, existingSessions: snapshot.sessions.length,
        inventoryRows: snapshot.inventoryRows, ownedGuildRows: snapshot.ownedGuildRows, reminderRows: snapshot.reminderRows }));
    } else {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.deepEqual(state.expected, expected, 'Target changed'); assert.deepEqual(state.hashes, hashes, 'Source changed');
      const baseline = state.baseline;
      if (baseline.userExists) {
        assert.equal(snapshot.userId, baseline.userId, 'Existing User ID changed');
        assert.equal(snapshot.userHash, baseline.userHash, 'Existing user/economy/relations changed');
      }
      assert.equal(snapshot.accounts.length, 1, 'Expected one linked Discord account');
      assert.equal(snapshot.accounts[0].userId, snapshot.userId, 'Account attached to another identity');
      assert.ok(snapshot.accounts[0].hasAccessToken && snapshot.accounts[0].expires_at > Date.now() / 1000, 'Missing/expired access token');
      for (const previous of baseline.sessions) assert.ok(snapshot.sessions.some(s => s.id === previous.id), 'A previous session was lost');
      const activeTestSession = mode.startsWith('login');
      assert.equal(snapshot.sessions.length, baseline.sessions.length + Number(activeTestSession), 'Unexpected session count');
      if (state.phases.length) assert.equal(snapshot.accounts[0].id, state.phases[0].accountId, 'Account duplicated/replaced');
      state.phases.push({ phase: mode, at: new Date().toISOString(), userHash: snapshot.userHash,
        accountId: snapshot.accounts[0].id, sessionCount: snapshot.sessions.length, preserved: true });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
      console.log(JSON.stringify({ phase: mode, originalUserAndEconomyAndRelationsPreserved: true,
        linkedAccountCount: 1, activeTestSessionCount: Number(activeTestSession), previousSessionsPreserved: true }));
    }
  })().catch(error => { console.error('BBC-20 read-only verification failed: ' + (error.code || error.message)); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
