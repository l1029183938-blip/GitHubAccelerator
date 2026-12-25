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
      if (action==='cancel') sim.cancelled=true;
      else sim.results[token]=await sim.handle(action,id,opts.body);
      body={accepted:true};
    } else {
      sim.getCount=(sim.getCount||0)+1;
      body={api:4,batchTest:sim.batchTest,personal:sim.personal,subscriptions:true,best:sim.best,optimizer:true,regional:true,port:7890,running:true,ready:sim.ready,node:sim.node,server:'s'+sim.node,
        instance:String(sim.instance),result:sim.results[u.searchParams.get('op')]};
      if (body.result?.checks && sim.pollBatch) Object.assign(body,await sim.pollBatch(body.result));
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

test('prioritized results use stable IDs, no implicit switch; reordering keeps live line', async()=>{
  const s=setup();
  const a='p0123456789abcdef', b='pfedcba9876543210';
  const row=id=>({id,server:'s'+id,checkedAt:Date.now(),successes:3,median:700});
  s.best=[row(a),row(b)];
  await s.send('sync');
  assert.equal(s.view.nodes[a].latency,700);
  await s.send('optimize');
  assert.equal(s.view.actual,'1');
  await s.send('switch',{id:a});
  s.best.reverse();await s.send('sync');
  assert.equal(s.view.actual,a); assert.equal(s.view.best[1].id,a);
  s.best=[];await s.send('sync');assert.equal(s.view.actual,a);
  await s.send('switch',{id:'2'});assert.equal(s.view.actual,'2');
  assert.deepEqual(s.calls.filter(c=>c.startsWith('switch')),['switch'+a,'switch2']);
});

test('regional run keeps the current route outside the new top two, even with more than five results',async()=>{
  const s=setup();
  const best=Array.from({length:8},(_,i)=>({id:'p'+String(i).padStart(16,'0'),region:['US','JP','FR','SG'][Math.floor(i/2)],server:'host'+i,checkedAt:Date.now(),median:510,successes:3}));
  s.best=best;await s.send('sync');
  assert.equal(s.view.best.length,8);
  await s.send('switch',{id:best[7].id});
  s.best=best.slice(0,7);
  await s.send('optimize',{region:'JP'});
  assert.ok(s.calls.includes('optimizeJP'));
  assert.equal(s.view.actual,best[7].id);
  assert.equal(s.calls.filter(a=>a.startsWith('switch')).length,1);
});

test('personal nodes use their names even if a previous exit disagrees',async()=>{
  const s=setup(),id='u1234567890abcdef';
  s.personal=[{id,group:'Private',name:'Japan',server:'s'+id,config:'fixture'}];
  const normal=s.handle;
  s.handle=async(a,k)=>{ const v=await normal(a,k); if(v.check)v.check.region='TH';return v; };
  await s.send('sync');assert.equal(s.view.personal.length,1);assert.equal(s.view.personal[0].config,undefined);
  await s.send('refresh',{source:'personal'});assert.equal(s.view.nodes[id].region,'JP');assert.equal(s.view.actual,'1');
  await s.send('switch',{id});assert.equal(s.view.actual,id);
  await s.send('refresh',{source:'free'});assert.equal(s.view.actual,id);
  assert.deepEqual(s.calls.slice(-2),['test1','test2']);
});

test('legacy private rows use the same name-based regions for display and refresh',async()=>{
  const s=setup();
  const names=['JP AWS日本02','🇯🇵 Tokyo','US 洛杉矶 01','新加坡 03','法国 巴黎','泰国 1','Node 18'];
  s.personal=names.map((name,i)=>({id:'u'+String(i).padStart(16,'0'),name,region:'TH',group:'Example'}));
  await s.send('sync');
  assert.deepEqual(s.view.personal.map(r=>r.region),['JP','JP','US','SG','FR','TH','ZZ']);
  s.calls.length=0;
  await s.send('refresh',{source:'personal',region:'JP'});
  assert.deepEqual(s.calls,s.personal.slice(0,2).map(r=>'test'+r.id));
  await s.send('refresh',{source:'personal',region:'US'});
  assert.equal(s.calls.at(-1),'test'+s.personal[2].id);
});

function setupBatch() {
  const s=setup();
  s.batchTest=true;
  s.personal=['JP Japan','日本 02','US West','东京 01','日本 04'].map((name,i)=>({id:'u'+String(i).padStart(16,'0'),name,group:'Test'}));
  s.ids=s.personal.map(r=>r.id);
  const base=s.handle;
  s.handle=async (action,id,body)=>{
    if(action!=='batch') return base(action,id);
    s.sent=body.split(',');
    return {ok:true,checks:s.sent.map(k=>s.check(k))};
  };
  return s;
}

test('batch refresh prioritizes active and visible personal routes within the selected region',async()=>{
  const s=setupBatch();await s.send('sync');await s.send('switch',{id:s.ids[1]});
  await s.send('refresh',{source:'personal',region:'JP',visible:[s.ids[3],s.ids[2],'2']});
  assert.deepEqual(s.sent,[s.ids[1],s.ids[3],s.ids[0],s.ids[4]]);
  assert.equal(s.view.nodes[s.ids[2]],undefined);
  assert.equal(s.view.actual,s.ids[1]);
  await s.send('refresh',{source:'personal',visible:[s.ids[3]]});
  assert.deepEqual(s.sent.slice(0,2),[s.ids[1],s.ids[3]]);
  assert.equal(s.view.busy,'');assert.equal(s.view.job,null);
});

test('stop preserves completed measurements and leaves pending nodes untested',async()=>{
  const s=setupBatch();await s.send('sync');
  s.pollBatch=async result=>{
    const checks=result.checks.slice(0,1);
    return s.cancelled ? {result:{ok:true,checks,cancelled:true}} : {busy:'batch',testing:s.ids.slice(1),checks};
  };
  const refresh=s.send('refresh',{source:'personal'});await tick();
  assert.equal(s.view.job.done,1);assert.equal(s.view.nodes[s.ids[0]].status,'ok');
  await s.send('stopRefresh');await refresh;
  assert.equal(s.view.job,null);assert.equal(s.view.nodes[s.ids[1]],undefined);
  assert.match(s.view.notice,/已停止/);
});

test('switch interrupts personal refresh before reconfiguring the active route',async()=>{
  const s=setupBatch();await s.send('sync');
  s.pollBatch=async()=>s.cancelled?{result:{ok:true,cancelled:true,checks:[]}}:{busy:'batch',checks:[]};
  const refresh=s.send('refresh',{source:'personal'});await tick();
  await Promise.all([s.send('switch',{id:s.ids[4]}),refresh]);
  assert.ok(s.cancelled);assert.equal(s.view.actual,s.ids[4]);assert.equal(s.view.busy,'');
  assert.ok(s.calls.indexOf('cancel1')<s.calls.indexOf('switch'+s.ids[4]));
});

test('optimization notice expires after five seconds, including while the popup is closed', async()=>{
  const s=setup();await s.send('sync');
  const start=Date.now();await s.send('optimize');
  const until=s.view.noticeUntil;
  assert.match(s.view.notice,/推荐/);
  assert.ok(until>=start+5000 && until<=Date.now()+5000);
  await s.send('sync');assert.equal(s.view.noticeUntil,until);
  const reopened=setup({view:{...s.view,noticeUntil:Date.now()-1}});
  await reopened.send('sync');assert.equal(reopened.view.notice,'');
});

test('errors persist and closing an older notice cannot dismiss a new one',async()=>{
  const s=setup();await s.send('sync');await s.send('reconnect');
  const oldId=s.view.noticeId;
  s.handle=async()=>({ok:false,error:'download_failed'});
  await s.send('update');assert.equal(s.view.noticeUntil,0);
  await s.send('dismissNotice',{id:oldId});assert.match(s.view.notice,/下载失败/);
  await s.send('dismissNotice',{id:s.view.noticeId});
  await s.send('sync');assert.equal(s.view.notice,'');
});
