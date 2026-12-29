// Read only public metadata. No downloaded code is executed in the extension.
const REPO = 'l1029183938-blip/GitHubAccelerator';
const API = 'https://api.github.com/repos/' + REPO;

function compareVersions(a,b) {
  const parts = value => {
    if (typeof value !== 'string' || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(value)) throw Error('version');
    const numbers=value.split('.').map(Number);
    if (numbers.some(n=>n>65535)) throw Error('version');
    return numbers;
  };
  const left=parts(a), right=parts(b);
  for(let i=0;i<4;i++) {
    const delta=(left[i]||0)-(right[i]||0);
    if(delta) return Math.sign(delta);
  }
  return 0;
}

const BRANCH='master';
const RAW='https://raw.githubusercontent.com/'+REPO+'/'+BRANCH+'/manifest.json';
const CDN='https://cdn.jsdelivr.net/gh/'+REPO+'@'+BRANCH+'/manifest.json';
const DAY=86400000, BACKOFF=15*60*1000;

function updateError(reason, response) {
  const err=new Error(reason);
  const reset=Number(response?.headers?.get('x-ratelimit-reset'))*1000;
  const retry=Number(response?.headers?.get('retry-after'))*1000;
  if (reason==='limit') err.retryAt=reset>Date.now()?reset:Date.now()+(retry||BACKOFF);
  return err;
}

async function readMetadata(url) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),4500);
  try {
    const response=await fetch(url,{signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'});
    if (!response.ok) {
      const limited=response.status===429 || (response.status===403 && response.headers?.get('x-ratelimit-remaining')==='0');
      throw updateError(limited?'limit':response.status===404?'missing':'http',response);
    }
    const text=await response.text();
    if (text.length>65536) throw updateError('invalid');
    try { return JSON.parse(text.replace(/^\uFEFF/,'')); }
    catch { throw updateError('invalid'); }
  } catch(err) {
    if (controller.signal.aborted) throw updateError('timeout');
    if (err instanceof TypeError) throw updateError('network');
    throw err;
  } finally { clearTimeout(timer); }
}

async function checkOnline() {
  let failure;
  for (const [source,url] of [['raw',RAW],['cdn',CDN],['api',API+'/contents/manifest.json?ref='+BRANCH]]) {
    try {
      let manifest=await readMetadata(url);
      if (source==='api') {
        if (manifest?.encoding!=='base64' || typeof manifest.content!=='string') throw updateError('invalid');
        try { manifest=JSON.parse(atob(manifest.content)); } catch { throw updateError('invalid'); }
      }
      if (manifest?.manifest_version!==3 || typeof manifest.version!=='string') throw updateError('invalid');
      compareVersions(manifest.version,'0');
      return {version:manifest.version,source,checkedAt:Date.now()};
    } catch(err) { failure=err; }
  }
  throw failure;
}

function updateMessage(err) {
  if (err.message==='limit') return 'GitHub 请求额度已用完，建议 '+new Date(err.retryAt).toLocaleTimeString('zh-CN',{hour12:false})+' 后重试。';
  return ({timeout:'检查超时，请更换线路或切到直连后重试。',network:'无法连接更新源，请切到直连或更换线路。',
    missing:'未找到仓库版本文件，请检查 master 分支。',http:'更新源暂时不可用，请稍后重试。'})[err.message] || '无法读取远程版本，请稍后重试。';
}

function setupUpdates() {
  const current=chrome.runtime.getManifest().version;
  const btn=document.getElementById('checkVersion'), box=document.getElementById('updateInfo');
  const link=document.getElementById('downloadVersion'), text=document.getElementById('updateText');
  document.getElementById('version').textContent='v'+current;
  function display(info,manual) {
    const newer=compareVersions(info.version,current);
    box.hidden=!manual && newer<=0;
    link.hidden=newer<=0;
    // Never derive the download destination from third-party metadata.
    link.href='https://github.com/'+REPO+'/archive/refs/heads/'+BRANCH+'.zip';
    const suffix=info.source==='cdn'?'（CDN 备用源）':'';
    text.textContent=(newer>0 ? '有新版本 v'+info.version+'，解压后按说明升级。' :
      newer===0 ? '已是最新版本 v'+current : '本地版本较新，仓库为 v'+info.version)+suffix;
  }
  let requested=false;
  async function check(manual) {
    if (btn.disabled) return;
    requested=true;
    btn.disabled=true;
    if(manual)btn.textContent='检查中…';
    try {
      const info=await checkOnline();
      display(info,manual);
      await chrome.storage.local.set({versionCheck:info,versionRetryAt:0}).catch(()=>{});
    } catch(err) {
      if(manual){box.hidden=false;link.hidden=true;text.textContent=updateMessage(err);}
      await chrome.storage.local.set({versionRetryAt:err.retryAt||Date.now()+BACKOFF}).catch(()=>{});
    } finally {btn.disabled=false;btn.textContent='检查更新';}
  }
  btn.onclick=()=>check(true);
  chrome.storage.local.get(['versionCheck','versionRetryAt']).then(({versionCheck:info,versionRetryAt})=>{
    if(requested)return;
    if(info && Date.now()-info.checkedAt<DAY){
      try {display(info,false);return;} catch { /* discard invalid cache */ }
    }
    if (!(versionRetryAt>Date.now())) check(false);
  }).catch(()=>{});
}
