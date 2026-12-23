// Opt-in live verification of the allowlisted development Discord application.
// All database writes use a newly created loopback PostgreSQL cluster. Never
// starts the full bot, registers commands, or reads an application database URL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync, spawn } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const { parse } = require('dotenv');
const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js');
const { createTRPCProxyClient, httpLink } = require('@trpc/client');
const superjson = require('superjson');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const stateFile = path.join(root, 'docs/private/discord-development-smoke.json');
const expected = { app: '734333321231859847', guild: '1223433266237935818', owner: '496523098439548929', origin: 'http://127.0.0.1:3001' };
const fixtureOrigin = 'http://127.0.0.1:3005';
const mode = process.argv[2];
assert.ok(['start','login','logout','purchase','recover','jail','bail-race','expiry','notifications','stop'].includes(mode), 'Choose a smoke-test phase.');
const configured = parse(fs.readFileSync(path.join(root, '.env')));
assert.equal(configured.DISCORD_CLIENT_ID, expected.app, 'Development app required');
assert.equal(configured.GUILD_ID, expected.guild, 'Development guild required');
assert.equal(configured.NEXTAUTH_URL, expected.origin, 'Development origin required');
assert.equal(Buffer.from(configured.DISCORD_TOKEN.split('.')[0], 'base64').toString(), expected.app, 'Development bot token required');
const rest = new REST({ version:'10', timeout:15000, retries:0 }).setToken(configured.DISCORD_TOKEN);
const bin = process.env.BOTLOG_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/15/bin';
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(PG|DATABASE_URL$|SHADOW_DB_URL$|NODE_OPTIONS$|DISCORD_|NEXTAUTH_|API_INTERNAL_URL$|BOT_API_SECRET$|PRISMA_QUERY_LOG$)/.test(key)));
function pg(name, args) {
  return execFileSync(path.join(bin, name + (process.platform==='win32'?'.exe':'')), args,
    { env:cleanEnv,windowsHide:true,stdio:'ignore',timeout:60000 });
}
function save(state) { fs.writeFileSync(stateFile, JSON.stringify(state,null,2)+'\n'); }
function readState() {
  const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  assert.deepEqual(state.expected, expected);
  assert.equal(path.dirname(fs.realpathSync(state.directory)),fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(state.directory).startsWith('botlog-discord-dev-'));
  const url=new URL(state.url);
  assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/postgres');
  assert.equal(url.port,String(state.port));
  return state;
}
async function preflight() {
  assert.equal((await rest.get(Routes.user('@me'))).id,expected.app);
  const guilds=await rest.get(Routes.userGuilds());
  assert.deepEqual(guilds.map(guild=>guild.id),[expected.guild], 'Bot must belong only to the development server');
  assert.equal((await rest.get(Routes.guild(expected.guild))).owner_id,expected.owner);
}
async function available(port) {
  const server=net.createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  const selected=server.address().port;
  await new Promise(resolve=>server.close(resolve));return selected;
}
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
function api(state) { return createTRPCProxyClient({transformer:superjson.default || superjson,
  links:[httpLink({url:fixtureOrigin+'/api/trpc',headers:{Authorization:'Bearer '+state.apiSecret}})]}); }
const log = message => console.log('PASS: '+message);
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function authSnapshot() {
  // The already running, development-only rehearsal is used for OAuth because
  // Discord's registered callback occupies 3001. Verify before every DB read.
  const args=['--context','desktop-linux'];
  const names=execFileSync('docker',[...args,'ps','--filter','publish=3001','--format','{{.Names}}'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).filter(Boolean);
  assert.equal(names.length,1,'Expected one running development callback container');
  const loginContainer=names[0];
  assert.match(loginContainer,/^botlog-dev-rehearsal-dashboard-[a-f0-9]+$/,'Expected the isolated development rehearsal');
  const [container]=JSON.parse(execFileSync('docker',[...args,'inspect',loginContainer],{encoding:'utf8',windowsHide:true}));
  const values=Object.fromEntries(container.Config.Env.map(value=>{const i=value.indexOf('=');return [value.slice(0,i),value.slice(i+1)];}));
  assert.equal(values.DISCORD_CLIENT_ID,expected.app);assert.equal(values.GUILD_ID,expected.guild);
  const database=new URL(values.DATABASE_URL);assert.equal(database.hostname,'postgres');assert.equal(database.pathname,'/botlog_development');
  for(const file of ['packages/dashboard/src/pages/api/auth/[...nextauth].ts','packages/dashboard/src/server/discord-identity.ts','packages/dashboard/src/server/request-guard.ts']) {
    const bytes=execFileSync('docker',[...args,'exec',loginContainer,'node','-e',"process.stdout.write(require('fs').readFileSync(process.argv[1]))",'/app/'+file],{windowsHide:true});
    assert.equal(digest(bytes.toString()),digest(fs.readFileSync(path.join(root,file),'utf8')),'Running login source differs from checkout');
  }
  const script=`const {PrismaClient}=require('@prisma/client');const db=new PrismaClient({log:[]});
    (async()=>{const result=await db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      const user=await tx.user.findUnique({where:{discordId:'${expected.owner}'}});
      const accounts=await tx.account.findMany({where:{provider:'discord',providerAccountId:'${expected.owner}'}});
      const sessions=user?await tx.session.findMany({where:{userId:user.id},orderBy:{id:'asc'}}):[];
      return {user,accounts,sessions};});process.stdout.write(JSON.stringify(result));})().finally(()=>db.$disconnect());`;
  return JSON.parse(execFileSync('docker',[...args,'exec',loginContainer,'node','-e',script],{encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','ignore']}));
}
async function connectedClient() {
  const client=new Client({intents:[GatewayIntentBits.Guilds]});
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Development gateway ready timed out')),20000);
    client.once(Events.ClientReady,()=>{clearTimeout(timer);resolve();});
  });
  try { await client.login(configured.DISCORD_TOKEN);await ready;assert.equal(client.user.id,expected.app);return client; }
  catch(error) { client.destroy();throw error; }
}
async function worker(state,loseReply=false,afterAdd,afterRemove) {
  const client=await connectedClient();
  const trpc=api(state);
  let adds=0;
  const exports={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'packages/bot/src/lib/recoveryActions.ts'),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports,process:{env:{GUILD_ID:expected.guild}},require(id){assert.equal(id,'../trpc');return {trpcNode:trpc};}});
  const guild=await client.guilds.fetch(expected.guild);
  const member=await guild.members.fetch({user:expected.app,force:true});
  const memberRoles=member.roles;
  const add=memberRoles.add.bind(memberRoles);
  memberRoles.add=async role=>{
    assert.equal(role.id,state.roleId,'Worker may only modify its disposable test role');
    adds++;const result=await add(role);
    if(afterAdd)await afterAdd();
    if(loseReply)throw Error('Controlled lost Discord role response');
    return result;
  };
  const remove=memberRoles.remove.bind(memberRoles);
  memberRoles.remove=async role=>{assert.equal(role.id,state.roleId);const result=await remove(role);if(afterRemove)await afterRemove();return result;};
  const trackedMember=new Proxy(member,{get(target,key){return key==='roles'?memberRoles:Reflect.get(target,key);}});
  // Keep Discord's real client, guild/member fetch, role hierarchy, and PUT/DELETE
  // behavior. A one-shot override models a response lost after a real role PUT.
  const fetchMember=guild.members.fetch.bind(guild.members);
  guild.members.fetch=async input=>input===expected.app?trackedMember:fetchMember(input);
  try { await exports.processRecoveryActions(client);return adds; } finally { client.destroy(); }
}
async function start() {
  assert.ok(!fs.existsSync(stateFile),'An existing smoke run must be inspected/stopped first');
  await available(Number(new URL(fixtureOrigin).port));await preflight();
  const auth=authSnapshot();
  const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'botlog-discord-dev-'));
  const port=await available(0), cluster=path.join(directory,'cluster');
  const state={expected,directory,port,url:`postgresql://discord_fixture@127.0.0.1:${port}/postgres?connection_limit=6`,
    apiSecret:crypto.randomBytes(32).toString('hex'),authSecret:crypto.randomBytes(32).toString('hex'),startedAt:new Date().toISOString(),phase:'starting',
    authBaseline:{userHash:auth.user?digest(auth.user):null,userId:auth.user?.id,sessionIds:auth.sessions.map(row=>row.id)}};
  fs.mkdirSync(path.dirname(stateFile),{recursive:true});save(state);
  let prisma,child;
  const generated=path.join(root,'packages/dashboard/next-env.d.ts'),original=fs.readFileSync(generated);
  let stage='initializing isolated PostgreSQL';
  try {
    pg('initdb',['-D',cluster,'-U','discord_fixture','--auth=trust','--no-locale','-E','UTF8']);
    pg('pg_ctl',['-D',cluster,'-l',path.join(directory,'postgres.log'),'-o',`-h 127.0.0.1 -c timezone=UTC -p ${port}`,'-w','start']);
    const schema=path.join(directory,'prisma');fs.mkdirSync(schema);
    fs.copyFileSync(path.join(root,'prisma/schema.prisma'),path.join(schema,'schema.prisma'));
    fs.cpSync(path.join(root,'prisma/migrations'),path.join(schema,'migrations'),{recursive:true});
    stage='applying migrations to isolated PostgreSQL';
    execFileSync(process.execPath,[path.join(root,'node_modules/prisma/build/index.js'),'migrate','deploy'],{
      cwd:directory,env:{...cleanEnv,DATABASE_URL:state.url,SHADOW_DB_URL:'postgresql://unused@127.0.0.1:1/unused'},
      windowsHide:true,stdio:'ignore',timeout:60000});
    prisma=new PrismaClient({datasources:{db:{url:state.url}},log:[]});
    stage='seeding isolated PostgreSQL';
    const owner=await prisma.user.create({data:{discordId:expected.owner,name:'Preserved development fixture',cash:1234}});
    await prisma.user.create({data:{discordId:expected.app,name:'Development bot role-test fixture',cash:100}});
    await prisma.user.createMany({data:Array.from({length:100},(_,i)=>({discordId:String(100000000000000000n+BigInt(i)),name:'Synthetic member '+i,cash:i}))});
    await prisma.guild.create({data:{id:expected.guild,name:'Development Discord smoke fixture',ownerDiscordId:expected.owner,bank:0}});
    state.originalOwner=owner;state.phase='ready';
    const serverEnv={...cleanEnv,NODE_ENV:'development',DATABASE_URL:state.url,SHADOW_DB_URL:'postgresql://unused@127.0.0.1:1/unused',
      NEXTAUTH_URL:fixtureOrigin,NEXTAUTH_URL_INTERNAL:fixtureOrigin,API_INTERNAL_URL:fixtureOrigin,
      NEXTAUTH_SECRET:state.authSecret,DISCORD_CLIENT_ID:expected.app,DISCORD_CLIENT_SECRET:configured.DISCORD_CLIENT_SECRET,
      DISCORD_TOKEN:configured.DISCORD_TOKEN,DISCORD_BOT_TOKEN:configured.DISCORD_TOKEN,GUILD_ID:expected.guild,
      BOT_API_SECRET:state.apiSecret,NEXT_PUBLIC_INVITE_URL:'https://discord.com/',NEXT_TELEMETRY_DISABLED:'1'};
    const fd=fs.openSync(path.join(directory,'dashboard.log'),'a');
    stage='starting isolated dashboard';
    child=spawn(process.execPath,[require.resolve('next/dist/bin/next',{paths:[path.join(root,'packages/dashboard')]}),
      'dev','--webpack','--hostname','127.0.0.1','--port',new URL(fixtureOrigin).port],{cwd:path.join(root,'packages/dashboard'),env:serverEnv,windowsHide:true,stdio:['ignore',fd,fd]});
    fs.closeSync(fd);state.dashboardPid=child.pid;save(state);
    let ready=false;
    for(let i=0;i<30;i++) {try {const r=await fetch(fixtureOrigin+'/signin',{signal:AbortSignal.timeout(2000)});if(r.ok){ready=true;break;}}catch{}await wait(500);}
    assert.ok(ready,'Local fixture dashboard did not become ready; inspect its private log');
    console.log('READY: development Discord OAuth at '+expected.origin+'/signin?callbackUrl=%2Fdashboard');
    console.log('ROLE FIXTURE: current local code at '+fixtureOrigin+'; no existing service restarted.');
    console.log('DATABASE: disposable local PostgreSQL for roles; read-only baseline from the existing development OAuth database.');
    await new Promise(resolve=>{const timer=setInterval(()=>{if(fs.existsSync(path.join(directory,'stop-requested'))){clearInterval(timer);resolve();}},500);child.once('exit',()=>{clearInterval(timer);resolve();});});
  } catch(error) {
    error.smokeStage=stage;
    throw error;
  } finally {
    if(child&&child.exitCode===null) { child.kill();await wait(1000); }
    if(!fs.readFileSync(generated).equals(original))fs.writeFileSync(generated,original);
    if(prisma)await prisma.$disconnect();
    if(fs.existsSync(path.join(cluster,'postmaster.pid')))pg('pg_ctl',['-D',cluster,'-m','fast','-w','stop']);
    // Keep only sanitized outcomes; generated session secrets and personal OAuth
    // tokens live exclusively in the disposable database/private temporary files.
    const latest=readState();
    const report={
      app:expected.app,guild:expected.guild,startedAt:state.startedAt,finishedAt:new Date().toISOString(),phase:latest.phase,
      checks:latest.checks||[],roleRemoved:!latest.roleId||latest.roleRemoved||false,temporaryDatabaseRemoved:true};
    assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});fs.unlinkSync(stateFile);
    const reportName='discord-development-results-'+state.startedAt.replace(/[^0-9]/g,'')+'.json';
    fs.writeFileSync(path.join(root,'docs/private',reportName),JSON.stringify(report,null,2)+'\n');
    console.log('CLEANUP: local dashboard stopped; temporary database, OAuth sessions and generated secrets removed.');
  }
}
async function phase() {
  const state=readState();await preflight();
  if(mode==='stop') {
    assert.ok(!state.roleId||state.roleRemoved,'Remove the disposable Discord role before stopping');
    fs.writeFileSync(path.join(state.directory,'stop-requested'),'stop');return;
  }
  const prisma=new PrismaClient({datasources:{db:{url:state.url}},log:[]});
  state.checks??=[];
  try {
    if(mode==='login'||mode==='logout') {
      const {user:owner,accounts,sessions}=authSnapshot();
      if(state.authBaseline.userHash) {
        assert.equal(digest(owner),state.authBaseline.userHash,'Login changed the existing development member or wallet');
        assert.equal(owner.id,state.authBaseline.userId);
      }
      assert.equal(accounts.length,1);assert.equal(accounts[0].userId,owner.id);assert.ok(accounts[0].access_token);
      assert.ok(accounts[0].expires_at>Date.now()/1000);
      if(state.accountId)assert.equal(accounts[0].id,state.accountId,'Repeat login duplicated the OAuth account');
      state.accountId=accounts[0].id;
      for(const id of state.authBaseline.sessionIds)assert.ok(sessions.some(row=>row.id===id),'A pre-existing session was removed');
      const added=sessions.filter(row=>!state.authBaseline.sessionIds.includes(row.id));
      assert.equal(added.length,mode==='login'?1:0);
      const token=accounts[0].access_token;
      const response=await fetch('https://discord.com/api/v10/users/@me',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
      assert.equal(response.status,200);assert.equal((await response.json()).id,expected.owner);
      if(mode==='login') {
        // Reuse this genuine same-app login in the isolated role fixture. Cookies
        // are host scoped, so its real session cookie is sent to both local ports.
        // OAuth tokens/session values are copied only in memory, never printed.
        const {id,userId,...account}=accounts[0];
        await prisma.account.upsert({where:{provider_providerAccountId:{provider:'discord',providerAccountId:expected.owner}},
          create:{...account,userId:state.originalOwner.id},update:{...account,userId:state.originalOwner.id}});
        await prisma.session.deleteMany({where:{userId:state.originalOwner.id}});
        await prisma.session.create({data:{sessionToken:added[0].sessionToken,userId:state.originalOwner.id,expires:new Date(added[0].expires)}});
      }
      state.checks.push(mode==='login'?'Real OAuth login: correct identity, valid Discord token, one account/session, original balance preserved':'Real logout removed the test session and preserved the linked account/member');
      log(state.checks.at(-1));
    } else if(mode==='purchase') {
      if(!state.roleId) {
        const role=await rest.post(Routes.guildRoles(expected.guild),{body:{name:'Botlog disposable delivery check '+crypto.randomBytes(3).toString('hex'),permissions:'0',hoist:false,mentionable:false}});
        state.roleId=role.id;save(state);assert.equal(role.permissions,'0');
        const item=await prisma.item.create({data:{name:'Disposable role delivery item',buyPrice:10,stock:1,roleGiven:role.id,stackable:false}});
        state.itemId=item.id;state.requestId=crypto.randomUUID();save(state);
      }
      const input={userId:expected.app,guildId:expected.guild,itemId:state.itemId,roleGiven:state.roleId,requestId:state.requestId,expectedPrice:10};
      const result=await api(state).item.purchase.mutate(input);state.deliveryId=result.deliveryId;save(state);
      assert.equal((await prisma.user.findUnique({where:{discordId:expected.app}})).cash,90);
      assert.equal((await prisma.guild.findUnique({where:{id:expected.guild}})).bank,10);
      await prisma.recoveryAction.update({where:{id:state.deliveryId},data:{status:'PENDING'}});
      assert.equal(await worker(state,true),1);
      const action=await prisma.recoveryAction.findUnique({where:{id:state.deliveryId}});
      assert.equal(action.status,'FAILED');
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId));
      await api(state).item.purchase.mutate(input);
      assert.equal((await prisma.user.findUnique({where:{discordId:expected.app}})).cash,90);
      assert.equal((await prisma.item.findUnique({where:{id:state.itemId}})).stock,0);
      assert.equal(await prisma.itemPurchase.count({where:{itemId:state.itemId}}),1);
      state.phase='awaiting-admin-retry';state.checks.push('Real role purchase/delivery with controlled lost reply: entitlement retained, FAILED shown, request replay charged once');
      log(state.checks.at(-1));console.log('NEXT: use Retry on the development dashboard recovery page, then run recover.');
    } else if(mode==='recover') {
      assert.equal(state.phase,'awaiting-admin-retry');
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:state.deliveryId}})).status,'PENDING','Use the authenticated administrator Retry button first');
      assert.equal(await worker(state),1);
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:state.deliveryId}})).status,'DONE');
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId));
      assert.equal((await prisma.user.findUnique({where:{discordId:expected.app}})).cash,90);
      assert.equal((await prisma.guild.findUnique({where:{id:expected.guild}})).bank,10);
      assert.equal(await prisma.itemPurchase.count({where:{itemId:state.itemId}}),1);
      state.checks.push('Authenticated admin retry and restarted real Discord worker confirmed delivery without another charge');log(state.checks.at(-1));
      await prisma.recoveryAction.create({data:{id:'dev-smoke-bail',guildId:expected.guild,userDiscordId:expected.app,kind:'BAIL_ROLE',roleId:state.roleId}});
      await worker(state);
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:'dev-smoke-bail'}})).status,'DONE');
      assert.ok(!(await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId));
      state.checks.push('Real bail role removal confirmed through Discord and persisted as DONE');log(state.checks.at(-1));
      await rest.delete(Routes.guildRole(expected.guild,state.roleId));state.roleRemoved=true;
      assert.ok(!(await rest.get(Routes.guildRoles(expected.guild))).some(role=>role.id===state.roleId));
      state.phase='role-flows-passed';log('Disposable development role removed; existing roles unchanged');
    } else if(mode==='jail') {
      if(!state.jailRoleCreated) {
        const role=await rest.post(Routes.guildRoles(expected.guild),{body:{name:'Botlog disposable jail delivery check',permissions:'0',hoist:false,mentionable:false}});
        state.roleId=role.id;state.roleRemoved=false;state.jailRoleCreated=true;save(state);
      }
      const lastHeistAt=new Date(),expiresAt=new Date(lastHeistAt.getTime()+600000);
      await prisma.user.update({where:{discordId:expected.app},data:{lastHeistAt,jailDurationSeconds:600}});
      await prisma.recoveryAction.upsert({where:{id:'dev-smoke-current-jail'},create:{id:'dev-smoke-current-jail',guildId:expected.guild,
        userDiscordId:expected.app,kind:'JAIL_ROLE',roleId:state.roleId,expiresAt},update:{status:'PENDING',expiresAt}});
      assert.equal(await worker(state),1);
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId));
      log('Real current-sentence jail role assignment confirmed');
      await prisma.recoveryAction.upsert({where:{id:'dev-smoke-stale-bail'},create:{id:'dev-smoke-stale-bail',guildId:expected.guild,
        userDiscordId:expected.app,kind:'BAIL_ROLE',roleId:state.roleId},update:{status:'PENDING'}});
      await worker(state);
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId),'A delayed bail retry removed the newer sentence\'s jail role');
      state.checks.push('Delayed real bail recovery preserved the role needed by a newer sentence');log(state.checks.at(-1));
      await rest.delete(Routes.guildMemberRole(expected.guild,expected.app,state.roleId));
      await prisma.recoveryAction.upsert({where:{id:'dev-smoke-release-race'},create:{id:'dev-smoke-release-race',guildId:expected.guild,userDiscordId:expected.app,kind:'JAIL_ROLE',roleId:state.roleId,expiresAt},update:{status:'PENDING',expiresAt}});
      await worker(state,false,async()=>{await prisma.user.update({where:{discordId:expected.app},data:{jailDurationSeconds:0}});});
      assert.ok(!(await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(state.roleId));
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:'dev-smoke-release-race'}})).status,'DONE');
      state.checks.push('Real jail delivery compensated when release occurred during its Discord PUT');log(state.checks.at(-1));
      await rest.delete(Routes.guildRole(expected.guild,state.roleId));state.roleRemoved=true;state.phase='all-role-flows-passed';
      log('Disposable jail test role removed');
    } else if(mode==='notifications') {
      assert.ok(process.argv.includes('--approved-dev-messages'),'Explicit approval is required for live test messages');
      const channelId='1385254193404837919';
      const channelInfo=await rest.get(Routes.channel(channelId));assert.equal(channelInfo.guild_id,expected.guild);assert.equal(channelInfo.type,0);
      const client=await connectedClient();
      const loadWorker=file=>{
        const exports={};
        vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'packages/bot/src/lib',file),'utf8'),{
          compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
        }).outputText,{exports,Date,process:{env:{GUILD_ID:expected.guild,BOT_DATA_DIR:path.join(state.directory,'bot-state')}},require(id){
          if(id==='../trpc')return {trpcNode:api(state)};
          assert.ok(['node:crypto','fs','path','discord.js'].includes(id));return require(id);
        }});
        return exports;
      };
      try {
        const nextAt=new Date(Date.now()-1000);
        const announcement=await prisma.scheduledPost.create({data:{ownerDiscordId:expected.owner,guildId:expected.guild,channelId,kind:'ANNOUNCEMENT',
          title:'[DEV RELEASE CHECK] Channel reminder',content:'Development-only delivery test. No action needed.',nextAt}});
        const reminder=await prisma.scheduledPost.create({data:{ownerDiscordId:expected.owner,kind:'REMINDER',
          title:'[DEV RELEASE CHECK] Test DM',content:'You approved this development reminder test. No action needed.',nextAt}});
        const schedules=loadWorker('scheduledPosts.ts');
        await schedules.deliverScheduledPosts(client);
        const delivered=await prisma.scheduledDelivery.findMany({where:{scheduleId:{in:[announcement.id,reminder.id]}}});
        assert.equal(delivered.length,2);assert.ok(delivered.every(row=>row.status==='SENT'));
        await schedules.deliverScheduledPosts(client);
        assert.equal(await prisma.scheduledDelivery.count({where:{scheduleId:{in:[announcement.id,reminder.id]}}}),2);
        state.checks.push('Real labelled development announcement and owner DM delivered once');log(state.checks.at(-1));save(state);
        await prisma.operatorSettings.upsert({where:{guildId:expected.guild},create:{guildId:expected.guild,alertsEnabled:true,alertChannelId:channelId},
          update:{alertsEnabled:true,alertChannelId:channelId}});
        for(const name of ['schedules','giveaways','recovery','rooms','color_roles'])await api(state).operations.heartbeat.mutate({guildId:expected.guild,name,phase:'success'});
        let alerts=0;
        const channel=await client.channels.fetch(channelId),send=channel.send.bind(channel);
        const labelled=new Proxy(channel,{get(target,key){return key==='send'?async payload=>{
          alerts++;return send({...payload,content:'[DEV RELEASE CHECK — simulated incident] '+payload.content});
        }:Reflect.get(target,key);}});
        const fetchChannel=client.channels.fetch.bind(client.channels);
        client.channels.fetch=async id=>id===channelId?labelled:fetchChannel(id);
        const now=Date.now(),healthy={discord:true,redis:true,audio:true};
        const health=loadWorker('healthMonitor.ts');
        await health.checkOperatorHealth(client,{...healthy,redis:false},now);
        await health.checkOperatorHealth(client,{...healthy,redis:false},now+91000);
        await health.checkOperatorHealth(client,{...healthy,redis:false},now+92000);
        assert.equal(alerts,1);
        await loadWorker('healthMonitor.ts').checkOperatorHealth(client,healthy,now+93000);
        await health.checkOperatorHealth(client,healthy,now+94000);
        assert.equal(alerts,2);
        state.checks.push('Real labelled simulated-outage and recovery alerts delivered once each using persisted incident state');log(state.checks.at(-1));
        state.phase='notification-flows-passed';
      } finally {client.destroy();}
    } else if(mode==='expiry') {
      assert.ok(!state.roleId||state.roleRemoved,'Clean up the prior role test first');
      const role=await rest.post(Routes.guildRoles(expected.guild),{body:{name:'Botlog disposable expiry check',permissions:'0',hoist:false,mentionable:false}});
      state.roleId=role.id;state.roleRemoved=false;save(state);
      for(const [settingKey,settingValue] of Object.entries({roleIdInmate:role.id,coinEmoji:'',greenColor:'00ff00',redColor:'ff0000'}))
        await prisma.setting.upsert({where:{settingKey},create:{guildId:expected.guild,settingKey,settingValue},update:{settingValue}});
      const newSentence=async marker=>{
        const lastHeistAt=new Date(),expiresAt=new Date(lastHeistAt.getTime()+600000);
        await prisma.$transaction(async tx=>{
          await tx.user.update({where:{discordId:expected.app},data:{lastHeistAt,jailDurationSeconds:600}});
          await tx.recoveryAction.create({data:{id:marker,guildId:expected.guild,userDiscordId:expected.app,kind:'JAIL_ROLE',roleId:role.id,expiresAt,status:'DONE'}});
        });
      };
      const lastHeistAt=new Date(Date.now()-60000),expectedReleaseAt=new Date(lastHeistAt.getTime()+1000);
      await prisma.user.update({where:{discordId:expected.app},data:{lastHeistAt,jailDurationSeconds:1}});
      const input={guildId:expected.guild,userId:expected.app,roleId:role.id,expectedReleaseAt};
      assert.equal((await api(state).recovery.queueJailRelease.mutate(input)).queued,true);
      await rest.put(Routes.guildMemberRole(expected.guild,expected.app,role.id));
      await worker(state,false,undefined,()=>newSentence('live-expiry-new-sentence'));
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(role.id));
      assert.equal((await api(state).recovery.queueJailRelease.mutate(input)).queued,false);
      state.checks.push('Real automatic expiry restored a newer sentence role and rejected its stale deadline');log(state.checks.at(-1));
      await prisma.user.update({where:{discordId:expected.app},data:{lastHeistAt:new Date(Date.now()-120000),jailDurationSeconds:1}});
      const client=await connectedClient(),messages=[];
      try {
        const guild=await client.guilds.fetch(expected.guild),member=await guild.members.fetch(expected.app),memberRoles=member.roles;
        const remove=memberRoles.remove.bind(memberRoles);
        memberRoles.remove=async value=>{assert.equal(value.id,role.id);const result=await remove(value);await newSentence('live-expired-bail-new-sentence');return result;};
        const prisoner=new Proxy(member,{get(target,key){return key==='roles'?memberRoles:Reflect.get(target,key);}});
        const exports={};
        vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'packages/bot/src/commands/economy/bail.ts'),'utf8'),{
          compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true},
        }).outputText,{exports,console:{error(){}},require(id){
          if(id==='@sapphire/decorators')return {ApplyOptions:()=>value=>value};
          if(id==='@sapphire/framework')return {Command:class{}};
          if(id==='discord.js')return require(id);
          assert.equal(id,'../../trpc');return {trpcNode:api(state)};
        }});
        await new exports.BailCommand().messageRun({member:prisoner,channel:{send:async({embeds})=>messages.push(embeds[0].data.description)}});
        assert.match(messages[0],/newer jail sentence is active/i);
      } finally {client.destroy();}
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(role.id));
      assert.equal((await prisma.user.findUnique({where:{discordId:expected.app}})).cash,100);
      state.checks.push('Real expired bail command restored a newer sentence role without charging or sending a Discord message');log(state.checks.at(-1));
      await rest.delete(Routes.guildRole(expected.guild,role.id));state.roleRemoved=true;state.phase='expiry-flows-passed';
      log('Disposable expiry role removed');
    } else if(mode==='bail-race') {
      assert.ok(state.roleRemoved,'Complete and clean up the prior role tests first');
      const role=await rest.post(Routes.guildRoles(expected.guild),{body:{name:'Botlog disposable bail race check',permissions:'0',hoist:false,mentionable:false}});
      state.roleId=role.id;state.roleRemoved=false;save(state);
      await prisma.user.update({where:{discordId:expected.app},data:{jailDurationSeconds:0}});
      await rest.put(Routes.guildMemberRole(expected.guild,expected.app,role.id));
      await prisma.recoveryAction.create({data:{id:'dev-smoke-bail-delete-race',guildId:expected.guild,userDiscordId:expected.app,kind:'BAIL_ROLE',roleId:role.id}});
      await worker(state,false,undefined,async()=>{
        const lastHeistAt=new Date(),expiresAt=new Date(lastHeistAt.getTime()+600000);
        await prisma.$transaction(async tx=>{
          await tx.user.update({where:{discordId:expected.app},data:{lastHeistAt,jailDurationSeconds:600}});
          await tx.recoveryAction.create({data:{id:'dev-smoke-new-sentence-during-delete',guildId:expected.guild,userDiscordId:expected.app,kind:'JAIL_ROLE',roleId:role.id,expiresAt,status:'DONE'}});
        });
      });
      assert.ok((await rest.get(Routes.guildMember(expected.guild,expected.app))).roles.includes(role.id));
      assert.equal((await prisma.recoveryAction.findUnique({where:{id:'dev-smoke-bail-delete-race'}})).status,'DONE');
      assert.equal((await prisma.user.findUnique({where:{discordId:expected.app}})).cash,90);
      state.checks.push('Real old-bail DELETE compensated when a new sentence committed during removal');log(state.checks.at(-1));
      await rest.delete(Routes.guildRole(expected.guild,state.roleId));state.roleRemoved=true;state.phase='all-role-flows-passed';
      log('Disposable bail race role removed');
    }
    save(state);
  } finally { await prisma.$disconnect(); }
}
(mode==='start'?start():phase()).catch(error=>{
  // Avoid raw Prisma/Discord errors, which can contain requests or credentials.
  console.error('Development smoke failed: '+(error.smokeStage||mode)+': '+(error instanceof assert.AssertionError?error.message:error.code||error.name));process.exitCode=1;
});
