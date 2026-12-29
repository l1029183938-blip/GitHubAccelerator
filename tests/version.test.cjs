const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const code=fs.readFileSync(require('node:path').join(__dirname,'../version.js'),'utf8');
function env(){
  const ctx=vm.createContext({AbortController,setTimeout,clearTimeout,atob});
  vm.runInContext(code,ctx);
  return ctx;
}
test('numeric upgrade decisions and malformed version rejection',()=>{
  const c=env();
  assert.equal(c.compareVersions('3.10.0','3.9.9'),1);
  assert.equal(c.compareVersions('3.1','3.1.0'),0);
  assert.equal(c.compareVersions('3.1.0','3.3.0'),-1);
  assert.throws(()=>c.compareVersions('3.2-rc','3.1.0'));
});
const manifest = {manifest_version:3,version:'3.4.0'};
const success = obj => ({ok:true,text:async()=>JSON.stringify(obj)});

test('Raw works without a GitHub API request or cookies',async()=>{
  const c=env(), calls=[];
  c.fetch=async (url,options)=>{calls.push(url);assert.equal(options.credentials,'omit');return success(manifest)};
  const result=await c.checkOnline();
  assert.equal(result.version,'3.4.0');assert.equal(result.source,'raw');
  assert.equal(calls.length,1);assert.ok(calls[0].startsWith('https://raw.githubusercontent.com/'));
});

test('unreadable Raw response falls back to CDN',async()=>{
  const c=env();let n=0;
  c.fetch=async()=>++n===1?{ok:true,text:async()=>'<html>'}:success(manifest);
  assert.equal((await c.checkOnline()).source,'cdn');assert.equal(n,2);
});

test('API fallback uses one contents request; invalid metadata is never success',async()=>{
  const c=env();let calls=0;
  c.fetch=async url=>{
    if (++calls<3) return {ok:false,status:503};
    assert.ok(url.endsWith('/contents/manifest.json?ref=master'));
    return success({encoding:'base64',content:Buffer.from(JSON.stringify(manifest)).toString('base64')});
  };
  assert.equal((await c.checkOnline()).version,'3.4.0');assert.equal(calls,3);
  c.fetch=async()=>success({version:'not-a-version'});
  await assert.rejects(c.checkOnline());
});

test('rate limit reports a retry time, distinct from a timeout',async()=>{
  const c=env(), reset=Math.floor(Date.now()/1000)+300;
  c.fetch=async()=>({ok:false,status:403,headers:{get:k=>k==='x-ratelimit-reset'?String(reset):'0'}});
  await assert.rejects(c.checkOnline(),err=>err.retryAt===reset*1000 && /额度/.test(c.updateMessage(err)));
  c.setTimeout=fn=>{fn();return 0;};
  c.fetch=async()=>{throw Error('aborted')};
  await assert.rejects(c.checkOnline(),err=>/超时/.test(c.updateMessage(err)));
});

test('backoff skips automatic checks, manual retry works and uses local version',async()=>{
  const c=env(),nodes={},store={versionRetryAt:Date.now()+900000};let calls=0;
  c.document={getElementById:id=>nodes[id]??={}};
  c.chrome={runtime:{getManifest:()=>({version:'3.2.1'})},storage:{local:{get:async()=>store,set:async v=>Object.assign(store,v)}}};
  c.fetch=async()=>{calls++;return success(manifest)};
  c.setupUpdates();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,0);assert.equal(nodes.version.textContent,'v3.2.1');
  await nodes.checkVersion.onclick();assert.equal(calls,1);assert.equal(store.versionRetryAt,0);
  assert.match(nodes.downloadVersion.href,/^https:\/\/github\.com\/l1029183938-blip\/GitHubAccelerator\/archive\//);
  assert.equal(nodes.downloadVersion.hidden,false);
});
