// Render only the worker's committed snapshot; never race it with a separate HTTP request.
const $ = id => document.getElementById(id);
const toggle = $('mt'), modes = $('sg'), list = $('nl');
const operations = {switch:'切换中',test:'检测中',reconnect:'重新连接中',update:'更新配置中',recover:'启动内核中',waiting:'等待后台任务'};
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
  if (view.busy) return ['chk',operations[view.busy] + (view.job ? ' · 线路' + view.job.id : '')];
  if (view.helperError) return ['down',view.helperError];
  if (view.align && view.actual !== view.desired) return ['chk','等待确认线路' + view.desired];
  if (!view.actual) return ['down',view.running ? '代理端口未就绪' : 'Clash 未运行'];
  const info = view.nodes[view.actual];
  if (info?.status === 'ok') return ['ok','线路' + view.actual + ' · GitHub 可访问'];
  if (info?.error) return ['down',info.error];
  return ['', '线路' + view.actual + ' · 尚未验证'];
}

function line(view,id) {
  const info = view.nodes[id] || {};
  const progress = view.busy && view.job?.id === id;
  const selected = view.actual === id;
  const button = document.createElement('button');
  button.className = 'nitem' + (selected ? ' on' : '');
  button.dataset.id = id;
  button.setAttribute('aria-pressed',String(selected));
  button.innerHTML = '<span class="radio"></span><span class="ninfo"><span class="nname"></span><span class="ndetail"></span><span class="last"></span></span><span class="nst"></span>';
  const pending = view.align && view.desired === id && !selected;
  button.querySelector('.nname').textContent = '线路' + id + (pending ? ' · 待切换' : selected ? ' · 当前' : '');
  const detail = [info.server,info.location].filter(Boolean).join(' · ');
  button.querySelector('.ndetail').textContent = detail || '暂无节点信息';
  button.title = detail;
  const subtitle = progress ? operations[view.busy] : info.error || (info.status === 'ok' ? info.latency+' ms' : '未验证');
  button.querySelector('.last').textContent = subtitle + (info.lastSuccess ? ' · 上次成功 ' + time(info.lastSuccess) : '');
  const color = progress ? 'chk' : view.helperError ? '' : info.status === 'timeout' ? 'down' : info.status || '';
  button.querySelector('.nst').className = 'nst ' + color;
  return button;
}

function render(view) {
  if (!view) return;
  toggle.checked = view.enabled;
  for (const b of modes.querySelectorAll('button')) b.classList.toggle('on',b.dataset.m === view.mode);
  const [kind,label] = status(view);
  $('sd').className = 'dot ' + kind;
  $('st').textContent = label;
  const active = view.enabled && view.mode !== 'direct';
  list.hidden = $('actions').hidden = !active;
  if (active) list.replaceChildren(...['1','2'].map(id => line(view,id)));
  $('notice').textContent = active ? view.notice : '';
  $('port').textContent = view.port;
  for (const b of $('actions').querySelectorAll('button')) b.disabled = !!view.busy;
  $('br').textContent = view.busy === 'test' ? '检测中…' : '刷新检测';
}

async function send(action, data={}) {
  try {
    const reply = await chrome.runtime.sendMessage({action,...data});
    if (reply?.error) throw Error(reply.error);
  } catch { $('notice').textContent = '扩展后台未响应，请重新打开弹窗'; }
}

toggle.onchange = () => send('preferences',{enabled:toggle.checked});
modes.onclick = e => { if (e.target.dataset.m) send('preferences',{mode:e.target.dataset.m}); };
list.onclick = e => {
  const row = e.target.closest('.nitem');
  if (row) send('switch',{id:row.dataset.id});
};
$('actions').onclick = e => { if (e.target.dataset.action) send(e.target.dataset.action); };
chrome.storage.onChanged.addListener((changes,area) => {
  if (area === 'local' && changes.view) { revision++; render(changes.view.newValue); }
});
chrome.storage.local.get('view').then(({view}) => { if (!revision) render(view); });
send('sync');
