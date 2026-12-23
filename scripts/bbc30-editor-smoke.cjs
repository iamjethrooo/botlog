// Synthetic browser fixture: real React/DOM, actual page/components, fake tRPC only.
// node scripts/bbc30-editor-smoke.cjs [--page-source path/to/pre-extraction-page.txt]
// Open the printed loopback URL. Results print here and in the browser. No env/login/Discord.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const page = 'packages/dashboard/src/pages/dashboard/[guild_id]/commands/[command_id]/index.tsx';
const files = [page,
  'packages/dashboard/src/components/CommandPermissionsEditor/CommandPermissionsEditor.tsx',
  'packages/dashboard/src/components/CommandPermissionsEditor/RolePermissionPicker.tsx',
  'packages/api/src/commandPermissions.ts'];
const override = process.argv.indexOf('--page-source');
const modules = files.filter(f => fs.existsSync(path.join(root, f))).map(f => {
  const source = fs.readFileSync(f === page && override !== -1 ? process.argv[override + 1] : path.join(root, f), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true
  } }).outputText;
  return `${JSON.stringify(f)}:function(require,exports){${js}\n}`;
}).join(',\n');
const react = fs.readFileSync(path.join(path.dirname(require.resolve('react/package.json')), 'umd/react.development.js'), 'utf8');
const dom = fs.readFileSync(path.join(path.dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.development.js'), 'utf8');
const client = String.raw`
const fixture = { query: { guild_id: 'guild', command_id: 'one' }, messages: [], sent: [], invalidations: 0 };
const roles = [{id:'guild', name:'@everyone', color:0}, {id:'a', name:'Alpha', color:0}, {id:'b', name:'Beta', color:16711680}];
const data = (permissions = []) => ({command:{id:fixture.query.command_id,name:fixture.query.command_id},channels:[],roles,
  permissions:{id:fixture.query.command_id,application_id:'app',guild_id:'guild',permissions}});
const trpc = { guild:{getGuildAndUser:{useQuery:()=>fixture.owner}}, command:{
  getCommandAndGuildChannels:{useQuery:()=>fixture.result},
  editCommandPermissions:{useMutation:()=>{
    const [isLoading, pending] = React.useState(false);
    return {isLoading, mutate(input, options){ fixture.sent.push(input); pending(true);
      fixture.settle = error => {pending(false); if(error) options.onError?.(error); else options.onSuccess?.({}); options.onSettled?.();};
    }}; } }
}, useContext:()=>({command:{getCommandAndGuildChannels:{invalidate:()=>{fixture.invalidations++;}}}})};
const jsx = (type, props, key) => React.createElement(type, {...props,key});
const cache = {};
function load(id){
  if(cache[id]) return cache[id];
  if(!modules[id]) throw Error('Unexpected fixture module: '+id);
  const exports = {}; cache[id]=exports;
  modules[id](name=>{
    if(name==='react') return React;
    if(name==='react/jsx-runtime') return {jsx,jsxs:jsx,Fragment:React.Fragment};
    if(name==='next/router') return {useRouter:()=>({query:fixture.query,push:()=>{}})};
    if(name==='react-toastify') return {toast:{success:m=>fixture.messages.push(['success',m]),error:m=>fixture.messages.push(['error',m])}};
    if(name.endsWith('/utils/trpc')) return {trpc};
    if(name.endsWith('/DashboardLayout')) return {default:({children})=>children};
    if(name.endsWith('/get-server-session')) return {getServerSession:()=>{throw Error('No server session in fixture');}};
    let resolved;
    if(name.startsWith('@bbc-bot/api/src/')) resolved='packages/api/src/'+name.slice('@bbc-bot/api/src/'.length);
    else if(name.startsWith('.')) {
      const parts=(id.slice(0,id.lastIndexOf('/')+1)+name).split('/'), normalized=[];
      for(const p of parts) {if(p==='..') normalized.pop(); else if(p!=='.') normalized.push(p);}
      resolved=normalized.join('/');
    }
    for(const ext of ['.ts','.tsx','/index.ts']) if(modules[resolved+ext]) return load(resolved+ext);
    throw Error('Unexpected fixture import: '+name);
  },exports);
  return exports;
}
const Page = load(page).default;
const host=document.getElementById('app'); let mounted;
function render(){ ReactDOM.flushSync(()=>mounted.render(React.createElement(Page))); }
function reset(permissions=[]){
  if(mounted) ReactDOM.flushSync(()=>mounted.unmount());
  fixture.query={guild_id:'guild',command_id:'one'}; fixture.messages=[]; fixture.sent=[]; fixture.invalidations=0;
  fixture.owner={data:{guild:{id:'guild'}},isLoading:false}; fixture.result={data:data(permissions),isLoading:false};
  mounted=ReactDOM.createRoot(host); render();
}
const eq=(a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error(JSON.stringify(a)+' != '+JSON.stringify(b));};
const ok=(v,m)=>{if(!v)throw Error(m);};
function click(el){ok(el,'Missing click target'); ReactDOM.flushSync(()=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));}
const radio=value=>host.querySelector('input[value="'+value+'"]');
const save=()=>host.querySelector('button');
const option=name=>Array.from(host.querySelectorAll('div')).find(e=>e.textContent===name && e.className.includes('hover:bg-slate-700'));
const add=()=>click(Array.from(host.querySelectorAll('div')).find(e=>e.textContent==='+' && e.className.includes('hover:cursor-pointer')));
const chip=name=>Array.from(host.querySelectorAll('div')).find(e=>e.textContent==='@'+name && e.className.includes('rounded-lg'));
const remove=name=>{ok(chip(name)?.querySelector('svg'),'Missing remove '+name);click(chip(name).querySelector('svg'));};
const select=name=>{add();ok(option(name),'Missing option '+name+' in '+host.textContent);click(option(name));};
const results=[];
async function check(name,fn){try{await fn();results.push({name,pass:true});}catch(error){results.push({name,pass:false,error:error.message});}}
(async()=>{
await check('initial load, owner/query errors and everyone default',()=>{
 reset();ok(radio('allow').checked,'default allow');
 fixture.result={isLoading:true};render();eq(host.textContent,'Loading...');
 fixture.result={error:{message:'Discord returned 403'},isLoading:false};render();eq(host.textContent,'Discord returned 403');
 fixture.owner={error:{message:'Guild unavailable'},isLoading:false};render();eq(host.textContent,'Guild unavailable');
});
await check('everyone deny, unknown/deleted roles and non-role overrides',()=>{
 reset([{id:'guild',type:1,permission:false},{id:'a',type:1,permission:true},{id:'deleted',type:1,permission:true},{id:'b',type:2,permission:true},{id:'channel',type:3,permission:false}]);
 ok(radio('deny').checked,'everyone deny');ok(chip('Alpha'),'allowed Alpha');ok(!chip('Beta'),'user override is not a role');
 click(save());eq(fixture.sent[0],{guildId:'guild',commandId:'one',permissions:[{id:'a',type:1,permission:true}],type:'deny'});
});
await check('selection, removal, movement and radio draft retention; exact payload',()=>{
 reset([{id:'a',type:1,permission:true},{id:'b',type:1,permission:false}]);
 ok(chip('Beta'),'deny Beta');remove('Beta');ok(!chip('Beta'),'removed Beta');
 select('Alpha');ok(chip('Alpha'),'move Alpha to deny');
 add();ok(!option('Alpha'),'selected role filtered');ok(!option('@everyone'),'everyone filtered');click(Array.from(host.querySelectorAll('div')).find(e=>e.textContent==='+' && e.className.includes('hover:cursor-pointer')));
 click(radio('deny'));ok(!chip('Alpha'),'Alpha removed from allow');select('Beta');
 click(radio('allow'));ok(chip('Alpha'),'radio retains deny draft');click(save());
 eq(fixture.sent[0],{guildId:'guild',commandId:'one',permissions:[{id:'a',type:1,permission:false}],type:'allow'});
 ReactDOM.flushSync(()=>fixture.settle());click(radio('deny'));ok(chip('Beta'),'radio retains allow draft');
 select('Alpha');click(save());eq(fixture.sent[1].permissions,[{id:'b',type:1,permission:true},{id:'a',type:1,permission:true}]);
});
await check('save pending/success/failure and refresh retain unsaved draft',()=>{
 reset();select('Alpha');click(save());ok(save().disabled,'save disabled while pending');eq(fixture.messages,[]);
 ReactDOM.flushSync(()=>fixture.settle());ok(!save().disabled,'success enables save');eq(fixture.messages,[['success','Permissions updated!']]);eq(fixture.invalidations,1);
 fixture.result={data:data([]),isLoading:false};render();ok(chip('Alpha'),'refresh retains draft');
 click(save());ReactDOM.flushSync(()=>fixture.settle({message:'Updating command permissions: Discord returned 429'}));
 ok(!save().disabled,'failure enables retry');eq(fixture.invalidations,1);eq(fixture.messages[1],['error','Updating command permissions: Discord returned 429']);ok(chip('Alpha'),'failure retains draft');
});
await check('cached command navigation retains stale draft (existing limitation)',()=>{
 reset();select('Alpha');fixture.query.command_id='two';fixture.result={data:data([{id:'guild',type:1,permission:false}]),isLoading:false};render();
 ok(host.textContent.includes('Edit /two'),'new command heading');ok(radio('allow').checked,'old radio retained');ok(chip('Alpha'),'old draft retained');
 click(save());eq(fixture.sent[0],{guildId:'guild',commandId:'two',permissions:[{id:'a',type:1,permission:false}],type:'allow'});
});
await check('uncached command navigation unmounts draft during loading',()=>{
 reset();select('Alpha');fixture.query.command_id='two';fixture.result={isLoading:true};render();eq(host.textContent,'Loading...');
 fixture.result={data:data([{id:'guild',type:1,permission:false}]),isLoading:false};render();ok(radio('deny').checked,'new initial mode');ok(!chip('Alpha'),'draft reset after unmount');
});
document.getElementById('results').textContent=JSON.stringify(results,null,2);
await fetch('/result',{method:'POST',body:JSON.stringify(results)});
})();
`;
const html = `<!doctype html><title>BBC-30 synthetic editor fixtures</title><h1>BBC-30 synthetic editor fixtures</h1><pre id="results">Running...</pre><div id="app"></div><script>${react}</script><script>${dom}</script><script>const modules={${modules}};const page=${JSON.stringify(page)};${client}</script>`;
const server = http.createServer((req,res)=>{
  if(req.url==='/' && req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
  if(req.url==='/result' && req.method==='POST'){
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
      const results=JSON.parse(body);console.log(JSON.stringify(results,null,2));
      res.end('recorded');server.close();process.exitCode=results.every(r=>r.pass)?0:1;
    });return;
  }
  res.writeHead(404).end();
});
server.listen(0,'127.0.0.1',()=>console.log(`Open http://127.0.0.1:${server.address().port}/`));
