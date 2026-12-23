// Offline BBC-16 fixture. Run: node --expose-gc scripts/bbc16-measure.cjs
// No application entrypoint, env file, Prisma client, Redis connection or network is loaded.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const ts = require('typescript');
const { Collection, Client, InteractionCollector } = require('discord.js');
const root = path.resolve(__dirname, '..');
const results = { node: process.version, platform: process.platform, cpu: require('node:os').cpus()[0].model, samples: [] };
const container = {};
const chain = new Proxy(function () {}, { get: () => chain, apply: () => chain });
function load(file, trpc = {}, overrides = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const exports = {};
  const dependencies = {
    '@sapphire/decorators': { ApplyOptions: () => x => x },
    '@sapphire/framework': { Listener: class {}, Command: class {}, container },
    '@sapphire/discord.js-utilities': { PaginatedFieldMessageEmbed: function () { return chain; } },
    'discord.js': { EmbedBuilder: function () { return chain; } },
    '@sapphire/time-utilities': { Time: { Day: 86400000, Minute: 60000 } },
    '@sapphire/utilities': { isNullish: x => x == null },
    '../music/buttonsCollector': {}, '../logger': {}, './NowPlayingEmbed': {},
    ...overrides.dependencies
  };
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true
  } }).outputText;
  vm.runInNewContext(code, {
    exports, console, process: { env: {} }, __dirname: path.dirname(path.join(root, file)),
    require: id => {
      if (id.endsWith('/trpc')) return { trpcNode: trpc };
      if (id in dependencies) return dependencies[id];
      throw Error('Offline fixture forbids dependency: ' + id);
    },
    setTimeout, clearTimeout, Date, ...overrides.globals
  }, { filename: file });
  return exports;
}
const wait = ms => ms ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
function api(delay, values) {
  const counts = {};
  const bound = new Proxy({}, { get: (_, router) => new Proxy({}, { get: (_, method) => {
    const route = `${router}.${method}`;
    const invoke = async input => {
      counts[route] = (counts[route] || 0) + 1;
      await wait(delay);
      if (!(route in values)) throw Error('Unexpected API route ' + route);
      return typeof values[route] === 'function' ? values[route](input) : values[route];
    };
    return { query: invoke, mutate: invoke };
  } }) });
  return { trpc: bound, counts };
}
function summary(values) {
  values.sort((a,b) => a-b);
  return { n: values.length, medianMs: +values[Math.floor(values.length / 2)].toFixed(3),
    p95Ms: +values[Math.ceil(values.length * .95)-1].toFixed(3) };
}
async function measure(name, fn, n = 7) {
  console.error('Measuring ' + name);
  await fn(); // one excluded warmup
  const times = [];
  for (let i=0; i<n; i++) { const start = performance.now(); await fn(); times.push(performance.now()-start); }
  results.samples.push({ name, ...summary(times) });
  fs.writeFileSync(path.join(__dirname,'bbc16-results.json'), JSON.stringify(results,null,2));
}
async function main() {
  const users = Array.from({ length: 1200 }, (_, i) => ({ discordId: `u${i}`, cash: i, lastMessageDate: String(Date.now()) }));
  const members = new Collection(users.map(u => [u.discordId, { user: { bot: false }, presence: { status: 'online' }, permissions: { has: () => false } }]));
  for (const delay of [0, 5]) {
    const a = api(delay, { 'setting.getByKey': ({key}) => key === 'roleIdInmate' ? 'inmate' : '100', 'user.getUserById': { user: users[0] } });
    container.client = {};
    const { MessageListener } = load('packages/bot/src/listeners/messageCreate.ts', a.trpc);
    for (const channel of ['682838969179832423', 'normal']) {
      const msg = { guild: {}, author: { bot:false, id:'u0' }, member: { roles: { cache: new Map() } }, channel: {id:channel}, content:'' };
      const before = Object.values(a.counts).reduce((x,y)=>x+y,0);
      await measure(`message:${channel}:delay=${delay}`, () => new MessageListener().run(msg));
      results.samples.at(-1).apiCallsPerRun = (Object.values(a.counts).reduce((x,y)=>x+y,0)-before)/8;
    }
  }
  for (const size of [0, 10, 100]) for (const delay of [0, 5]) {
    const a = api(delay, { 'inventory.getByUserId': { inventory: Array.from({length:size}, (_,itemId)=>({itemId, amount:1})) }, 'item.getItemById': {item: {emoji:'x', name:'fixture'}} });
    const { InventoryCommand } = load('packages/bot/src/commands/economy/inventory.ts', a.trpc);
    await measure(`inventory:${size}:delay=${delay}`, () => new InventoryCommand().messageRun({author:{id:'u0', username:'fixture', displayAvatarURL:()=>''}, member:{displayHexColor:'#000000'}}), 5);
    results.samples.at(-1).apiCallsPerRun = Object.values(a.counts).reduce((x,y)=>x+y,0)/6;
  }
  for (const size of [1000, 1200]) for (const delay of [0, 1]) {
    if(size===1000 && delay) continue; // Larger delayed fixture covers the same serial path.
    const a = api(delay, { 'setting.getByKey':'coin', 'item.getAll':{allItems:[{id:1,name:'fake id'}]}, 'user.getLeaderboard':{leaderboard:users.slice(0,size)}, 'inventory.getByUserId':{inventory:[]} });
    const { LeaderboardCommand } = load('packages/bot/src/commands/economy/leaderboard.ts', a.trpc);
    await measure(`leaderboard:${size}:delay=${delay}`, () => new LeaderboardCommand().messageRun({author:{id:'u0'}, guild:{members:{cache:members}, name:'fixture',iconURL:()=>''}}, {pick:async()=>''}), delay ? 3 : 5);
    results.samples.at(-1).apiCallsPerRun = Object.values(a.counts).reduce((x,y)=>x+y,0)/(delay ? 4 : 6);
  }
  // Actual presence handler; setName counts attempts, never a Discord request.
  let renames=0, fetches=0;
  const presenceGuild = {members:{cache:members},channels:{cache:new Map([['1190145789591310386',{setName:()=>{renames++;}}]])}};
  container.client = {guilds:{fetch:async()=> {fetches++;return presenceGuild;}}};
  const { PresenceUpdateListener } = load('packages/bot/src/listeners/presenceUpdate.ts');
  await measure('presence:1200:100-events', async()=>{for(let i=0;i<100;i++) await new PresenceUpdateListener().run({},{});});
  results.presence = { events:800, renameAttempts:renames, guildFetchInvocations:fetches, membersPerScan:members.size };
  // Virtual time runs the actual registered callback at three 1-second ticks.
  for (const population of [0, 5]) for (const delay of [100, 2500]) {
    let now=1762695426597, callback, active=0, peak=0, count=0;
    const pending=[];
    const delayed = value => {count++; active++; peak=Math.max(peak,active); return new Promise(resolve=>pending.push({at:now+delay, resolve:()=>{active--;resolve(value);}}));};
    const trpc={setting:{getByKey:{mutate:async()=>'inmate'}}, giveaway:{getActive:{query:async()=>Array.from({length:population},(_,giveawayId)=>({giveawayId}))},getById:{mutate:()=>delayed({endsAt:'9999999999999'})}},user:{getUserById:{query:()=>delayed({user:{lastHeistDate:String(now),jailTime:999999}})}}};
    const guild={members:{fetch:async()=>{},cache:new Map()},roles:{fetch:async()=>{},cache:new Collection([['inmate',{id:'inmate',members:new Collection(Array.from({length:population},(_,i)=>['i'+i,{id:'i'+i}]))}]])}};
    container.client = {};
    const { ReadyListener }=load('packages/bot/src/listeners/ready.ts',trpc,{dependencies:{fs:{existsSync(){throw Error('Fixture forbids topic file access');}},path},globals:{console:{log(){}},Date:{now:()=>now},setInterval:fn=>{callback=fn;}}});
    await new ReadyListener().run({user:{username:'fixture',id:'fixture'},guilds:{fetch:async()=>guild}});
    const drain=async()=>{for(let n=0;n<10;n++) await Promise.resolve();};
    for(let tick=0;tick<3;tick++) {
      now=1762695426597+tick*1000;
      for(const p of pending.filter(p=>p.at<=now&&!p.done)){p.done=true;p.resolve();} await drain();
      await callback(); await drain();
    }
    const atLastTick=active;
    for(const p of pending.filter(p=>!p.done)){p.done=true;p.resolve();} await drain();
    results.samples.push({name:`scheduler:${population}-inmates+${population}-giveaways:virtual-delay=${delay}`,ticks:3,lookupCalls:count,peakInFlight:peak,inFlightAtLastTick:atLastTick});
  }
  let list=[], commands={}, dbReads=0;
  const redis={lrange:async()=>{commands.lrange=(commands.lrange||0)+1;return list;},get:async()=>{commands.get=(commands.get||0)+1;return null;},pipeline:()=>{const p={pexpire(){commands.pexpire=(commands.pexpire||0)+1;return p;},exec:async()=>{commands.exec=(commands.exec||0)+1;}};return p;}};
  const {Queue}=load('packages/bot/src/lib/utils/queue/Queue.ts',{guild:{getGuild:{query:async()=>{dbReads++;return{guild:{volume:100}};}}}});
  const queue=new Queue({redis},'fixture');
  for(const size of [10,100,1000]) {
    list=Array.from({length:size},(_,i)=>JSON.stringify({track:'x'.repeat(200),identifier:String(i),author:'fixture',title:'Synthetic song '+i,length:180000,uri:'https://example.invalid/track/'+i,position:0,isStream:false,isSeekable:true,sourceName:'youtube',thumbnail:'https://example.invalid/thumb',added:0,requester:{id:'u0',name:'fixture'}}));
    await measure(`queue.tracks:${size}`,()=>queue.tracks(),100);
    results.samples.at(-1).payloadBytes=list.reduce((n,s)=>n+Buffer.byteLength(s),0);
    results.samples.at(-1).redisCommandsPerRun=1;
    await measure(`queue.stringify:${size}`,async()=>{for(const s of list) queue.stringifySong(JSON.parse(s));},100);
  }
  commands={};await queue.refresh();results.redisRefresh={...commands};
  commands={};for(let i=0;i<5;i++)await queue.getVolume();results.redisMissingVolume={...commands,apiReads:dbReads};
  // Real installed collectors, offline client; application button setup with actual lifecycle events.
  const client=new Client({intents:[]});
  container.client=client;
  let channel={};client.music={queues:{get:()=>({getTextChannel:async()=>channel})}};
  const buttons=load('packages/bot/src/lib/utils/music/buttonsCollector.ts').default;
  const listeners=()=>Object.fromEntries(client.eventNames().map(e=>[e,client.listenerCount(e)]));
  const heap=()=>{if(global.gc)global.gc();return process.memoryUsage().heapUsed;};
  // Exclude initial module/client setup from heap deltas.
  const warm=await buttons({id:'warm',guildId:'g',channelId:'c',createMessageComponentCollector(){return new InteractionCollector(client,{message:this});}},{});warm.stop();
  const baseline=heap(), baselineListeners=listeners();
  let peakHeap=baseline;
  for(let cycle=0;cycle<3;cycle++) {
    for(let i=0;i<100;i++) await buttons({id:`${cycle}-${i}`,guildId:'g',channelId:'c',createMessageComponentCollector(){return new InteractionCollector(client,{message:this});}},{});
    peakHeap=Math.max(peakHeap,heap());
    if(cycle===0)results.collectorLiveListeners=listeners();
    for(let i=0;i<100;i++)client.emit('messageDelete',{id:`${cycle}-${i}`});
  }
  results.collectors={sessions:300,baselineListeners,afterDeletionListeners:listeners(),baselineHeap:baseline,peakHeap,afterDeletionHeap:heap()};
  channel=null;
  await buttons({id:'no-channel',guildId:'g',channelId:'c',createMessageComponentCollector(){return new InteractionCollector(client,{message:this});}},{});
  results.nullChannelListeners=listeners();client.emit('messageDelete',{id:'no-channel'});
  await client.destroy();
  // Bounded event-loop delay during 100 full reads of the 1000-song fixture.
  const start=performance.now();const lag=new Promise(resolve=>setTimeout(()=>resolve(performance.now()-start),0));
  for(let i=0;i<100;i++)await queue.tracks();
  results.queueBurst={reads:100,tracksPerRead:1000,timerDelayMs:+(await lag).toFixed(3)};
  console.log('Saved offline fixture results: scripts/bbc16-results.json');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.writeFileSync(path.join(__dirname,'bbc16-results.json'),JSON.stringify(results,null,2)));
