// Render only the worker's committed snapshot; never race it with a separate HTTP request.
const $ = id => document.getElementById(id);
const toggle = $('mt'), modes = $('sg'), list = $('nl');
const regionNames = new Intl.DisplayNames(['zh-CN'], {type:'region'});
const place = code => /^[A-Z]{2}$/.test(code) && code !== 'ZZ' && code !== 'XX' ? regionNames.of(code) : '其他';
const selector = $('region');
let personal=false,sourceChosen=false;
function groupName(code,rows) {
  const fallback=rows.some(row=>row.builtin && row.code===code);
  return place(code)+(fallback?'（兜底线路）':'');
}
function syncRegionOptions(rows) {
  const keys = [...new Set(rows.map(r=>r.code))].sort((a,b)=>a==='ZZ'?1:b==='ZZ'?-1:place(a).localeCompare(place(b),'zh-CN'));
  const selected=selector.value;
  if (selector.options.length===keys.length+1 && keys.every((key,i)=>selector.options[i+1].value===key && selector.options[i+1].text===groupName(key,rows))) return keys;
  selector.replaceChildren(new Option('全部地区',''),...keys.map(code=>new Option(groupName(code,rows),code)));
  selector.value=keys.includes(selected)?selected:'';
  return keys;
}
let latest;
function freeRow(view,id) {
  if (id==='1' || id==='2') {
    const info=view.nodes[id] || {};
    return {id,region:info.region || 'FR',server:info.server || '',builtin:true};
  }
  return (view.best || []).find(x=>x.id===id);
}
function label(view,id) {
  if (id.startsWith('u')) return view.personal?.find(x=>x.id===id)?.name || '我的订阅';
  const row=freeRow(view,id) || {id};
  if (row.builtin) return place(routeRegion(view,row))+' · '+id.padStart(2,'0');
  return place(routeRegion(view,row))+' · '+id.slice(-4).toUpperCase();
}
const operations = {optimize:'优选测速中，请稍候',switch:'切换中',test:'检测中',reconnect:'重新连接中',update:'更新配置中',recover:'启动内核中',waiting:'等待后台任务'};
let revision = 0;

function time(value) {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  return (today ? '' : date.toLocaleDateString() + ' ') + date.toLocaleTimeString('zh-CN',{hour12:false});
}

function status(view) {
  if (view.proxyError) return ['down',view.proxyError];
  if (!view.enabled) return ['', '加速已关闭'];
  if (view.mode === 'direct') return ['', '直连模式 · 不使用代理'];
  if (view.busy==='batch' && view.job?.ids) {
    const job=view.job;
    return ['chk',(job.stopping?'正在停止':'订阅测速')+' · '+job.done+' / '+job.ids.length];
  }
  if (view.busy==='optimize') return ['chk','正在优选 · '+(view.job?.id && view.job.id!=='1'?place(view.job.id):'全部地区')];
  if (view.busy) return ['chk',operations[view.busy] + (view.job && view.busy !== 'optimize' ? ' · ' + label(view,view.job.id) : '')];
  if (view.helperError) return ['down',view.helperError];
  if (view.align && view.actual !== view.desired) return ['chk','等待确认' + label(view,view.desired)];
  if (!view.actual) return ['down',view.running ? '代理端口未就绪' : 'Clash 未运行'];
  const info = view.nodes[view.actual];
  if (info?.status === 'ok') return ['ok',label(view,view.actual) + ' · GitHub 可访问'];
  if (info?.error) return ['down',info.error];
  return ['', label(view,view.actual) + ' · 尚未验证'];
}

function line(view,id) {
  const info = view.nodes[id] || {};
  const progress = view.busy==='batch' ? view.job?.testing?.includes(id) : view.busy && view.busy!=='optimize' && view.job?.id === id;
  const selected = view.actual === id;
  const button = document.createElement('button');
  button.className = 'nitem' + (selected ? ' on' : '');
  button.dataset.id = id;
  button.setAttribute('aria-pressed',String(selected));
  button.innerHTML = '<span class="radio"></span><span class="ninfo"><span class="nname"></span><span class="ndetail"></span><span class="last"></span></span><span class="nst"></span>';
  const pending = view.align && view.desired === id && !selected;
  button.querySelector('.nname').textContent = label(view,id) + (pending ? ' · 待切换' : selected ? ' · 当前' : '');
  const row = freeRow(view,id);
  const mine=view.personal?.find(r=>r.id===id);
  const detail = mine ? '我的订阅 · '+mine.group :
    row?.builtin ? ['兜底线路',info.server].filter(Boolean).join(' · ') :
    info.server || row?.server || '';
  button.querySelector('.ndetail').textContent = detail || '暂无节点信息';
  button.title = detail;
  const subtitle = progress ? (view.busy==='batch'?'检测中…':operations[view.busy]) : info.error || (info.status === 'ok' ? info.latency+' ms' : '未验证');
  button.querySelector('.last').textContent = subtitle + (info.lastSuccess ? ' · 上次成功 ' + time(info.lastSuccess) : '');
  const color = progress ? 'chk' : view.helperError ? '' : info.status === 'timeout' ? 'down' : info.status || '';
  button.querySelector('.nst').className = 'nst ' + color;
  return button;
}

let noticeTimer, dismissedId;
function showNotice(text, id, until=0) {
  clearTimeout(noticeTimer);
  const box=$('notice');
  const remaining=until-Date.now();
  box.hidden=!text || (!!id && id===dismissedId) || (!!until && remaining<=0);
  $('noticeText').textContent=box.hidden ? '' : text;
  if (box.hidden) return;
  function dismiss() {
    clearTimeout(noticeTimer);
    box.hidden=true;
    if (id) {
      dismissedId=id;
      chrome.runtime.sendMessage({action:'dismissNotice',id}).catch(()=>{});
    }
  }
  $('noticeClose').onclick=dismiss;
  if (until) noticeTimer=setTimeout(dismiss,remaining);
}

function render(view) {
  if (!view) return;
  latest=view;
  toggle.checked = view.enabled;
  for (const b of modes.querySelectorAll('button')) b.classList.toggle('on',b.dataset.m === view.mode);
  const [kind,message] = status(view);
  $('sd').className = 'dot ' + kind;
  $('st').textContent = message;
  const active = view.enabled && view.mode !== 'direct';
  list.hidden = $('actions').hidden = !active;
  if (!sourceChosen && view.actual) {personal=view.actual.startsWith('u');sourceChosen=true;}
  $('sources').hidden=$('regionTools').hidden=!active;
  $('free').classList.toggle('on',!personal);
  $('mine').classList.toggle('on',personal);
  $('current').hidden=!active||!view.actual;
  selector.disabled=!!view.busy;
  if (active) {
    if(view.actual){
      const pinned=line(view,view.actual);
      pinned.disabled=true;
      $('currentLine').replaceChildren(pinned);
    }
    const sourceRows = personal ? (view.personal || []) : [...(view.best || []),freeRow(view,'1'),freeRow(view,'2')];
    const rows=sourceRows.map(r=>({...r,code:routeRegion(view,r)}));
    const keys=syncRegionOptions(rows);
    const scope=selector.value, nodes=[];
    $('optimize').disabled=!!view.busy||(!personal&&!view.regional);
    $('optimize').textContent=personal?'管理订阅':view.busy==='optimize'?'测速中，可关闭':view.regional?(scope?'仅测该地区':'全部地区优选'):'请更新后台';
    function heading(text){const h=document.createElement('div');h.className='groupLabel';h.textContent=text;nodes.push(h);}
    if(personal && !rows.length) heading('还没有私人节点，点击「管理订阅」导入。');
    for(const key of keys){
      if(scope && key!==scope)continue;
      const choices=rows.filter(r=>r.code===key && r.id!==view.actual);
      if(choices.length){heading(groupName(key,rows));nodes.push(...choices.map(row=>line(view,row.id)));}
      else if(scope||personal&&rows.length===1) heading(place(key)+' · 当前节点已置顶');
    }
    const scroll=list.scrollTop;
    list.replaceChildren(...nodes);list.scrollTop=scroll;
  }
  showNotice(active ? view.notice : '',view.noticeId,view.noticeUntil);
  $('port').textContent = view.port;
  for (const b of $('actions').querySelectorAll('button')) b.disabled = !!view.busy;
  $('actions').querySelector('[data-action=update]').disabled ||= !!view.actual && !['1','2'].includes(view.actual);
  const refreshButton = $('br');
  const batch=view.busy==='batch' && view.job?.action==='batch';
  refreshButton.dataset.action=batch?'stopRefresh':'refresh';
  refreshButton.disabled=batch ? !!view.job.stopping : !!view.busy || (personal && !view.personal?.length);
  refreshButton.textContent = batch ? (view.job.stopping?'停止中…':'停止检测') : view.busy==='test' ? '检测中…' :
    personal ? (selector.value?'检测该地区':'检测全部') : '刷新检测';
  refreshButton.title = batch ? '停止剩余检测，保留已完成结果' : personal ? '仅检测我的订阅中所选地区的节点' : '检测免费节点和兜底线路';
}

async function send(action, data={}) {
  try {
    const reply = await chrome.runtime.sendMessage({action,...data});
    if (reply?.error) throw Error(reply.error);
  } catch { showNotice('扩展后台未响应，请重新打开弹窗'); }
}

selector.onchange = () => {list.scrollTop=0;render(latest);};
$('optimize').onclick = () => personal ? chrome.runtime.openOptionsPage() : send('optimize',{region:selector.value});
for (const id of ['free','mine']) $(id).onclick=()=>{
  personal=id==='mine';sourceChosen=true;selector.value='';list.scrollTop=0;render(latest);
};
toggle.onchange = () => send('preferences',{enabled:toggle.checked});
modes.onclick = e => { if (e.target.dataset.m) send('preferences',{mode:e.target.dataset.m}); };
list.onclick = e => {
  const row = e.target.closest('.nitem');
  if (row) send('switch',{id:row.dataset.id});
};
$('actions').onclick = e => {
  const action=e.target.dataset.action;
  if(!action) return;
  const options={region:selector.value,source:personal?'personal':'free'};
  if (personal && action==='refresh') {
    const bounds=list.getBoundingClientRect();
    options.visible=Array.from(list.querySelectorAll('.nitem')).filter(item=>{
      const rect=item.getBoundingClientRect();
      return rect.bottom>bounds.top && rect.top<bounds.bottom;
    }).map(item=>item.dataset.id);
  }
  send(action,options);
};
chrome.storage.onChanged.addListener((changes,area) => {
  if (area === 'local' && changes.view) { revision++; render(changes.view.newValue); }
});
chrome.storage.local.get('view').then(({view}) => { if (!revision) render(view); });
send('sync');
setupUpdates();
