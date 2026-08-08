// GitHubAccelerator v3
var H="http://127.0.0.1:9877";
var _rf=false,_sw=false,_pendingAid=null,_activeAid=null;
importScripts("rules/gfw-domains.js");

async function init(){
  var s=await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus","autoSelect","nodeInfo"]);
  if(!s.enabled&&s.enabled!==false){
    await chrome.storage.local.set({enabled:false,mode:"rule",activeNode:"1",nodeStatus:{},autoSelect:false,nodeInfo:{}});
  }
  await apply();
  await fetchInfo();
  if(s.enabled===true && _activeAid){
    var want=String(s.activeNode||"1");
    if(want!==_activeAid){ await doSwitch(want); }
  }
  ensureNodeInfo();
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
      await chrome.action.setIcon({path:{"16":"icons/icon16_off.png","48":"icons/icon48_off.png","128":"icons/icon128_off.png"}});
    }catch(e){}
    return;
  }
  try{
    if(s.mode==="direct") {await chrome.proxy.settings.set({value: { mode: "system" },scope: "regular"});}
    else if(s.mode==="global") await chrome.proxy.settings.set({value:{mode:"fixed_servers",rules:{singleProxy:{scheme:"http",host:"127.0.0.1",port:7890}}},scope:"regular"});
    else await chrome.proxy.settings.set({value:{mode:"pac_script",pacScript:{data:buildPac()}},scope:"regular"});
    var st=(s.nodeStatus||{})[s.activeNode||"1"];
    await chrome.action.setBadgeText({text:st==="down"?"!":"ON"});
    await chrome.action.setBadgeBackgroundColor({color:st==="down"?"#ff3b30":st==="ok"?"#34c759":"#007aff"});
    await chrome.action.setIcon({path:{"16":"icons/icon16.png","48":"icons/icon48.png","128":"icons/icon128.png"}});
  }catch(e){}
}

async function switchLine(id){
  var ctrl=new AbortController();
  var t=setTimeout(function(){ctrl.abort();},35000);
  try{
    var r=await fetch(H+"/switch?id="+id,{mode:"cors",signal:ctrl.signal});
    var d=await r.json();
    return d.ok===true;
  }catch(e){return false;}
  finally{clearTimeout(t);}
}

async function fetchInfo(){
  try{
    var r=await fetch(H+"/status",{mode:"cors"});
    var d=await r.json();
    if(_sw) return;
    var s=await chrome.storage.local.get(["nodeInfo","nodeStatus"]);
    var ni=s.nodeInfo||{},ns2=s.nodeStatus||{};
    var aid=String(d.node||"1");
    if(d.running) _activeAid=aid;
    for(var k in ns2){ if(ns2[k]==="switching") ns2[k]="down"; }
    ns2[aid]=d.running?"ok":"down";
    if(d.server && d.server!=="-") ni[aid]={location:d.location||"",server:d.server,latency:d.latency||0};
    await chrome.storage.local.set({nodeInfo:ni,nodeStatus:ns2});
  }catch(e){}
  finally{setTimeout(function(){fetchInfo();},8000);}
}

async function refreshAll(){
  if(_sw){
    var cur=await chrome.storage.local.get("nodeStatus");
    return cur.nodeStatus||{};
  }
  _rf=true;
  try{
    var s=await chrome.storage.local.get(["nodeStatus","nodeInfo"]);
    var st=s.nodeStatus||{},ni=s.nodeInfo||{};
    for(var i=1;i<=2;i++){
      try{
        var ctrl=new AbortController();
        setTimeout(function(){ctrl.abort();},12000);
        var r=await fetch(H+"/test?id="+i,{mode:"cors",signal:ctrl.signal});
        var d=await r.json();
        var id=String(d.id!=null?d.id:i);
        st[id]=d.status==="ok"?"ok":"down";
        if(d.server && d.server!=="-") ni[id]={location:d.location||"",server:d.server,latency:d.latency||0};
      }catch(e){}
    }
    await chrome.storage.local.set({nodeStatus:st,nodeInfo:ni});
    await apply();
    return st;
  }finally{_rf=false;}
}

async function ensureNodeInfo(){
  var s=await chrome.storage.local.get(["activeNode","nodeInfo"]);
  var aid=s.activeNode||"1",ni=s.nodeInfo||{};
  var cur=ni[aid];
  if(cur && cur.server && cur.server!=="-" && cur.latency) return;
  try{
    var ctrl=new AbortController();
    setTimeout(function(){ctrl.abort();},15000);
    var r=await fetch(H+"/test?id="+aid,{mode:"cors",signal:ctrl.signal});
    var d=await r.json();
    if(d.server && d.server!=="-"){
      var s2=await chrome.storage.local.get(["nodeInfo","nodeStatus"]);
      var ni2=s2.nodeInfo||{},ns2=s2.nodeStatus||{};
      ni2[aid]={location:d.location||"",server:d.server,latency:d.latency||0};
      ns2[aid]=d.status==="ok"?"ok":"down";
      await chrome.storage.local.set({nodeInfo:ni2,nodeStatus:ns2});
    }
  }catch(e){}
}

async function doSwitch(aid){
  var prev=_activeAid;
  _sw=true;
  try{
    var cur=await chrome.storage.local.get("nodeStatus");
    var st=Object.assign({},cur.nodeStatus||{});
    st[aid]="switching";
    await chrome.storage.local.set({nodeStatus:st});
    var ok=await switchLine(aid);
    if(ok){
      _activeAid=aid;
      await fetchInfo();
      await apply();
    }else{
      var cur2=await chrome.storage.local.get("nodeStatus");
      var fs=Object.assign({},cur2.nodeStatus||{});
      fs[aid]="down";
      await chrome.storage.local.set({nodeStatus:fs});
      var s=await chrome.storage.local.get("activeNode");
      if(String(s.activeNode||"1")===String(aid) && prev && prev!==String(aid)){
        await chrome.storage.local.set({activeNode: prev});
      }
      await apply();
    }
  }finally{
    _sw=false;
  }
  var s2=await chrome.storage.local.get("activeNode");
  var curAid=String(s2.activeNode||"1");
  if(_pendingAid){
    var p=_pendingAid; _pendingAid=null;
    if(p!==_activeAid) doSwitch(p);
  }else if(curAid!==_activeAid && curAid!==aid){
    doSwitch(curAid);
  }
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

var _debounce=null;
chrome.storage.onChanged.addListener(function(c){
  if(c.enabled){
    apply(true);
    if(c.enabled.newValue===true){
      (async function(){
        var s=await chrome.storage.local.get(["activeNode","nodeInfo"]);
        var aid=s.activeNode||"1",ni=s.nodeInfo||{};
        if(!ni[aid]){ await doSwitch(aid); }
      })();
    }
    return;
  }

  if(c.mode){ apply(); return; }

  if(c.activeNode&&c.activeNode.newValue){
    if(_debounce) clearTimeout(_debounce);
    _debounce=setTimeout(async function(){
      _debounce=null;
      var aid=c.activeNode.newValue;
      if(_sw){ _pendingAid=aid; return; }
      if(_activeAid && String(aid)===String(_activeAid)) return;
      await doSwitch(aid);
    },150);
    return;
  }

  apply();
});

chrome.runtime.onMessage.addListener(function(m,s,rp){
  if(m.action==="refreshNodes"){refreshAll().then(function(st){rp({nodeStatus:st});});return true;}
  if(m.action==="fetchInfo"){fetchInfo().then(function(){rp({ok:true});});return true;}
  if(m.action==="switchNode"){doSwitch(String(m.id)).then(function(){rp({ok:true});});return true;}
});
