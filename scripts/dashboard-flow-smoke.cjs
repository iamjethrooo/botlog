// Real React and DOM with synthetic API responses. No login, .env, or application services.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const files = [
  'packages/dashboard/src/components/MemberShop/MemberShop.tsx',
  'packages/dashboard/src/components/CommunityActivities/CommunityActivities.tsx',
  'packages/dashboard/src/components/ListNavigation/ListNavigation.tsx',
  'packages/dashboard/src/components/ScheduleManager/ScheduleManager.tsx',
  'packages/dashboard/src/components/GiveawayManager/GiveawayManager.tsx',
  'packages/dashboard/src/components/ShopManager/ShopManager.tsx',
  'packages/dashboard/src/components/FormActions/FormActions.tsx',
  'packages/dashboard/src/components/UnsavedChanges/UnsavedChanges.tsx',
  'packages/dashboard/src/components/ResourcePicker/ResourcePicker.tsx',
  'packages/dashboard/src/pages/staff.tsx', 'packages/api/src/scheduleTime.ts',
];
const modules = files.map(file => JSON.stringify(file) + ':function(require,exports){' +
  ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText + '\n}').join(',') + ',' +
  JSON.stringify('@bbc-bot/node/userErrors.cjs') + ':function(require,exports){const module={exports};' +
  fs.readFileSync(path.join(root, 'packages/node/userErrors.cjs'), 'utf8') + '\nObject.assign(exports,module.exports);}';
const react = fs.readFileSync(path.join(path.dirname(require.resolve('react/package.json')), 'umd/react.development.js'), 'utf8');
const dom = fs.readFileSync(path.join(path.dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.development.js'), 'utf8');
const client = String.raw`
const sent = [], queries = [], notices = [];
window.confirm = message => { notices.push(message); return true; };
const item = {id:1,name:'Apple',description:'Fruit',price:20,buyPrice:20,stock:1,percentage:false};
const results = {
  'member.shop':()=>({balance:100,items:[item]}),
  'member.claimDaily':{status:'claimed',amount:25},
  'member.buy':{item,buyPrice:20,deliveryId:null},
  'staff.available':{guildId:'123456789012345678',capabilities:['ANNOUNCEMENTS']},
  'staff.channels':{channels:[]},
  'schedule.list':input=>({posts:[],nextCursor:input.cursor?undefined:'older-page'}),
  'events.list':{events:[{id:'event',title:'Community night',description:'Test',startsAt:new Date('2030-01-01T00:00:00Z'),going:0,capacity:1,rsvps:[],cancelled:false}]},
  'events.rsvp':{response:'GOING'}, 'events.create':{},
  'quests.list':{quests:[]},'quests.achievements':{claims:[]},'quests.create':{},
};
const context = new Proxy(function(){},{get:()=>context,apply:()=>Promise.resolve()});
function api(parts=[]){return new Proxy({}, {get(_,name){
  if(name==='useContext') return ()=>context;
  const key=parts.join('.');
  if(name==='useQuery') return input=>{
    queries.push({key,input});
    if(!(key in results)) throw Error('Unexpected fixture query '+key);
    const value=results[key];
    return {data:typeof value==='function'?value(input):value,isLoading:false,isFetching:false,error:null};
  };
  if(name==='useMutation') return (options={})=>{
    const [state,setState]=React.useState({isLoading:false});
    return {...state,reset:()=>setState({isLoading:false}),mutate(input,callbacks={}){
      sent.push({key,input});
      if(key==='member.buy'){item.price=25;item.stock=0;}
      const data=results[key]??{};
      setState({isLoading:false,isSuccess:true,data});
      options.onSuccess?.(data,input);callbacks.onSuccess?.(data,input);
    }};
  };
  return api([...parts,name]);
}});}
const trpc=api(),cache={};
const jsx=(type,props,key)=>React.createElement(type,{...props,key});
function load(id){
  if(cache[id]) return cache[id];
  const exports={};cache[id]=exports;
  modules[id](name=>{
    if(modules[name]) return load(name);
    if(name==='react') return React;
    if(name==='react/jsx-runtime') return {jsx,jsxs:jsx,Fragment:React.Fragment};
    if(name==='next/router') return {useRouter:()=>({})};
    if(name.endsWith('/utils/trpc')) return {trpc};
    if(name==='next/head') return {__esModule:true,default:()=>null};
    if(name.includes('/AccountMenu/')) return {__esModule:true,default:()=>null};
    if(name.endsWith('/get-server-session')) return {requirePageSession:()=>{throw Error('Live sessions forbidden');}};
    let resolved;
    if(name.startsWith('@bbc-bot/api/src/')) resolved='packages/api/src/'+name.slice('@bbc-bot/api/src/'.length);
    else {
      const segments=(id.slice(0,id.lastIndexOf('/')+1)+name).split('/'), normalized=[];
      for(const segment of segments){if(segment==='..') normalized.pop();else if(segment!=='.') normalized.push(segment);}
      resolved=normalized.join('/');
    }
    for(const suffix of ['.ts','.tsx']) if(modules[resolved+suffix]) return load(resolved+suffix);
    throw Error('Unexpected fixture import '+name);
  },exports);
  return exports;
}
let mounted;
function render(id,props={}){
  if(mounted) ReactDOM.flushSync(()=>mounted.unmount());
  mounted=ReactDOM.createRoot(document.getElementById('app'));
  ReactDOM.flushSync(()=>mounted.render(React.createElement(load(id).default,props)));
}
function assert(value,message){if(!value)throw Error(message);}
function click(text){
  const button=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===text);
  assert(button&&!button.disabled,'Missing or disabled button '+text);
  ReactDOM.flushSync(()=>button.click());
}
function setInput(name,value){
  const input=document.querySelector('input[name="'+name+'"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
  ReactDOM.flushSync(()=>input.dispatchEvent(new Event('input',{bubbles:true})));
}
async function run(){
  render('packages/dashboard/src/components/MemberShop/MemberShop.tsx');
  click('Claim daily reward');click('Buy');click('Retry same purchase');
  const buys=sent.filter(row=>row.key==='member.buy');
  assert(buys.length===2&&buys[0].input.requestId===buys[1].input.requestId,'Purchase retry lost its request identity');
  assert(buys[1].input.expectedPrice===20,'Purchase retry changed its original price');
  render('packages/dashboard/src/components/ScheduleManager/ScheduleManager.tsx');
  click('Next');
  assert(queries.filter(row=>row.key==='schedule.list').at(-1).input.cursor==='older-page','Schedule next page did not request its cursor');
  const view=document.querySelector('nav select');view.value='history';
  ReactDOM.flushSync(()=>view.dispatchEvent(new Event('change',{bubbles:true})));
  const last=queries.filter(row=>row.key==='schedule.list').at(-1).input;
  assert(last.view==='history'&&!last.cursor,'Switching view retained an old page cursor');
  render('packages/dashboard/src/components/CommunityActivities/CommunityActivities.tsx');
  click('Going');
  assert(sent.some(row=>row.key==='events.rsvp'&&row.input.response==='GOING'),'Event RSVP did not reach the API');
  render('packages/dashboard/src/components/CommunityActivities/CommunityActivities.tsx',{guildId:'123456789012345678'});
  const forms=[...document.querySelectorAll('form')],questForm=forms.at(-1);
  const title=questForm.querySelector('input[name="title"]');title.value='First achievement';
  ReactDOM.flushSync(()=>questForm.requestSubmit());
  const quest=sent.find(row=>row.key==='quests.create');
  assert(quest&&quest.input.reward===0,'New quests must default to achievement-only');
  assert(notices.some(message=>message.includes('0 newly created coins')),'Quest creation omitted its reward budget confirmation');
  render('packages/dashboard/src/pages/staff.tsx');
  const visible=document.getElementById('app').textContent;
  assert(visible.includes('ANNOUNCEMENTS'),'Granted staff tool is missing');
  assert(!visible.includes('GIVEAWAYS')&&!visible.includes('SHOP'),'An ungranted staff tool is visible');
  document.getElementById('result').textContent='PASS: member claims/purchase retries, schedule paging, RSVP, quest defaults, and staff scope';
  document.getElementById('result').setAttribute('data-state','passed');
}
run().catch(error=>{document.getElementById('result').textContent='FAIL: '+error.message;document.getElementById('result').setAttribute('data-state','failed');});
`;

async function main() {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, 'botlog-browser-fixture-'));
  const html = '<!doctype html><html><body><div id="app"></div><pre id="result" data-state="running">Running</pre><script>' +
    react + '\n' + dom + '\nconst modules={' + modules + '};\n' + client + '</script></body></html>';
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
  let browser;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const executable = process.env.BOTLOG_BROWSER_BIN || (process.platform === 'win32'
      ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file))
      : 'google-chrome');
    if (!executable) throw Error('Set BOTLOG_BROWSER_BIN to a Chromium browser executable.');
    const args = ['--headless','--disable-gpu','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check',
      '--disable-background-networking','--disable-sync','--dump-dom','--virtual-time-budget=10000',
      '--user-data-dir=' + path.join(directory, 'profile'), 'http://127.0.0.1:' + server.address().port];
    if (process.platform !== 'win32') args.unshift('--no-sandbox');
    let output = '';
    await new Promise((resolve, reject) => {
      browser = spawn(executable, args, { windowsHide: true, stdio: ['ignore','pipe','ignore'] });
      const timeout = setTimeout(() => { browser.kill(); reject(Error('Synthetic browser check timed out')); }, 45000);
      browser.stdout.on('data', data => { output += data; });
      browser.on('error', error => { clearTimeout(timeout); reject(error); });
      browser.on('close', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(Error('Browser exited with ' + code)); });
    });
    const result = output.match(/<pre id="result" data-state="(passed|failed)">([^<]*)<\/pre>/);
    if (!result || result[1] !== 'passed') throw Error(result?.[2] ?? 'Browser did not finish the fixture.');
    console.log(result[2]);
  } finally {
    if (browser && browser.exitCode === null) browser.kill();
    await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(directory);
    if (path.dirname(resolved) !== tempRoot || resolved !== directory) throw Error('Unexpected browser fixture directory.');
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
