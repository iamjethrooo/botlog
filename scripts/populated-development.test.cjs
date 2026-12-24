// Upgrades populated, synthetic development data in a throwaway loopback cluster.
// Never loads .env, accepts a database URL, or connects to an existing service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const vm = require('node:vm');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const root = path.resolve(__dirname, '..');
const migration = '20261210000000_community_tools';
const bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.startsWith('PG') && !['DATABASE_URL','SHADOW_DB_URL','NODE_OPTIONS'].includes(key)));
const guildId = '323456789012345678', otherGuildId = '423456789012345678';
const userId = '100000000000000500', channelId = '823456789012345678';
const failures = [];
const modules = new Map();

function load(file) {
  if (modules.has(file)) return modules.get(file);
  const exports = {};
  modules.set(file, exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'packages/api/src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, URL, AbortSignal, process: { env: { GUILD_ID: guildId, DISCORD_TOKEN: 'synthetic', BOT_API_SECRET: 'synthetic' } },
    globalThis: { fetch: async () => { throw Error('Network forbidden in populated database fixture'); } },
    require(id) {
      if (id === 'node:zlib') return require(id);
      if (id === '../guildAccess') return { requireEconomyManager: async () => 'fixture-manager', requireGuildManager: async () => 'fixture-manager' };
      if (id === '../memberAccess') return { sessionUser: ctx => ctx.session.user,
        requireCommunityMember: async ctx => ({ userId: ctx.session.user.discordId, guildId }) };
      if (id === '../guildFeatureHealth') return { fetchGuildChannels: async () => [{ id: channelId, type: 0 }] };
      if (id.startsWith('.')) return load(path.posix.normalize(path.posix.join(path.posix.dirname(file), id + '.ts')));
      if (['@trpc/server','superjson','zod','@bbc-bot/node/colorRoles.cjs'].includes(id)) return require(id);
      throw Error('Unexpected fixture import: ' + id);
    },
  });
  return exports;
}

async function check(name, work) {
  try { await work(); console.log('PASS: ' + name); }
  catch (error) { failures.push(name); console.error('FAIL: ' + name + ': ' + error.message); }
}
const quote = name => '"' + name.replaceAll('"', '""') + '"';
async function fingerprint(prisma, definitions) {
  const result = [];
  for (const table of definitions) {
    const columns = table.columns.map(column => quote(column)).join(',');
    const [row] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::text AS count,
      md5(COALESCE(string_agg(to_jsonb(records)::text, '' ORDER BY to_jsonb(records)::text),'')) AS hash
      FROM (SELECT ${columns} FROM ${quote(table.name)}) records`);
    result.push({ name: table.name, ...row });
  }
  return result;
}

async function main() {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-populated-dev-'));
  const cluster = path.join(directory, 'cluster');
  const schemaDirectory = path.join(directory, 'prisma');
  const run = (name, args, options = {}) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
    { encoding: 'utf8', env, windowsHide: true, timeout: 60000, ...options });
  let started = false, prisma, restored;
  try {
    const socket = net.createServer();
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    run('initdb', ['-D', cluster, '-U', 'development_fixture', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    // Every fixture connection uses loopback TCP; avoid runner-owned socket directories.
    fs.appendFileSync(path.join(cluster, 'postgresql.conf'), "\nunix_socket_directories = ''\n");
    started = true;
    try {
      run('pg_ctl', ['-D', cluster, '-l', path.join(directory, 'postgres.log'), '-o', '-h 127.0.0.1 -c timezone=UTC -p ' + port, '-w', 'start'], { stdio: 'ignore' });
    } catch (error) {
      const log = path.join(directory, 'postgres.log');
      if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8'));
      throw error;
    }
    const url = 'postgresql://development_fixture@127.0.0.1:' + port + '/postgres?connection_limit=4';
    const connection = ['-h','127.0.0.1','-p',String(port),'-U','development_fixture'];
    fs.mkdirSync(path.join(schemaDirectory, 'migrations'), { recursive: true });
    fs.copyFileSync(path.join(root, 'prisma/schema.prisma'), path.join(schemaDirectory, 'schema.prisma'));
    fs.copyFileSync(path.join(root, 'prisma/migrations/migration_lock.toml'), path.join(schemaDirectory, 'migrations/migration_lock.toml'));
    const folders = fs.readdirSync(path.join(root, 'prisma/migrations'), { withFileTypes: true }).filter(entry => entry.isDirectory());
    for (const folder of folders.filter(entry => entry.name < migration)) fs.cpSync(path.join(root, 'prisma/migrations', folder.name),
      path.join(schemaDirectory, 'migrations', folder.name), { recursive: true });
    const deploy = () => execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'),'migrate','deploy'], {
      cwd: directory, env: { ...env, DATABASE_URL: url, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' },
      windowsHide: true, timeout: 60000, stdio: 'ignore',
    });
    deploy();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$executeRawUnsafe(`INSERT INTO "User" (id,"discordId",name,cash)
      SELECT 'fixture-user-'||n, (100000000000000000::bigint+n)::text, 'Synthetic member '||n,
        CASE WHEN n % 17 = 0 THEN -n ELSE 1000+n END FROM generate_series(1,500) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Guild" (id,name,"ownerId",bank)
      VALUES ('${guildId}','Synthetic community','100000000000000001',10000),
        ('${otherGuildId}','Other synthetic community','100000000000000002',5000)`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Item" (name,"buyPrice",stock,stackable)
      SELECT 'Populated item '||n, n*5, CASE WHEN n%3=0 THEN -1 ELSE 50 END, true FROM generate_series(1,120) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Inventory" ("userId","itemId",amount)
      SELECT (100000000000000000::bigint+n)::text, i, 1+n%5 FROM generate_series(1,500) n CROSS JOIN generate_series(1,3) i`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Setting" ("guildId","settingKey","settingValue") VALUES
      ('${guildId}','startingCash','1000'),('${guildId}','dailyReward','25'),('${guildId}','roleIdInmate','${channelId}')`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Giveaway" ("giveawayId",prize,"hostId","guildId","channelId",ended,"entryFeeCoins","startedAt","endsAtTimestamp")
      SELECT 'fixture-giveaway-'||n,'Synthetic prize '||n,'100000000000000001','${guildId}','${channelId}',n%2=0,n%4,
        now()-interval '7 days',now()+interval '1 day' FROM generate_series(1,100) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "GiveawayEntry" ("giveawayId","userId")
      SELECT 'fixture-giveaway-'||n, (100000000000000000::bigint+i)::text FROM generate_series(1,100) n CROSS JOIN generate_series(1,10) i`);
    await prisma.$executeRawUnsafe(`INSERT INTO "ScheduledPost" (id,"ownerDiscordId",kind,title,content,"guildId","channelId","nextAt",enabled,"createdAt","updatedAt")
      SELECT 'fixture-post-'||lpad(n::text,4,'0'),(100000000000000001::bigint+n%500)::text,
        CASE WHEN n%4=0 THEN 'ANNOUNCEMENT' ELSE 'REMINDER' END,'Synthetic schedule '||n,'Synthetic text',
        CASE WHEN n%4=0 THEN '${guildId}' ELSE NULL END,CASE WHEN n%4=0 THEN '${channelId}' ELSE NULL END,
        now()+interval '1 day',n<=30,'2000-01-01'::timestamp+n*interval '1 second','2000-01-01'
        FROM generate_series(1,1000) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "ScheduledDelivery" (id,"scheduleId","occurrenceAt",status,"updatedAt")
      SELECT 'fixture-delivery-'||lpad(n::text,4,'0'),'fixture-post-'||lpad(n::text,4,'0'),now()-interval '1 day',
        CASE WHEN n%25=0 THEN 'UNCERTAIN' WHEN n%29=0 THEN 'FAILED' ELSE 'SENT' END,'2000-01-01'
        FROM generate_series(1,1000) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "RecoveryAction" (id,"guildId","userDiscordId",kind,status,"roleId","updatedAt")
      SELECT 'fixture-recovery-'||n,'${guildId}',(100000000000000001::bigint+n)::text,'ROLE_DELIVERY',
        CASE WHEN n%2=0 THEN 'DONE' ELSE 'FAILED' END,'${channelId}',now() FROM generate_series(1,120) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "EconomyOperation" ("eventId",kind,"userDiscordId",result,"createdAt")
      SELECT 'fixture-operation-'||n,'message_reward',(100000000000000001::bigint+n%500)::text,
        jsonb_build_object('status','awarded','amount',1),now()-interval '7 days' FROM generate_series(1,6000) n`);
    await prisma.$executeRawUnsafe(`INSERT INTO "Account" (id,"userId",type,provider,"providerAccountId",access_token)
      SELECT 'fixture-account-'||n,'fixture-user-'||n,'oauth','discord',(100000000000000000::bigint+n)::text,'synthetic-token'
      FROM generate_series(1,500) n`);
    const definitions = await prisma.$queryRawUnsafe(`SELECT table_name::text AS name,array_agg(column_name::text ORDER BY ordinal_position) AS columns
      FROM information_schema.columns WHERE table_schema='public' AND table_name<>'_prisma_migrations' GROUP BY table_name ORDER BY table_name`);
    const before = await fingerprint(prisma, definitions);
    const archive = path.join(directory, 'populated-before-upgrade.dump');
    run('pg_dump', [...connection,'-d','postgres','-Fc','--no-owner','--no-acl','-f',archive]);
    fs.cpSync(path.join(root, 'prisma/migrations', migration), path.join(schemaDirectory, 'migrations', migration), { recursive: true });
    deploy();
    await check('populated migration preserves every pre-existing row and column value', async () => {
      assert.deepEqual(await fingerprint(prisma, definitions), before);
      assert.equal(await prisma.staffGrant.count(), 0);
      assert.equal(await prisma.quest.count(), 0);
      assert.equal(await prisma.recoveryAction.count({ where: { expiresAt: { not: null } } }), 0);
    });
    await check('database audit migration rejects unknown states atomically and preserves populated data after review', async () => {
      const auditMigration = '20261212000000_database_audit_fixes';
      const firstPost = await prisma.scheduledPost.findFirst();
      await prisma.scheduledDelivery.create({ data: { id: 'audit-invalid-state', scheduleId: firstPost.id,
        occurrenceAt: new Date('2001-01-01T00:00:00Z'), status: 'SNET' } });
      fs.cpSync(path.join(root, 'prisma/migrations', auditMigration), path.join(schemaDirectory, 'migrations', auditMigration), { recursive: true });
      assert.throws(deploy);
      const [indexes] = await prisma.$queryRaw`SELECT to_regclass('public."WalletEntry_guildId_createdAt_idx"')::text AS name`;
      assert.equal(indexes.name, null, 'Failed validation rolls back preceding DDL');
      assert.equal((await prisma.scheduledDelivery.findUnique({ where: { id: 'audit-invalid-state' } })).status, 'SNET');
      // Explicit synthetic operator review, not a migration silently guessing an outcome.
      await prisma.scheduledDelivery.update({ where: { id: 'audit-invalid-state' }, data: { status: 'FAILED' } });
      const currentDefinitions = await prisma.$queryRaw`SELECT table_name::text AS name,array_agg(column_name::text ORDER BY ordinal_position) AS columns
        FROM information_schema.columns WHERE table_schema='public' AND table_name<>'_prisma_migrations' GROUP BY table_name ORDER BY table_name`;
      const reviewed = await fingerprint(prisma, currentDefinitions);
      execFileSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'resolve', '--rolled-back', auditMigration], {
        cwd: directory, env: { ...env, DATABASE_URL: url, SHADOW_DB_URL: 'postgresql://unused@127.0.0.1:1/unused' }, windowsHide: true, timeout: 60000, stdio: 'ignore',
      });
      deploy();
      assert.deepEqual(await fingerprint(prisma, currentDefinitions), reviewed);
    });
    await check('Wrapped migration preserves existing source data and starts explicit coverage without guessing history', async () => {
      const wrappedMigration = '20261213000000_bbc_wrapped_tracking';
      await prisma.$executeRaw`INSERT INTO "CommunityEvent" (id,"guildId",title,description,"startsAt")
        VALUES ('pre-wrapped-event',${guildId},'Pre-tracking','','2025-12-31T00:00:00Z')`;
      await prisma.$executeRaw`INSERT INTO "EventRsvp" ("eventId","userDiscordId",response,"attendedAt","updatedAt")
        VALUES ('pre-wrapped-event',${userId},'GOING','2025-12-31T00:00:00Z',CURRENT_TIMESTAMP)`;
      await prisma.$executeRaw`INSERT INTO "CommunityGoal" (id,"guildId",title,description,target,contributed,"achievedAt")
        VALUES ('pre-wrapped-goal',${guildId},'Pre-tracking','',10,10,'2025-12-31')`;
      const oldDefinitions = await prisma.$queryRaw`SELECT table_name::text AS name,array_agg(column_name::text ORDER BY ordinal_position) AS columns
        FROM information_schema.columns WHERE table_schema='public' AND table_name<>'_prisma_migrations' GROUP BY table_name ORDER BY table_name`;
      const oldData = await fingerprint(prisma, oldDefinitions);
      fs.cpSync(path.join(root, 'prisma/migrations', wrappedMigration), path.join(schemaDirectory, 'migrations', wrappedMigration), { recursive: true });
      deploy();
      assert.deepEqual(await fingerprint(prisma, oldDefinitions), oldData);
      assert.equal(await prisma.wrappedEvent.count(), 0);
      assert.equal(await prisma.wrappedCoverage.count(), 1);
      await prisma.communityEvent.update({ where: { id: 'pre-wrapped-event' }, data: { cancelled: true } });
      await prisma.communityGoal.update({ where: { id: 'pre-wrapped-goal' }, data: { achievedAt: null } });
      assert.equal(await prisma.wrappedEvent.count(), 0, 'Old attendance/completions were never included and must not be subtracted');
      await prisma.communityGoal.delete({ where: { id: 'pre-wrapped-goal' } });
    });
    await check('Reconciliation migration preserves source data and leaves baseline capture to the operator', async () => {
      const reconciliationMigration = '20261214000000_wallet_reconciliation';
      const oldDefinitions = await prisma.$queryRaw`SELECT table_name::text AS name,array_agg(column_name::text ORDER BY ordinal_position) AS columns
        FROM information_schema.columns WHERE table_schema='public' AND table_name<>'_prisma_migrations' GROUP BY table_name ORDER BY table_name`;
      const oldData = await fingerprint(prisma, oldDefinitions);
      fs.cpSync(path.join(root, 'prisma/migrations', reconciliationMigration), path.join(schemaDirectory, 'migrations', reconciliationMigration), { recursive: true });
      deploy();
      assert.deepEqual(await fingerprint(prisma, oldDefinitions), oldData);
      assert.equal(await prisma.walletBaselineCapture.count(), 0);
      assert.equal(await prisma.walletBaseline.count(), 0);
      assert.equal(await prisma.walletReconciliationRun.count(), 0);
    });
    console.log('DATA: 500 members, 120 items, 1,500 inventory rows, 1,000 giveaway tickets, 1,000 schedules, 1,000 deliveries and 6,000 operation records populated before upgrade.');
    const context = { prisma, session: { user: { id: 'fixture-user-500', discordId: userId, name: 'Synthetic member' } }, botAuthenticated: true };
    const events = load('routers/events.ts').eventsRouter.createCaller(context);
    const quests = load('routers/quests.ts').questsRouter.createCaller(context);
    const schedules = load('routers/schedule.ts').scheduleRouter.createCaller(context);
    const eventDraft = { guildId, requestId: '20000000-0000-4000-8000-000000000001', title: 'Concurrent event', description: '',
      startsAt: new Date(Date.now()+3600000), capacity: 10, channelId: null, reminderMinutes: 60 };
    await check('concurrent event creation returns the original saved result to both callers', async () => {
      let reads = 0, release;
      const gate = new Promise(resolve => { release = resolve; });
      const db = new Proxy(prisma, { get(target, key) {
        if (key === 'communityEvent') return { findUnique: async args => {
          const result = await target.communityEvent.findUnique(args);
          if (++reads === 2) release();
          if (reads <= 2) await gate;
          return result;
        } };
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
      } });
      const caller = load('routers/events.ts').eventsRouter.createCaller({ ...context, prisma: db });
      const results = await Promise.all([caller.create(eventDraft),caller.create(eventDraft)]);
      assert.equal(results[0].id, results[1].id);
      assert.equal(await prisma.communityEvent.count({ where: { id: eventDraft.requestId } }), 1);
    });
    await check('repeating an attendance confirmation preserves the original attendance timestamp', async () => {
      const event = await events.create({ ...eventDraft, requestId: '20000000-0000-4000-8000-000000000002' });
      await events.rsvp({ id:event.id,response:'GOING' });
      await prisma.communityEvent.update({ where:{id:event.id},data:{startsAt:new Date(Date.now()-3600000)} });
      const original = new Date(Date.now()-600000);
      await prisma.eventRsvp.update({ where:{eventId_userDiscordId:{eventId:event.id,userDiscordId:userId}},data:{attendedAt:original} });
      await events.attendance({ guildId,id:event.id,userId,attended:true });
      assert.equal((await prisma.eventRsvp.findUnique({ where:{eventId_userDiscordId:{eventId:event.id,userDiscordId:userId}} })).attendedAt.getTime(), original.getTime());
    });
    await check('an expired quest creation request still replays its saved result', async () => {
      const id = '20000000-0000-4000-8000-000000000003';
      const data = { guildId,title:'Expired saved quest',description:'',metric:'DAILY_CLAIMS',target:1,reward:0,maxClaims:100,endsAt:new Date(Date.now()-60000) };
      await prisma.quest.create({ data:{id,...data,startsAt:new Date(Date.now()-3600000)} });
      assert.equal((await quests.create({ requestId:id,...data })).id,id);
    });
    await check('a delivered one-time schedule creation still replays after its scheduled time', async () => {
      const id = '20000000-0000-4000-8000-000000000007';
      const nextAt = new Date(Date.now()-60000);
      const draft = { title:'Saved one-time reminder',content:'',timeZone:'UTC',nextAt,repeatMinutes:null,enabled:true };
      await prisma.scheduledPost.create({data:{id,ownerDiscordId:userId,kind:'REMINDER',...draft,enabled:false}});
      assert.equal((await schedules.saveReminder({requestId:id,...draft})).id,id);
      await assert.rejects(schedules.saveReminder({id,...draft}),{code:'BAD_REQUEST'});
      await assert.rejects(schedules.saveReminder({requestId:'20000000-0000-4000-8000-000000000008',...draft}),{code:'BAD_REQUEST'});
    });
    await check('pagination keeps the next eligible row when the previous cursor is cancelled', async () => {
      await prisma.scheduledPost.createMany({ data:Array.from({length:30},(_,i)=>({id:'review-page-'+String(i).padStart(2,'0'),ownerDiscordId:userId,
        kind:'REMINDER',title:'Paging fixture',content:'',enabled:true,nextAt:new Date(Date.now()+3600000),createdAt:new Date('2002-01-01')})) });
      const page = await schedules.list({});
      await schedules.cancel({ id:page.posts[24].id });
      const next = await schedules.list({ cursor:page.nextCursor });
      assert.equal(next.posts.length,5);
    });
    await check('reactivating a stopped reminder cannot exceed the 100-active limit', async () => {
      const owner = '100000000000000499';
      const caller = load('routers/schedule.ts').scheduleRouter.createCaller({ ...context,session:{user:{...context.session.user,discordId:owner}} });
      await prisma.scheduledPost.updateMany({ where:{ownerDiscordId:owner},data:{enabled:false} });
      await prisma.scheduledPost.createMany({ data:Array.from({length:101},(_,i)=>({id:'review-quota-'+i,ownerDiscordId:owner,
        kind:'REMINDER',title:'Quota fixture',content:'',enabled:i<100,nextAt:new Date(Date.now()+3600000)})) });
      await assert.rejects(caller.saveReminder({id:'review-quota-100',title:'Quota fixture',content:'',timeZone:'Asia/Manila',nextAt:new Date(Date.now()+3600000),enabled:true,repeatMinutes:null}),{code:'BAD_REQUEST'});
    });
    await check('wallet-backed quest progress excludes other guilds and unattributed legacy operations', async () => {
      const id = '20000000-0000-4000-8000-000000000004';
      const quest = await prisma.quest.create({ data:{id,guildId,title:'Guild-scoped chat',description:'',metric:'CHAT_REWARDS',target:10,startsAt:new Date(Date.now()-60000)} });
      for (const [index,origin] of [guildId,otherGuildId,null].entries()) await prisma.$transaction(async tx => {
        if(origin) await tx.$executeRaw`SELECT set_config('botlog.wallet_context', ${JSON.stringify({kind:'message_reward',guildId:origin,eventId:'review-chat-'+index})},true)`;
        await tx.user.update({where:{discordId:userId},data:{cash:{increment:1}}});
        await tx.economyOperation.create({data:{kind:'message_reward',eventId:'review-chat-'+index,userDiscordId:userId,result:{status:'awarded',amount:1}}});
      });
      assert.equal(await load('questProgress.ts').questProgress(prisma,quest,userId),1);
    });
    await check('malformed legacy reward JSON does not break quest progress', async () => {
      const quest = await prisma.quest.findUnique({where:{id:'20000000-0000-4000-8000-000000000004'}});
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('botlog.wallet_context', ${JSON.stringify({kind:'message_reward',guildId,eventId:'review-malformed'})},true)`;
        await tx.user.update({where:{discordId:userId},data:{cash:{increment:1}}});
        await tx.economyOperation.create({data:{kind:'message_reward',eventId:'review-malformed',userDiscordId:userId,result:{status:'awarded',amount:'unreadable'}}});
      });
      assert.equal(await load('questProgress.ts').questProgress(prisma,quest,userId),1);
    });
    await check('re-enabling an RSVP reminder cannot bypass the personal reminder limit', async () => {
      const event = await events.create({ ...eventDraft,requestId:'20000000-0000-4000-8000-000000000005' });
      await events.rsvp({id:event.id,response:'GOING',remindMe:true});
      await events.rsvp({id:event.id,response:'GOING',remindMe:false});
      await prisma.scheduledPost.updateMany({where:{ownerDiscordId:userId,kind:'REMINDER'},data:{enabled:false}});
      await prisma.scheduledPost.createMany({data:Array.from({length:100},(_,i)=>({id:'review-rsvp-limit-'+i,ownerDiscordId:userId,
        kind:'REMINDER',title:'RSVP quota',content:'',enabled:true,nextAt:new Date(Date.now()+3600000)}))});
      await assert.rejects(events.rsvp({id:event.id,response:'GOING',remindMe:true}),{code:'BAD_REQUEST'});
      assert.equal((await prisma.eventRsvp.findUnique({where:{eventId_userDiscordId:{eventId:event.id,userDiscordId:userId}}})).remindMe,false);
    });
    await check('paused announcements and event announcements share the 100-active limit', async () => {
      await prisma.scheduledPost.updateMany({where:{guildId,kind:'ANNOUNCEMENT'},data:{enabled:false}});
      await prisma.scheduledPost.createMany({data:Array.from({length:101},(_,i)=>({id:'review-announcement-limit-'+i,ownerDiscordId:userId,guildId,channelId,
        kind:'ANNOUNCEMENT',title:'Announcement quota',content:'',enabled:i<100,nextAt:new Date(Date.now()+3600000)}))});
      await assert.rejects(schedules.saveAnnouncement({guildId,channelId,id:'review-announcement-limit-100',title:'Quota fixture',content:'',timeZone:'UTC',
        nextAt:new Date(Date.now()+3600000),enabled:true,repeatMinutes:null}),{code:'BAD_REQUEST'});
      await assert.rejects(events.create({...eventDraft,requestId:'20000000-0000-4000-8000-000000000006',channelId}),{code:'BAD_REQUEST'});
      assert.equal(await prisma.communityEvent.count({where:{id:'20000000-0000-4000-8000-000000000006'}}),0);
    });
    await check('resuming paused quests respects the active limit and rejects expired quests', async () => {
      await prisma.quest.updateMany({where:{guildId},data:{enabled:false}});
      await prisma.quest.createMany({data:Array.from({length:21},(_,i)=>({id:'review-quest-limit-'+i,guildId,title:'Quest quota',description:'',
        metric:'DAILY_CLAIMS',target:1,enabled:i<20}))});
      await assert.rejects(quests.setEnabled({guildId,id:'review-quest-limit-20',enabled:true}),{code:'BAD_REQUEST'});
      await quests.setEnabled({guildId,id:'review-quest-limit-0',enabled:false});
      await quests.setEnabled({guildId,id:'review-quest-limit-20',enabled:true});
      await assert.rejects(quests.setEnabled({guildId,id:'20000000-0000-4000-8000-000000000003',enabled:true}),{code:'BAD_REQUEST'});
    });
    await check('new message reward operations record the originating guild for quest progress', async () => {
      await prisma.setting.createMany({data:[{guildId,settingKey:'minCashPerChat',settingValue:'1'},{guildId,settingKey:'maxCashPerChat',settingValue:'1'},
        {guildId,settingKey:'interval',settingValue:'0'}]});
      const users = load('routers/user.ts').userRouter.createCaller(context);
      const result = await users.claimMessageReward({guildId,userId,name:'Synthetic member',messageId:'923456789012345678'});
      assert.equal(result.status,'awarded');
      const entries = await prisma.walletEntry.findMany({where:{eventId:'923456789012345678',kind:'message_reward'}});
      assert.equal(entries.length,1); assert.equal(entries[0].guildId,guildId);
    });
    await check('jail compensation distinguishes bail from a newer sentence requiring the same role', async () => {
      const recoveries = load('routers/recovery.ts').recoveryRouter.createCaller(context);
      const lastHeistAt = new Date();
      const oldDeadline = new Date(lastHeistAt.getTime()+300000), newDeadline = new Date(lastHeistAt.getTime()+600000);
      await prisma.user.update({where:{discordId:userId},data:{lastHeistAt,jailDurationSeconds:300}});
      await prisma.recoveryAction.create({data:{id:'review-old-jail',guildId,userDiscordId:userId,roleId:channelId,kind:'JAIL_ROLE',expiresAt:oldDeadline}});
      assert.equal(await recoveries.jailEligible({id:'review-old-jail'}),true);
      assert.equal(await recoveries.jailRoleRequired({id:'review-old-jail'}),true);
      await prisma.user.update({where:{discordId:userId},data:{jailDurationSeconds:600}});
      await prisma.recoveryAction.create({data:{id:'review-new-jail',guildId,userDiscordId:userId,roleId:channelId,kind:'JAIL_ROLE',expiresAt:newDeadline}});
      assert.equal(await recoveries.jailEligible({id:'review-old-jail'}),false);
      assert.equal(await recoveries.jailRoleRequired({id:'review-old-jail'}),true);
      await prisma.recoveryAction.create({data:{id:'review-stale-bail',guildId,userDiscordId:userId,roleId:channelId,kind:'BAIL_ROLE'}});
      assert.equal(await recoveries.jailRoleRequired({id:'review-stale-bail'}),true);
      await prisma.user.update({where:{discordId:userId},data:{jailDurationSeconds:0}});
      assert.equal(await recoveries.jailRoleRequired({id:'review-old-jail'}),false);
      assert.equal(await recoveries.jailRoleRequired({id:'review-stale-bail'}),false);
    });
    await check('expired release is durable, free, replay-safe and refuses superseded deadlines', async () => {
      const recovery=load('routers/recovery.ts').recoveryRouter.createCaller(context);
      const payment=load('routers/economyPayment.ts').economyPaymentRouter.createCaller(context);
      const lastHeistAt=new Date(Date.now()-60000),expectedReleaseAt=new Date(lastHeistAt.getTime()+1000);
      await prisma.user.update({where:{discordId:userId},data:{lastHeistAt,jailDurationSeconds:1}});
      const before=await prisma.user.findUnique({where:{discordId:userId}});
      const input={guildId,userId,roleId:channelId,expectedReleaseAt};
      const results=await Promise.all([recovery.queueJailRelease(input),recovery.queueJailRelease(input)]);
      assert.ok(results.every(row=>row.queued));
      const id=`expiry:${guildId}:${userId}:${channelId}:${expectedReleaseAt.getTime()}`;
      assert.equal(await prisma.recoveryAction.count({where:{id}}),1);
      const expired=await payment.payBail({guildId,userId});
      assert.equal(expired.status,'expired');assert.ok(expired.deliveryId);
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:expired.deliveryId}})).amount,0);
      assert.equal((await prisma.user.findUnique({where:{discordId:userId}})).cash,before.cash);
      await prisma.recoveryAction.update({where:{id},data:{status:'RESOLVED'}});
      assert.equal((await recovery.queueJailRelease(input)).queued,false);
      await prisma.user.update({where:{discordId:userId},data:{lastHeistAt:new Date(),jailDurationSeconds:600}});
      assert.equal((await recovery.queueJailRelease(input)).queued,false);
      assert.equal(await recovery.jailRoleRequired({id:expired.deliveryId}),true,'Legacy active terms still require the configured role');
      await prisma.user.update({where:{discordId:userId},data:{lastHeistAt:null}});
      await assert.rejects(recovery.queueJailRelease(input),{code:'BAD_REQUEST'});
    });
    await check('event and goal pages keep every remaining row when the cursor leaves the list', async () => {
      await prisma.communityEvent.updateMany({where:{guildId},data:{cancelled:true}});
      await prisma.communityEvent.createMany({data:Array.from({length:30},(_,i)=>({id:'review-event-page-'+String(i).padStart(2,'0'),guildId,
        title:'Event page',description:'',startsAt:new Date(Date.now()+3600000),capacity:0}))});
      const page = await events.list({guildId});
      await events.cancel({guildId,id:page.events[24].id});
      assert.equal((await events.list({guildId,cursor:page.nextCursor})).events.length,5);
      const goals = load('routers/community.ts').communityRouter.createCaller(context);
      await prisma.communityGoal.createMany({data:Array.from({length:30},(_,i)=>({id:'review-goal-page-'+String(i).padStart(2,'0'),guildId,
        title:'Goal page',description:'',target:100,enabled:true,createdAt:new Date('2001-01-01')}))});
      const goalPage = await goals.listGoals({guildId});
      await prisma.communityGoal.update({where:{id:goalPage.goals[24].id},data:{enabled:false}});
      assert.equal((await goals.listGoals({guildId,cursor:goalPage.nextCursor})).goals.length,5);
    });
    await check('attention pagination retains its boundary when a reviewed row gets a newer timestamp', async () => {
      await prisma.recoveryAction.updateMany({where:{guildId},data:{status:'DONE'}});
      await prisma.recoveryAction.createMany({data:Array.from({length:30},(_,i)=>({id:'review-attention-page-'+String(i).padStart(2,'0'),guildId,
        userDiscordId:userId,kind:'ROLE_DELIVERY',status:'FAILED',updatedAt:new Date('2001-01-01')}))});
      const attention = load('routers/attention.ts').attentionRouter.createCaller(context);
      const page = await attention.list({guildId,source:'roles'});
      await attention.close({guildId,source:'roles',id:page.items[24].id,note:'Synthetic reviewed record'});
      const next = await attention.list({guildId,source:'roles',cursor:page.nextCursor});
      assert.equal(next.items.length,5);
      assert.equal(new Set([...page.items,...next.items].map(row=>row.id)).size,30);
      await assert.rejects(attention.list({guildId,source:'roles',cursor:'invalid-json'}),{code:'BAD_REQUEST'});
    });
    run('createdb',[...connection,'fixture_restore']);
    run('pg_restore',[...connection,'-d','fixture_restore','--no-owner','--no-acl',archive],{stdio:'ignore'});
    restored = new PrismaClient({datasources:{db:{url:url.replace('/postgres?','/fixture_restore?')}}});
    await check('pre-upgrade backup restores the populated previous schema and data', async () => {
      assert.deepEqual(await fingerprint(restored,definitions),before);
      const tables = await restored.$queryRaw`SELECT to_regclass('public."CommunityEvent"')::text AS name`;
      assert.equal(tables[0].name,null);
    });
    if(failures.length) throw Error(failures.length+' populated-development checks failed: '+failures.join('; '));
  } finally {
    if(restored) await restored.$disconnect();
    if(prisma) await prisma.$disconnect();
    if(started && fs.existsSync(path.join(cluster,'postmaster.pid'))) run('pg_ctl',['-D',cluster,'-m','fast','-w','stop'],{stdio:'ignore'});
    const resolved = fs.realpathSync(directory);
    assert.equal(path.dirname(resolved),tempRoot); assert.equal(resolved,directory);
    fs.rmSync(resolved,{recursive:true,force:true,maxRetries:20,retryDelay:100});
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
