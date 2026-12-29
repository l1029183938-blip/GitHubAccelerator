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

async function checkOnline() {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),12000);
  async function read(path) {
    const response=await fetch(API+path,{signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'});
    if (!response.ok) throw Error('github');
    return response.json();
  }
  try {
    const {sha}=await read('/commits/master');
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('commit');
    const data=await read('/contents/manifest.json?ref='+sha);
    if (data.encoding!=='base64' || typeof data.content!=='string' || data.content.length>65536) throw Error('manifest');
    const remote=JSON.parse(atob(data.content));
    compareVersions(remote.version,'0');
    return {version:remote.version,sha,checkedAt:Date.now()};
  } finally {clearTimeout(timeout);}
}

function setupUpdates() {
  const current=chrome.runtime.getManifest().version;
  const btn=document.getElementById('checkVersion'), box=document.getElementById('updateInfo');
  const link=document.getElementById('downloadVersion'), text=document.getElementById('updateText');
  document.getElementById('version').textContent='v'+current;
  function display(info,manual) {
    const newer=compareVersions(info.version,current);
    if (!/^[a-f0-9]{40}$/.test(info.sha)) throw Error('commit');
    box.hidden=!manual && newer<=0;
    link.hidden=newer<=0;
    link.href='https://github.com/'+REPO+'/archive/'+info.sha+'.zip';
    text.textContent=newer>0 ? '有新版本 v'+info.version+'，解压后按说明升级。' :
      newer===0 ? '已是最新版本 v'+current : '本地版本较新，仓库为 v'+info.version;
  }
  async function check(manual) {
    btn.disabled=true;
    if(manual)btn.textContent='检查中…';
    try {
      const info=await checkOnline();
      display(info,manual);
      await chrome.storage.local.set({versionCheck:info});
    } catch {
      if(manual){box.hidden=false;link.hidden=true;text.textContent='暂时无法检查 GitHub 版本，请稍后重试。';}
    } finally {btn.disabled=false;btn.textContent='检查更新';}
  }
  btn.onclick=()=>check(true);
  chrome.storage.local.get('versionCheck').then(({versionCheck:info})=>{
    if(btn.disabled)return;
    if(info && Date.now()-info.checkedAt<86400000){
      try {display(info,false);return;} catch { /* discard invalid cache */ }
    }
    check(false);
  });
}
