// Actual dashboard components with disposable, in-memory API responses. Never loads .env.
// Run normally for browser regression checks; --serve provides a sample-data visual preview.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const component = name => `packages/dashboard/src/components/${name}/${name}.tsx`;
const page = name => `packages/dashboard/src/pages/dashboard/[guild_id]/${name}.tsx`;
const screens = { overview: page('index'), configuration: page('configuration'), shop: page('shop'),
  setup: page('setup'), welcome: page('welcome_messages'), recovery: page('recovery'), operations: page('operations'),
  permissions: component('CommandPermissionsEditor'), activity: component('ServerActivity'), attention: component('OverviewAttention') };
const sources = new Map();
function collect(file) {
  if (sources.has(file)) return;
  const source = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  sources.set(file, source);
  for (const match of source.matchAll(/require\(["']([^"']+)["']\)/g)) {
    const name = match[1];
    if (name.endsWith('/utils/trpc') || name.endsWith('/get-server-session') || name.includes('/AccountMenu')) continue;
    const relative = name.startsWith('@bbc-bot/api/src/') ? 'packages/api/src/' + name.slice('@bbc-bot/api/src/'.length)
      : name.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), name)) : null;
    if (!relative) continue;
    const resolved = ['.tsx', '.ts', '/index.ts'].map(suffix => relative + suffix).find(candidate => fs.existsSync(path.join(root, candidate)));
    if (!resolved) throw Error('Missing preview dependency: ' + name);
    collect(resolved);
  }
}
Object.values(screens).forEach(collect);
collect(component('UnsavedChanges'));
sources.set('@bbc-bot/node/userErrors.cjs', 'const module={exports};' +
  fs.readFileSync(path.join(root, 'packages/node/userErrors.cjs'), 'utf8') + '\nObject.assign(exports,module.exports);');
const modules = Array.from(sources, ([id, source]) => JSON.stringify(id) + ':function(require,exports){' + source + '\n}').join(',');
const react = fs.readFileSync(path.join(path.dirname(require.resolve('react/package.json')), 'umd/react.development.js'), 'utf8');
const dom = fs.readFileSync(path.join(path.dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.development.js'), 'utf8');
const headless = fs.readFileSync(path.join(path.dirname(require.resolve('@headlessui/react')), 'headlessui.dev.cjs'), 'utf8');
const client = String.raw`
const guildId='123456789012345678', roleId='223456789012345678', channelId='323456789012345678';
const screen=new URLSearchParams(location.search).get('screen') || (location.pathname.startsWith('/dashboard/') ?
 ({welcome_messages:'welcome'}[location.pathname.split('/')[3]] || location.pathname.split('/')[3] || 'overview') : null);
const sent=[], notices=[], overrides={};let confirmAnswer=true, deferred=false, settle;
if(!screen)window.confirm=message=>{notices.push(message);return confirmAnswer;};
const roles=[{id:guildId,name:'@everyone',managed:false},{id:roleId,name:'Moderators',managed:false},{id:'423456789012345678',name:'Integration',managed:true}];
const channels=[{id:channelId,name:'announcements'},{id:'523456789012345678',name:'general'}];
const rules={guildId,restrictCommands:false,commandChannelIds:[],rewardExcludedChannelIds:[],mediaOnlyChannelIds:[],mediaDiscussionChannelId:null};
const item={id:1,name:'Community badge',description:'A community reward',emoji:'',buyPrice:25,stock:10,stackable:true,consumable:false,percentage:false,roleGiven:''};
let grants=[{roleId,capability:'ANNOUNCEMENTS'}];
const activity=Array.from({length:7},(_,id)=>({id,kind:'COMMAND_TOGGLE',commandName:'play',actorName:'Sample administrator',actorDiscordId:roleId,createdAt:new Date('2030-01-01T12:00:00Z'),before:{enabled:true},after:{enabled:false}}));
const settings={startingCash:'100',minCashPerChat:'1',maxCashPerChat:'5',interval:'60',roleIdInmate:roleId,starboardChannelId:channelId};
const result={
 'guild.getAll':()=>({apiGuilds:[{id:guildId,name:'Sample Community',owner:true}],dbGuilds:[{id:guildId}]}),
 'guild.getGuildAndUser':()=>({guild:{id:guildId,name:'Sample Community',disabledCommands:[]}}),
 'guild.getRoles':()=>({roles}), 'staff.channels':()=>({channels}), 'channel.getAll':()=>({channels}),
 'staff.available':()=>({guildId,capabilities:['ANNOUNCEMENTS','GIVEAWAYS','SHOP','EVENTS']}),
 'staff.grants':()=>grants,'rules.get':()=>rules,
 'staff.save':input=>{grants=grants.filter(row=>row.roleId!==input.roleId).concat(input.capabilities.map(capability=>({roleId:input.roleId,capability})));return {saved:true};},
 'rules.save':input=>({...input}), 'item.catalog':()=>({items:[item]}),'item.save':input=>({...input,id:input.id||2}),
 'command.getCommands':()=>({commands:[{id:'play',name:'play',type:1,toggleSupported:true},{id:'giveaway',name:'giveaway',type:1},{id:'reroll',name:'reroll',type:1}]}),
 'guild.getChannelFeatureHealth':()=>({voice:{state:'disabled',detail:'Optional voice rooms are disabled.'},welcome:{state:'healthy',detail:'Welcome messages are ready.'}}),
 'guild.getRuntimeHealth':()=>({bot:true,database:true,discord:true,redis:true,audio:true}),
 'guild.getRecentActivity':()=>activity,
 'guild.getWelcomeSettings':()=>({settings:{welcomeMessageEnabled:true,welcomeMessageChannel:channelId,welcomeMessage:'Welcome {member}!'},channels}),
 'guild.updateWelcomeSettings':input=>({settings:{welcomeMessageEnabled:input.enabled,welcomeMessageChannel:input.channelId,welcomeMessage:input.message},channels}),
 'command.editCommandPermissions':()=>({activityRecorded:true}),
 'setup.checklist':()=>({settings,checks:[{name:'Server settings',ready:true,detail:'Server settings exist.'},{name:'Internal API secret',ready:false,detail:'Ask the operator to configure both services.'},{name:'Temporary voice rooms',ready:false,detail:'Optional voice rooms.',href:'temporary_channels'}]}),
 'setup.save':()=>({saved:true}), 'operations.settings':()=>({guildId,alertsEnabled:false,alertChannelId:null}),
 'operations.queueHealth':()=>({pending:0,uncertain:1,roles:0,giveaways:0,oldestAt:null,workers:[],asOf:new Date(),archivalCandidates:0}),
 'attention.list':input=>({items:input.source==='schedules'?[{id:'delivery-1',title:'Community announcement',status:'UNCERTAIN',detail:'Delivery could not be confirmed.',at:new Date(),retry:false,url:null}]:[]}),
 'attention.review':()=>({note:'Review saved in activity.'}),'attention.close':()=>({resolved:true}),
 'recovery.list':()=>({actions:[]}), 'recovery.currentBalance':()=>({cash:100})
};
const context=new Proxy(function(){},{get:()=>context,apply:()=>Promise.resolve()});
function api(parts=[]){return new Proxy({}, {get(_,name){
 if(name==='useContext')return ()=>context;
 const key=parts.join('.');
 if(name==='useQuery')return (input,options={})=>{
   if(options.enabled===false)return {isLoading:true,isFetching:false};
   if(overrides[key])return {...overrides[key],refetch:()=>Promise.resolve()};
   if(!result[key])throw Error('Missing fixture query '+key);
   return {data:result[key](input),isLoading:false,isFetching:false,refetch:()=>Promise.resolve()};
 };
 if(name==='useMutation')return (options={})=>{
   const [state,setState]=React.useState({isLoading:false});
   return {...state,reset:()=>setState({isLoading:false}),mutate(input,callbacks={}){
     sent.push({key,input});setState({isLoading:true});
     const finish=error=>{if(error){setState({isLoading:false,error,isError:true});options.onError?.(error);callbacks.onError?.(error);}
       else {const data=result[key]?.(input)||{};setState({isLoading:false,isSuccess:true,data});options.onSuccess?.(data,input);callbacks.onSuccess?.(data,input);}};
     if(deferred)settle=finish;else finish();
   }};
 };
 return api([...parts,name]);
}});}
const trpc=api(),cache={};
let popState, replacements=[];
const router={query:{guild_id:guildId,command_id:'play'},pathname:'/dashboard/[guild_id]',asPath:'/dashboard/'+guildId,
 beforePopState:callback=>{popState=callback;},replace:url=>{replacements.push(url);return Promise.resolve(true);},push:()=>Promise.resolve(true)};
const jsx=(type,props,key)=>React.createElement(type,{...props,key});
let headlessExports;
function load(id){if(cache[id])return cache[id];const exports={};cache[id]=exports;modules[id](name=>{
 if(modules[name])return load(name);
 if(name==='react')return React;
 if(name==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:React.Fragment};
 if(name==='next/router')return {useRouter:()=>router};
 if(name==='next/head')return {__esModule:true,default:()=>null};
 if(name==='next/link')return {__esModule:true,default:({href,children})=>React.cloneElement(children,{href})};
 if(name==='react-toastify')return {toast:{success:message=>notices.push(message),warn:message=>notices.push(message),error:message=>notices.push(message)}};
 if(name==='@headlessui/react')return headlessExports;
 if(name.endsWith('/utils/trpc'))return {trpc};
 if(name.endsWith('/get-server-session'))return {requirePageSession:()=>{throw Error('Live session forbidden');}};
 if(name.includes('/AccountMenu'))return {__esModule:true,default:()=>React.createElement('span',null,'Preview account')};
 const relative=name.startsWith('@bbc-bot/api/src/')?'packages/api/src/'+name.slice('@bbc-bot/api/src/'.length):normalize(id.slice(0,id.lastIndexOf('/')+1)+name);
 for(const suffix of ['.tsx','.ts','/index.ts'])if(modules[relative+suffix])return load(relative+suffix);
 throw Error('Unexpected fixture import '+name);
},exports);return exports;}
function normalize(value){const parts=[];for(const part of value.split('/')){if(part==='..')parts.pop();else if(part!=='.')parts.push(part);}return parts.join('/');}
const headlessModule={exports:{}};loadHeadless(name=>name==='react'?React:ReactDOM,headlessModule,headlessModule.exports);headlessExports=headlessModule.exports;
const Provider=load('packages/dashboard/src/components/UnsavedChanges/UnsavedChanges.tsx').UnsavedChangesProvider;
let mounted;
function render(name,props={},layout=false){
 if(mounted)ReactDOM.flushSync(()=>mounted.unmount());
 mounted=ReactDOM.createRoot(document.getElementById('app'));
 const Page=load(screens[name]).default;
 const element=React.createElement(Page,{guildId,...props});
 ReactDOM.flushSync(()=>mounted.render(React.createElement(Provider,null,layout&&Page.getLayout?Page.getLayout(element):element)));
}
const assert=(value,message)=>{if(!value)throw Error(message);};
const button=text=>Array.from(document.querySelectorAll('button')).find(node=>node.textContent.trim()===text);
const click=text=>{const node=typeof text==='string'?button(text):text;assert(node&&!node.disabled,'Missing/enabled control: '+text);ReactDOM.flushSync(()=>node.click());};
const input=(node,value)=>{const prototype=node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(node,value);ReactDOM.flushSync(()=>node.dispatchEvent(new Event('input',{bubbles:true})));};
const select=(node,value)=>{node.value=value;ReactDOM.flushSync(()=>node.dispatchEvent(new Event('change',{bubbles:true})));};
const formWith=title=>Array.from(document.querySelectorAll('form')).find(node=>node.querySelector('h2')?.textContent===title);
const checks=[];
async function check(name,fn){try{await fn();checks.push({name,pass:true});}catch(error){checks.push({name,pass:false,error:error.message});}finally{deferred=false;confirmAnswer=true;for(const key of Object.keys(overrides))delete overrides[key];}}
async function run(){
await check('named role selection, existing grants, explicit revocation, and checkbox channels',()=>{
 render('configuration');const staff=formWith('Staff access');assert(staff.textContent.includes('@Moderators'),'Grant lacks role name');
 const roleSelect=staff.querySelector('select');assert(!roleSelect.textContent.includes('Integration')&&!roleSelect.textContent.includes('@everyone'),'Unassignable role shown');
 select(roleSelect,roleId);assert(staff.querySelector('input[type=checkbox]').checked,'Existing access was not loaded');
 click(staff.querySelector('input[type=checkbox]'));click('Save access');assert(sent.at(-1).key==='staff.save'&&sent.at(-1).input.capabilities.length===0,'Explicit revocation payload changed');
 const rulesForm=formWith('Channel rules');assert(!rulesForm.querySelector('select[multiple]'),'Modifier-key selection remains');
 click(rulesForm.querySelectorAll('input[type=checkbox]')[1]);click('Save channel rules');assert(sent.at(-1).input.commandChannelIds[0]===channelId,'Named channel not submitted');
});
await check('shop drafts survive rejected item switching, discard resets, and failed saves retain edits',async()=>{
 render('shop');const editor=formWith('Create an item');input(editor.querySelector('input'),'Draft item');
 await new Promise(resolve=>setTimeout(resolve,0));
 confirmAnswer=false;click('Edit');assert(formWith('Create an item').querySelector('input').value==='Draft item','Rejected switch lost draft');
 click('Discard changes');assert(editor.querySelector('input').value==='','Discard failed');
 input(editor.querySelector('input'),'Retry item');deferred=true;click('Save item');ReactDOM.flushSync(()=>settle({message:'Temporary failure'}));
 assert(editor.querySelector('input').value==='Retry item'&&!button('Save item').disabled,'Failed save lost retryable draft');
 ReactDOM.flushSync(()=>editor.requestSubmit());ReactDOM.flushSync(()=>settle());assert(document.getElementById('app').textContent.includes('Item saved.'),'Successful save not confirmed');
});
await check('navigation and refresh warn once, rejected history restores address, discard clears guards',()=>{
 render('shop');input(formWith('Create an item').querySelector('input'),'Unsaved');
 const link=document.createElement('a');link.href='/different-page';document.body.append(link);confirmAnswer=false;
 const before=notices.length;const allowed=link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
 assert(!allowed&&notices.length===before+1,'Dirty navigation not blocked once');
 const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);assert(unload.defaultPrevented,'Refresh guard absent');
 assert(popState()===false&&replacements.at(-1)===router.asPath,'Rejected history did not restore current path');
 click('Discard changes');const cleanUnload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(cleanUnload);assert(!cleanUnload.defaultPrevented,'Discard left stale guard');link.remove();
});
await check('multiple dirty forms share one navigation warning and role filtering preserves selection',()=>{
 render('configuration');const staff=formWith('Staff access');select(staff.querySelector('select'),roleId);
 input(staff.querySelector('input[type=search]'),'missing role');assert(staff.querySelector('select').value===roleId,'Searching cleared selected role');
 click(staff.querySelector('input[type=checkbox]'));click(formWith('Channel rules').querySelectorAll('input[type=checkbox]')[1]);
 const link=document.createElement('a');link.href='/another-page';document.body.append(link);confirmAnswer=false;const before=notices.length;
 assert(!link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))&&notices.length===before+1,'Multiple forms produced duplicate warnings');link.remove();
});
await check('permission save failure preserves draft; discard restores the saved role rules',()=>{
 render('permissions',{commandId:'play',roles,permissions:[]});click(document.querySelector('input[value=deny]'));deferred=true;click('Save permissions');
 assert(button('Saving…').disabled,'Pending save remained enabled');ReactDOM.flushSync(()=>settle({message:'Discord unavailable'}));
 assert(document.querySelector('input[value=deny]').checked,'Failure lost role draft');click('Discard changes');assert(document.querySelector('input[value=allow]').checked,'Discard did not restore saved access');
});
await check('compact activity expands to full filters and history',()=>{
 render('activity',{compact:true});assert(document.querySelectorAll('ol>li').length===5,'Overview is not limited to five');
 click('View full activity');assert(document.querySelectorAll('ol>li').length===7&&document.querySelector('input[type=search]'),'Full activity unavailable');
});
await check('unknown attention status cannot appear all clear',()=>{
 overrides['attention.list']={error:{message:'Unavailable'},isLoading:false};render('attention');
 assert(!document.getElementById('app').textContent.includes('No delivery or recovery records need attention.'),'Failed checks reported all clear');
 assert(document.querySelector('[role=alert]'),'Unknown status not announced');
});
await check('other servers use local-feature shortcuts without querying shared attention records',()=>{
 overrides['staff.available']={data:{guildId:'999999999999999999',capabilities:[]},isLoading:false};
 overrides['attention.list']={error:{message:'Should not be queried'},isLoading:false};render('overview');
 const text=document.getElementById('app').textContent;
 assert(text.includes('Manage commands')&&!text.includes('Create announcement')&&!text.includes('Couldn’t check announcements'),'Shared-only tools leaked into another server overview');
});
await check('operator tasks are separated and setup drafts survive a refreshed checklist',()=>{
 render('setup');assert(document.getElementById('app').textContent.includes('Administrator setup'),'Missing administrator section');
 const operator=Array.from(document.querySelectorAll('details')).find(node=>node.textContent.includes('Operator-only configuration'));
 assert(operator&&!operator.open&&operator.textContent.includes('GENERAL_CHANNEL_ID'),'Operator configuration not separated');
 const field=formWith('Shared economy settings').querySelector('input[type=number]');input(field,'125');click('Check again');assert(field.value==='125','Checklist refresh reset draft');
});
await check('contextual resolution requires a note, retains it on failure, and sends the selected record',async()=>{
 render('operations');click('Close reviewed record');await new Promise(resolve=>setTimeout(resolve,100));
 const dialog=document.querySelector('[role=dialog]');assert(dialog&&dialog.textContent.includes('Community announcement'),'Dialog lacks record context');
 assert(button('Mark resolved').disabled,'Empty review note can submit');input(dialog.querySelector('textarea'),'Verified Discord and coin history.');
 deferred=true;click('Mark resolved');ReactDOM.flushSync(()=>settle({message:'Record changed; check again.',data:{code:'CONFLICT'}}));
 assert(dialog.querySelector('textarea').value.includes('Verified')&&dialog.textContent.includes('Record changed'),'Failed resolution lost note or error');
 click('Mark resolved');assert(sent.at(-1).input.id==='delivery-1'&&sent.at(-1).input.source==='schedules','Wrong resolution target');ReactDOM.flushSync(()=>settle());
});
document.getElementById('result').textContent=JSON.stringify(checks);
document.getElementById('result').setAttribute('data-state',checks.every(check=>check.pass)?'passed':'failed');
}
if(screen){const selected=screens[screen]?screen:'overview';router.query.source=new URLSearchParams(location.search).get('source');router.pathname='/dashboard/[guild_id]'+(selected==='overview'?'':'/'+selected);render(selected,{commandId:'play',roles,permissions:[]},true);}
else run().catch(error=>{document.getElementById('result').textContent=error.stack;document.getElementById('result').setAttribute('data-state','failed');});
`;

async function main() {
  const css = (await require('postcss')([require('tailwindcss')({ content: Array.from(sources.keys(), file => path.join(root, file)), theme: { extend: {} }, plugins: [] })])
    .process(fs.readFileSync(path.join(root, 'packages/dashboard/src/styles/globals.css'), 'utf8'), { from: undefined })).css;
  const html = '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dashboard sample-data verification</title><style>' + css +
    '</style></head><body><div id="app"></div><pre id="result" data-state="running"></pre><script>' + react + '\n' + dom + '\nconst modules={' + modules + '};const screens=' + JSON.stringify(screens) +
    ';function loadHeadless(require,module,exports){' + headless + '\n}\n' + client + '</script></body></html>';
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(process.argv.includes('--serve') ? 3217 : 0, '127.0.0.1', resolve); });
  if (process.argv.includes('--serve')) { console.log(`Sample-data dashboard: http://127.0.0.1:3217/?screen=overview`); return; }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'botlog-usability-'));
  let browser;
  try {
    const executable = process.env.BOTLOG_BROWSER_BIN || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
    if (!executable) throw Error('Set BOTLOG_BROWSER_BIN to a Chromium executable.');
    let output = '';
    await new Promise((resolve, reject) => {
      browser = spawn(executable, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--dump-dom',
        '--virtual-time-budget=10000', '--user-data-dir=' + directory, 'http://127.0.0.1:' + server.address().port], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const timeout = setTimeout(() => { browser.kill(); reject(Error('Usability browser check timed out')); }, 45000);
      browser.stdout.on('data', data => { output += data; });
      browser.on('error', error => { clearTimeout(timeout); reject(error); });
      browser.on('close', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(Error('Browser exited with ' + code)); });
    });
    const match = output.match(/<pre id="result" data-state="(passed|failed)">([\s\S]*?)<\/pre>/);
    if (!match) throw Error('Browser produced no usability result.');
    const results = JSON.parse(match[2].replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
    for (const result of results) console.log(`${result.pass ? 'PASS' : 'FAIL'}: ${result.name}${result.error ? ': ' + result.error : ''}`);
    if (match[1] !== 'passed') process.exitCode = 1;
  } finally {
    if (browser && browser.exitCode === null) browser.kill();
    await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(directory), temporary = fs.realpathSync(os.tmpdir());
    if (path.dirname(resolved) !== temporary || !path.basename(resolved).startsWith('botlog-usability-')) throw Error('Unexpected usability fixture directory.');
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
