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
test('metadata pinned to one commit; GitHub errors not treated as up to date',async()=>{
  const c=env(); const sha='b'.repeat(40);
  c.fetch=async url=>({ok:true,json:async()=>{
    if(url.endsWith('/commits/master'))return {sha};
    assert.ok(url.endsWith('/contents/manifest.json?ref='+sha));
    return {encoding:'base64',content:Buffer.from(JSON.stringify({version:'3.4.0'})).toString('base64')};
  }});
  assert.equal((await c.checkOnline()).version,'3.4.0');
  c.fetch=async()=>({ok:false});
  await assert.rejects(c.checkOnline());
});
