const el=id=>document.getElementById(id);
const api='http://127.0.0.1:9877/v4';
const messages={
  download_timeout:'订阅下载超时，请确认当前线路可用，或导入本地 YAML 文件。',
  network:'直连和本机代理均未完成下载，请检查网络或切换线路。',
  certificate:'订阅站点的 HTTPS 证书验证失败，请核对订阅地址。',
  denied:'订阅地址被拒绝或已失效，请到服务商页面重新复制。',
  redirect:'订阅返回了重定向，请使用服务商提供的最终 HTTPS 订阅地址。',
  http:'订阅服务暂时无法响应，请稍后重试。',
  busy:'后台正在执行任务，请稍后再试。',active:'请先切换到其他订阅或免费线路，再修改当前订阅。',outdated:'请先运行新版 setup.bat 更新后台。',size:'文件不能超过 1 MB。',url:'请填写有效的 HTTPS 直连订阅地址。',limit:'最多 10 个订阅、共 300 个节点。',unsupported:'未发现支持的节点，请使用兼容的 Clash 配置。',format:'需要含 proxies 列表的 Clash YAML。',yaml_missing:'内置 YAML 组件不可用，请完整解压并运行 setup.bat。',python_missing:'请重新运行新版 setup.bat 以升级本地后台。',import_failed:'导入失败，请检查订阅格式、链接及连接。',timeout:'后台响应超时，重新打开设置页确认结果。'};
let groups=new Map(),activeId,locked=false;
function feedback(msg,error=false){el('result').className=error?'error':'';el('result').textContent=msg;}
function encode(bytes){let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);}
async function call(path,body){
  const res=await fetch(api+path,{method:body?'POST':'GET',body,headers:body?{'X-GHA-Client':'4'}:{},cache:'no-store',signal:AbortSignal.timeout(6000)});
  if(!res.ok)throw Error('offline');return res.json();
}
function render(data){
  if(!data.subscriptions)throw Error('outdated');
  activeId=data.node;groups=new Map();
  for(const n of data.personal||[]){if(!groups.has(n.group))groups.set(n.group,[]);groups.get(n.group).push(n);}
  const panel=el('groups');panel.replaceChildren();
  if(!groups.size)panel.textContent='尚未导入订阅';
  for(const [name,rows] of groups){
    const row=document.createElement('div');row.className='entry';const label=document.createElement('span');
    label.textContent=name+' · '+rows.length+' 条'+(rows.some(r=>r.id===activeId)?' · 当前使用':'');row.append(label);
    for(const action of rows[0].online?['refresh','remove']:['remove']){
      const btn=document.createElement('button');btn.className=action;btn.textContent=action==='remove'?'删除':'更新';
      btn.onclick=()=>manage({action,group:name});row.append(btn);
    }
    panel.append(row);
  }
}
async function manage(data){
  if(locked)return;locked=true;el('fields').disabled=true;
  try{
    const before=await call('/status');render(before);
    if(!data)return;
    if(before.busy)throw Error('busy');
    const existing=groups.get(data.group);
    if(existing?.some(r=>r.id===activeId))throw Error('active');
    if(existing && data.action!=='refresh' && !confirm((data.action==='remove'?'删除':'替换')+'订阅「'+data.group+'」？'))return;
    feedback(data.url || data.action==='refresh' ? '正在下载…直连较慢时将使用本机代理。' : '正在处理订阅…');
    const token=crypto.randomUUID().replaceAll('-','');
    const body=encode(new TextEncoder().encode(JSON.stringify(data)));
    const ack=await call('/subscription/1/'+token,body);
    if(!ack.accepted)throw Error(ack.error);
    const deadline=Date.now()+30000;
    while(Date.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,450));
      const snapshot=await call('/status?op='+token);
      if(!snapshot.result)continue;
      const result=snapshot.result;
      if(!result.ok)throw Error(result.error);
      render(snapshot);el('url').value='';el('file').value='';
      feedback(data.action==='remove'?'订阅已删除。':'已保存 '+result.count+' 条线路，跳过 '+result.skipped+' 条不兼容或重复记录。');
      chrome.runtime.sendMessage({action:'subscriptionsChanged'}).catch(()=>{});return;
    }
    throw Error('timeout');
  }catch(e){feedback(messages[e.message]||'无法连接后台，请运行新版 setup.bat 后重试。',true);}
  finally{locked=false;el('fields').disabled=false;}
}
el('type').onchange=()=>{
  const file=el('type').value==='file';el('viaUrl').hidden=file;el('viaFile').hidden=!file;el('file').required=file;el('url').required=!file;
};
el('import').onsubmit=async e=>{
  e.preventDefault();const group=el('name').value.trim().replace(/\s+/g,' ');
  if(!group)return feedback('请填写订阅名称。',true);
  const data={action:'import',group};
  if(el('type').value==='url'){
    data.url=el('url').value.trim();if(!data.url.startsWith('https://'))return feedback(messages.url,true);
  }else{
    const file=el('file').files[0];if(!file||file.size>1048576)return feedback(messages.size,true);
    data.file=encode(new Uint8Array(await file.arrayBuffer()));
  }
  await manage(data);
};
manage();
