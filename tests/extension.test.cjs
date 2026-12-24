// node --test tests/extension.test.cjs   (Node 22+; no browser or network)
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(saved={enabled:true,mode:'rule',activeNode:'1'}) {
  const listeners = {}, timers = new Set();
  const on = key => ({addListener:f=>listeners[key]=f});
  const sim = {calls:[], applies:[], alarms:0, listeners, timers, views:[], instance:1, node:'1', results:{}, ready:true};
  const chrome = {
    alarms:{get:async()=>sim.alarms || null,clear:async()=>{sim.alarms=0},create:async()=>{sim.alarms++},onAlarm:on('alarm')},
    storage:{local:{get:async()=>structuredClone(saved),set:async({view})=>{sim.view=structuredClone(view);sim.views.push(sim.view)}}},
    runtime:{onStartup:on('startup'),onInstalled:on('installed'),onMessage:on('message')},
    action:{setIcon:async()=>{},setBadgeText:async({text})=>sim.badge=text,setBadgeBackgroundColor:async()=>{}},
    proxy:{settings:{onChange:on('control'),
      set:async({value})=>{ if(sim.deny)throw Error();sim.value=value;sim.applies.push(value.mode) },
      clear:async()=>{sim.value=null;sim.applies.push('clear')},
      get:async()=>({value:sim.value,levelOfControl:sim.control || 'controlled_by_this_extension'})
    }}
  };
  sim.check = (id,status='ok') => ({id,status,latency:status==='ok'?31:0,server:'s'+id,error:status==='ok'?'':'proxy_failed'});
  sim.handle = async (action,id) => {
    if (action==='switch') {sim.node=id;sim.instance++}
    if (action==='recover') {sim.ready=true;return {ok:true}}
    return {ok:true,check:sim.check(id)};
  };
  async function fetch(url,opts) {
    const u=new URL(url);
    if(sim.offline) throw Error('no helper');
    if(sim.hang) return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error())));
    let body;
    if(opts.method==='POST') {
      const [,,action,id,token]=u.pathname.split('/');
      sim.calls.push(action+id);
      sim.results[token]=await sim.handle(action,id);
      body={accepted:true};
    } else {
      sim.getCount=(sim.getCount||0)+1;
      body={api:4,port:7890,running:true,ready:sim.ready,node:sim.node,server:'s'+sim.node,
        instance:String(sim.instance),result:sim.results[u.searchParams.get('op')]};
    }
    return {ok:true,json:async()=>body};
  }
  const ctx = vm.createContext({chrome,fetch,console,crypto,structuredClone,AbortController,
    setTimeout(fn,ms){if(ms===750)return setImmediate(fn);timers.add(fn);return fn},
    clearTimeout(fn){timers.delete(fn)},importScripts:f=>vm.runInContext(read(f),ctx)});
  vm.runInContext(read('background.js'),ctx);
  sim.ctx=ctx;
  sim.send=(action,args={})=>ctx.dispatch({action,...args});
  return sim;
}

test('first load, repeated sync and current line click: one alarm, one test, no restart',async()=>{
  const s=setup();await s.send('sync');await s.send('switch',{id:'1'});await s.send('sync');
  assert.deepEqual(s.calls,['test1']);assert.equal(s.alarms,1);assert.equal(s.timers.size,0);
  assert.equal(s.view.actual,'1');assert.equal(s.badge,'ON');
});
test('disabled and direct: no helper call; clear control vs force direct',async()=>{
  const s=setup({enabled:false});await s.send('sync');assert.equal(s.value,null);
  await s.send('preferences',{enabled:true,mode:'direct'});assert.equal(s.value.mode,'direct');
  assert.equal(s.badge,'');assert.equal(s.getCount,undefined);
});
test('startup when helper is offline, then reconcile saved line and follow external changes',async()=>{
  const s=setup({enabled:true,activeNode:'2'});s.offline=true;await s.send('sync');
  assert.ok(s.view.helperError);assert.equal(s.view.actual,null);s.offline=false;await s.send('sync');
  assert.equal(s.view.actual,'2');assert.deepEqual(s.calls,['switch2']);s.node='1';s.instance++;
  await s.send('sync');assert.equal(s.view.desired,'1');assert.deepEqual(s.calls,['switch2','test1']);
});
test('mode changes apply immediately during refresh; duplicate refresh merges and new selection wins',async()=>{
  const s=setup();await s.send('sync');const gate=Promise.withResolvers();const normal=s.handle;
  s.handle=async (action,id)=>{if(action==='test')await gate.promise;return normal(action,id)};
  const refresh=s.send('refresh');await tick();const duplicate=s.send('refresh');
  const mode=s.send('preferences',{mode:'global'});await tick();assert.equal(s.value.mode,'fixed_servers');
  const change=s.send('switch',{id:'2'});await tick();gate.resolve();
  await Promise.all([refresh,duplicate,mode,change]);assert.deepEqual(s.calls,['test1','test1','switch2']);
  assert.equal(s.view.actual,'2');assert.equal(s.view.busy,'');assert.equal(s.timers.size,0);
});
test('switch 1->2->1: last choice wins without marking 2 down',async()=>{
  const s=setup();await s.send('sync');const gate=Promise.withResolvers();const normal=s.handle;
  s.handle=async (a,id)=>{if(id==='2')await gate.promise;return normal(a,id)};
  const one=s.send('switch',{id:'2'});await tick();const two=s.send('switch',{id:'1'});await tick();
  gate.resolve();await Promise.all([one,two]);assert.deepEqual(s.calls,['test1','switch2','switch1']);
  assert.equal(s.view.nodes['2'].status,'ok');assert.equal(s.view.actual,'1');assert.equal(s.view.desired,'1');
});
test('failed switch adopts confirmed rollback and reports failure',async()=>{
  const s=setup();await s.send('sync');s.handle=async()=>({ok:false,error:'start_failed',rollback:'ok',check:s.check('1')});
  await s.send('switch',{id:'2'});assert.equal(s.view.desired,'1');assert.equal(s.view.actual,'1');
  assert.match(s.view.notice,/已恢复/);assert.equal(s.view.job,null);assert.equal(s.view.busy,'');
});
test('running process never overwrites failed check, preserves last success time, tests both routes',async()=>{
  const s=setup();await s.send('sync');const last=s.view.nodes['1'].lastSuccess;
  s.handle=async(a,id)=>({ok:id==='2',check:s.check(id,id==='1'?'down':'ok')});
  await s.send('refresh');await s.send('sync');assert.deepEqual(s.calls,['test1','test1','test2']);
  assert.equal(s.view.nodes['1'].status,'down');assert.equal(s.view.nodes['1'].latency,0);
  assert.equal(s.view.nodes['1'].lastSuccess,last);assert.equal(s.badge,'!');
});
test('interrupted worker recovers completed operation without a duplicate switch',async()=>{
  const token='a'.repeat(32);
  const s=setup({view:{enabled:true,desired:'2',align:true,job:{action:'switch',id:'2',token},busy:'switch'}});
  s.node='2';s.results[token]={ok:true,check:s.check('2')};await s.send('sync');
  assert.equal(s.view.actual,'2');assert.equal(s.view.job,null);assert.deepEqual(s.calls,[]);
});
test('status timeout releases lock; next query can recover',async()=>{
  const s=setup();s.hang=true;const waiting=s.send('sync');await tick();assert.equal(s.timers.size,1);
  for(const expire of s.timers)expire();await waiting;assert.equal(s.timers.size,0);assert.match(s.view.helperError,/超时/);
  s.hang=false;await s.send('sync');assert.equal(s.view.helperError,'');assert.equal(s.view.actual,'1');
});
test('disable cancels remaining refresh and queued switch; mode applied before network finishes',async()=>{
  const s=setup();await s.send('sync');const gate=Promise.withResolvers();s.handle=()=>gate.promise;
  const refresh=s.send('refresh');await tick();const queued=s.send('switch',{id:'2'});await tick();
  await s.send('preferences',{enabled:false});assert.equal(s.value,null);gate.resolve({ok:true,check:s.check('1')});
  await Promise.all([refresh,queued]);assert.deepEqual(s.calls,['test1','test1']);assert.equal(s.view.enabled,false);
});
test('proxy API rejection is visible',async()=>{
  const s=setup();s.deny=true;await s.send('sync');assert.ok(s.view.proxyError);assert.equal(s.badge,'!');
});
test('PAC routes main and related domains without suffix confusion',async()=>{
  const s=setup();await s.send('sync');const pac=vm.createContext({isPlainHostName:h=>!h.includes('.')});
  vm.runInContext(s.value.pacScript.data,pac);
  for(const host of ['github.com','API.GITHUB.COM.','github.dev','ghcr.io','githubcopilot.com','githubstatus.com',
    'raw.githubusercontent.com','github.githubassets.com','codeload.github.com','release-assets.githubusercontent.com']) {
    assert.equal(pac.FindProxyForURL('',host),'PROXY 127.0.0.1:7890',host);
  }
  for(const host of ['localhost','127.0.0.1','examplegithub.com','github.com.example.org']) assert.equal(pac.FindProxyForURL('',host),'DIRECT');
});

test('loss of proxy control changes badge even with a healthy route',async()=>{
  const s=setup();await s.send('sync');s.control='controlled_by_other_extensions';
  await s.listeners.control({});assert.ok(s.view.proxyError);assert.equal(s.badge,'!');
});
test('retry after recovery failure and user-triggered update remain available',async()=>{
  const s=setup();s.ready=false;const oldHandler=s.handle;
  s.handle=async (action,id)=>action==='recover'?{ok:false,error:'start_failed'}:oldHandler(action,id);
  await s.send('sync');assert.equal(s.view.busy,'');assert.equal(s.view.align,false);
  await s.send('update');assert.deepEqual(s.calls,['recover1','update1']);
});
test('direct mode wins over a running refresh and cancels the next test',async()=>{
  const s=setup();await s.send('sync');const gate=Promise.withResolvers();s.handle=()=>gate.promise;
  const refresh=s.send('refresh');await tick();await s.send('preferences',{mode:'direct'});
  assert.equal(s.value.mode,'direct');assert.equal(s.alarms,0);
  gate.resolve({ok:true,check:s.check('1')});await refresh;assert.deepEqual(s.calls,['test1','test1']);assert.equal(s.badge,'');
});
