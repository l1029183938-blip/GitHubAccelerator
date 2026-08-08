// GitHubAccelerator popup
var NODES=[{id:"1",name:"线路1"},{id:"2",name:"线路2"}];
var $=function(s){return document.querySelector(s);};
var mt=$("#mt"),sg=$("#sg"),sd=$("#sd"),st=$("#st"),nl=$("#nl"),br=$("#br");
var _loading=false,_dirty=false,_aid="1";

async function load(){
  if(_loading){_dirty=true;return;}
  _loading=true;
  try{
    // 先快速渲染基本状态
    var s=await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus","nodeInfo"]);
    var on=s.enabled===true,mode=s.mode||"rule";
    _aid=s.activeNode||"1";
    var ns=s.nodeStatus||{},ni=s.nodeInfo||{};
    mt.checked=on;
    sg.querySelectorAll("button").forEach(function(b){b.classList.toggle("on",b.dataset.m===mode);});
    updateBar(on,mode,ns,ni);
    renderList(on,mode,ns,ni);
    // 然后异步拿helper数据更新详情
    fetchHelper(on,mode,ns,ni);
  }finally{
    _loading=false;
    if(_dirty){_dirty=false;load();}
  }
}

async function fetchHelper(on,mode,ns,ni){
  try{
    var r=await fetch("http://127.0.0.1:9877/status");
    var d=await r.json();
    var nid=d.node!=null?String(d.node):_aid;
    if(d.server && d.server!=="-") ni[nid]={location:d.location||"",server:d.server,latency:d.latency||0};
    if(ns[nid]!=="switching") ns[nid]=d.running?"ok":"down";
  }catch(e){}
  updateBar(on,mode,ns,ni);
  renderList(on,mode,ns,ni);
}

function updateBar(on,mode,ns,ni){
  sd.className="dot";
  if(!on){st.textContent="加速已关闭";return;}
  if(mode==="direct"){st.textContent="直连模式";return;}
  var info=(ni&&ni[_aid])||{},loc=info.location||"",srv=(info.server&&info.server!=="-")?info.server:"",s=ns[_aid];
  if(s==="switching"){sd.classList.add("chk");st.textContent="切换中...";}
  else if(s==="ok"){sd.classList.add("ok");st.textContent=loc||srv||"加速成功";}
  else if(s==="down"){sd.classList.add("down");st.textContent="Clash未运行";}
  else{sd.classList.add("unk");st.textContent="状态未知";}
}

function renderList(on,mode,ns,ni){
  if(!on||mode==="direct"){nl.style.display="none";return;}
  nl.style.display="";
  var h="";
  for(var i=0;i<NODES.length;i++){
    var n=NODES[i],isA=n.id===_aid,s=ns[n.id]||"",info=(ni&&ni[n.id])||{};
    var detail=(info.server&&info.server!=="-")?info.server:"";
    if(info.server&&info.location) detail=info.server+"  "+info.location;
    if(info.latency) detail=detail+"  "+info.latency+"ms";
    if(s==="switching"&&!detail) detail="切换中...";
    var disabledClass = (s === "switching") ? " disabled" : "";
var disabledStyle = (s === "switching") ? ' style="pointer-events:none; opacity:0.6;"' : "";
h+='<div class="nitem'+(isA?" on":"")+disabledClass+'" data-id="'+n.id+'"'+disabledStyle+'><span class="radio"></span><div class="ninfo"><div class="nname">'+esc(n.name)+'</div><div class="ndetail">'+esc(detail)+'</div></div><span class="nst '+s+'"></span></div>';
  }
  nl.innerHTML=h;
 nl.onclick=async function(e){
    var item=e.target.closest(".nitem");
    if(!item) return;
    var id=item.dataset.id;
    var s = await chrome.storage.local.get("nodeStatus");
    var ns = s.nodeStatus || {};
    if(ns[id] === "switching") return;
    if(id === _aid){
      chrome.runtime.sendMessage({action:"switchNode",id:id});
      return;
    }
    await chrome.storage.local.set({activeNode: id});
};
}

mt.onchange=async function(){await chrome.storage.local.set({enabled:mt.checked});};
sg.onclick=function(e){if(e.target.tagName==="BUTTON"&&e.target.dataset.m) chrome.storage.local.set({mode:e.target.dataset.m});};
br.onclick=async function(){
  if(br.disabled) return;
  var cur=await chrome.storage.local.get("nodeStatus");
  var ns=cur.nodeStatus||{};
  for(var k in ns){ if(ns[k]==="switching") return; }
  br.disabled=true;br.textContent="检测中...";
  try{await Promise.race([chrome.runtime.sendMessage({action:"refreshNodes"}),new Promise(function(r){setTimeout(r,20000);})]);}catch(e){}
  await load();
  br.disabled=false;br.textContent="刷新检测";
};

var _debounce=null;
chrome.storage.onChanged.addListener(function(){
  if(_debounce) clearTimeout(_debounce);
  _debounce=setTimeout(function(){_debounce=null;load();},200);
});

function esc(s){var d=document.createElement("div");d.textContent=s;return d.innerHTML;}
load();
