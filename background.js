// ProxySwitch v2
var H="http://127.0.0.1:9877";
var _rf=false,_sw=false;
importScripts("rules/gfw-domains.js");

async function init(){
  var s=await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus","autoSelect","nodeInfo"]);
  if(!s.enabled&&s.enabled!==false){
    await chrome.storage.local.set({enabled:false,mode:"rule",activeNode:"1",nodeStatus:{},autoSelect:false,nodeInfo:{}});
  }
  await apply();
  fetchInfo();
}

var _pac=null;
function buildPac(){
  if(_pac) return _pac;
  var e=[];
  for(var i=0;i<GFW_DOMAINS.length;i++) e.push('_d["'+GFW_DOMAINS[i]+'"]=1');
  _pac='function FindProxyForURL(u,h){if(!h||isPlainHostName(h))return"DIRECT";if(/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(h))return"DIRECT";h=h.toLowerCase();var d=h;while(1){if(_d[d])return"PROXY 127.0.0.1:7890";var i=d.indexOf(".");if(i<0)return"DIRECT";d=d.substring(i+1);}}var _d={};'+e.join(";")+';';
  return _pac;
}

async function apply(force){
  if(!force&&(_rf||_sw)) return;
  var s=await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus"]);
  var on=s.enabled===true;
  if(!on){
    try{
       await chrome.proxy.settings.set({ value: { mode: "system" }, scope: "regular" });
      await chrome.action.setBadgeText({text:""});
      await chrome.action.setIcon({path:{"16":"icon16_off.png","48":"icon48_off.png","128":"icon128_off.png"}});
    }catch(e){}
    return;
  }
  try{
    if(s.mode==="direct") {await chrome.proxy.settings.set({value: { mode: "system" },scope: "regular"});}// 直连模式 → 使用系统代理（让 Chrome 听操作系统的）
    else if(s.mode==="global") await chrome.proxy.settings.set({value:{mode:"fixed_servers",rules:{singleProxy:{scheme:"http",host:"127.0.0.1",port:7890}}},scope:"regular"});
    else await chrome.proxy.settings.set({value:{mode:"pac_script",pacScript:{data:buildPac()}},scope:"regular"});
    var st=(s.nodeStatus||{})[s.activeNode||"1"];
    await chrome.action.setBadgeText({text:st==="down"?"!":"ON"});
    await chrome.action.setBadgeBackgroundColor({color:st==="down"?"#ff3b30":st==="ok"?"#34c759":"#007aff"});
    await chrome.action.setIcon({path:{"16":"icon16.png","48":"icon48.png","128":"icon128.png"}});
  }catch(e){}
}

async function switchLine(id){
  _sw=true;
  try{
    var r=await fetch(H+"/switch?id="+id,{mode:"cors"});
    var d=await r.json();
    return d.ok===true;
  }catch(e){return false;}
  finally{_sw=false;}
}

async function fetchInfo(){
  try{
    var r=await fetch(H+"/status",{mode:"cors"});
    var d=await r.json();
    var s=await chrome.storage.local.get(["nodeInfo","nodeStatus"]);
    var ni=s.nodeInfo||{},ns2=s.nodeStatus||{};
    var aid=String(d.node||"1");
    ns2[aid]=d.running?"ok":"down";
    if(d.server) ni[aid]={location:d.location||"",server:d.server,latency:d.latency||0};
    await chrome.storage.local.set({nodeInfo:ni,nodeStatus:ns2});
  }catch(e){}
  setTimeout(function(){fetchInfo();},8000);
}

async function refreshAll(){
  _rf=true;
  try{
    var s=await chrome.storage.local.get(["activeNode","nodeStatus"]);
    var st=s.nodeStatus||{},aid=s.activeNode||"1";
    try{
      var r=await fetch(H+"/status",{mode:"cors"});
      var d=await r.json();
      st[aid]=d.running?"ok":"down";
    }catch(e){st[aid]="down";}
    await chrome.storage.local.set({nodeStatus:st});
  }finally{_rf=false;}
  await apply();
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

// 开关即时响应，节点切换防抖异步
var _debounce=null,_lastAid=null;
chrome.storage.onChanged.addListener(function(c){
  // 开关变化 → 立即响应（优先级最高，不受 _sw/_rf 限制，避免竞态条件导致代理无法关闭）
  if(c.enabled){
    apply(true);
    // 刚启用且无节点数据 → 异步切换
    if(c.enabled.newValue===true){
      (async function(){
        var s=await chrome.storage.local.get(["activeNode","nodeInfo"]);
        var aid=s.activeNode||"1",ni=s.nodeInfo||{};
        if(!ni[aid]){ _sw=true;await switchLine(aid);_sw=false;await fetchInfo();await apply(); }
      })();
    }
    return;
  }

  if(_rf||_sw) return;

  // 模式变化 → 立即应用
  if(c.mode){ apply(); return; }

  // 节点切换 → 防抖
  if(c.activeNode&&c.activeNode.newValue){
    if(_debounce) clearTimeout(_debounce);
    _debounce=setTimeout(async function(){
      _debounce=null;
      if(_rf||_sw) return;
      var aid=c.activeNode.newValue;
      if(aid===_lastAid) return;
      _lastAid=aid;
      var ok=await switchLine(aid);
      if(!ok){ var ns={};ns[aid]="down";await chrome.storage.local.set({nodeStatus:ns}); }
      await fetchInfo();
      await apply();
    },150);
    return;
  }

  apply();
});

chrome.runtime.onMessage.addListener(function(m,s,rp){
  if(m.action==="refreshNodes"){refreshAll().then(function(st){rp({nodeStatus:st});});return true;}
  if(m.action==="fetchInfo"){fetchInfo().then(function(){rp({ok:true});});return true;}
});
