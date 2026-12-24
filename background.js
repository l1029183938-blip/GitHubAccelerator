// Only the service worker writes the UI snapshot. The Helper owns the committed line.
importScripts('rules/gfw-domains.js');
const BASE = 'http://127.0.0.1:9877/v4';
const PORT = 7890;
const ALARM = 'route-status';
const IDS = ['1', '2'];
const modes = ['direct', 'rule', 'global'];
const errors = {
  download_failed: '配置下载失败', invalid_config: '配置未通过校验', validation_timeout: '配置校验超时',
  start_failed: '内核启动失败，请检查端口占用', stop_failed: '未能停止旧内核',
  proxy_failed: '无法通过代理访问 GitHub', test_timeout: 'GitHub 检测超时', not_ready: '代理端口未就绪',
  busy: '后台正在处理其他请求', node_changed: '实际线路已改变，请重试',
  cache_failed: '连接已生效，但缓存写入失败', worker_failed: '后台任务异常',
  helper_failed: '后台异常，请重新运行 setup.bat', outdated: '请运行新版 setup.bat 更新后台',
  offline: '后台未连接，请运行 setup.bat', timeout: '后台响应超时，等待重新确认',
  unknown: '未收到操作结果，已重新核对线路'
};
const describe = code => errors[code] || '操作失败，请检查配置和后台';
const active = () => state.enabled && state.mode !== 'direct';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let state, pac, pumpTask, syncRequested = false, queue = [];
let publishing = Promise.resolve(), applying = Promise.resolve();

function buildPac() {
  if (!pac) {
    const table = Object.fromEntries(GFW_DOMAINS.map(d => [d.toLowerCase(), 1]));
    pac = 'var route="PROXY 127.0.0.1:' + PORT + '";var domains=' + JSON.stringify(table) + ';' + String(function FindProxyForURL(url, host) {
      if (!host || isPlainHostName(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return 'DIRECT';
      let d = host.toLowerCase().replace(/\.$/, '');
      while (d) {
        if (domains[d] === 1) return route;
        const i = d.indexOf('.');
        if (i < 0) break;
        d = d.substring(i + 1);
      }
      return 'DIRECT';
    });
  }
  return pac;
}

function publish() {
  const view = structuredClone(state);
  publishing = publishing.catch(console.error).then(async () => {
    await chrome.storage.local.set({view});
    const off = !view.enabled || view.mode === 'direct';
    const status = view.nodes[view.actual]?.status;
    const bad = view.proxyError || (!off && (view.helperError || !view.actual || ['down','timeout'].includes(status)));
    const text = view.proxyError ? '!' : off ? '' : view.busy ? '…' : bad ? '!' : status === 'ok' ? 'ON' : '?';
    const suffix = off ? '_off' : '';
    await Promise.all([
      chrome.action.setBadgeText({text}),
      chrome.action.setBadgeBackgroundColor({color:bad ? '#e44840' : text === 'ON' ? '#25aa61' : '#357bea'}),
      chrome.action.setIcon({path:Object.fromEntries([16,48,128].map(n => [n,'icons/icon'+n+suffix+'.png']))})
    ]).catch(console.error);
  });
  return publishing;
}

// Serialize browser setting changes independently from potentially slow route operations.
function applyProxy(onWake=false) {
  applying = applying.catch(console.error).then(async () => {
    const {enabled, mode} = state;
    try {
      const settings = chrome.proxy.settings;
      if (!enabled) {
        if (!onWake || !state.initialized || state.proxyError) await settings.clear({scope:'regular'});
      } else {
        const value = mode === 'direct' ? {mode:'direct'} : mode === 'global' ?
          {mode:'fixed_servers', rules:{singleProxy:{scheme:'http', host:'127.0.0.1', port:PORT}}} :
          {mode:'pac_script', pacScript:{data:buildPac()}};
        const matches = effective => {
          const proxy = effective.value?.rules?.singleProxy;
          return effective.levelOfControl === 'controlled_by_this_extension' && effective.value?.mode === value.mode &&
            (mode !== 'global' || (proxy?.port === PORT && proxy.host === '127.0.0.1')) &&
            (mode !== 'rule' || effective.value.pacScript?.data === value.pacScript.data);
        };
        if (!onWake || !matches(await settings.get({incognito:false}))) {
          await settings.set({value, scope:'regular'});
          if (!matches(await settings.get({incognito:false}))) throw Error('control');
        }
      }
      state.initialized = true;
      state.proxyError = '';
    } catch {
      state.proxyError = enabled ? '代理未生效，请检查其他扩展或浏览器策略' : '未能释放代理设置，请重试';
    }
    const scheduled = await chrome.alarms.get(ALARM);
    if (active() && !scheduled) await chrome.alarms.create(ALARM,{periodInMinutes:1});
    else if (!active() && scheduled) await chrome.alarms.clear(ALARM);
    await publish();
  });
  return applying;
}

async function request(path, post=false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(BASE + path, {
      method:post ? 'POST' : 'GET', cache:'no-store', signal:controller.signal,
      headers:post ? {'X-GHA-Client':'4'} : {}
    });
    if (!response.ok) throw Error('offline');
    return await response.json();
  } catch { throw Error(controller.signal.aborted ? 'timeout' : 'offline'); }
  finally { clearTimeout(timer); }
}

function setCheck(check) {
  const id = String(check.id);
  if (!IDS.includes(id)) return;
  const previous = state.nodes[id];
  const now = Number(check.checkedAt) || Date.now();
  state.nodes[id] = {
    server:check.server || '', location:check.location || '', status:check.status,
    latency:check.status === 'ok' ? check.latency : 0, error:check.error ? describe(check.error) : '',
    checkedAt:now, lastSuccess:check.status === 'ok' ? now :
      (previous?.server === check.server ? previous.lastSuccess : 0)
  };
}

function acceptStatus(d) {
  state.helperError = '';
  state.configured = String(d.node);
  state.actual = d.ready ? state.configured : null;
  state.running = d.running;
  const id = state.configured;
  const info = state.nodes[id];
  if (info?.server !== d.server || state.instance !== d.instance || !d.ready) {
    state.nodes[id] = {server:d.server, status:'unknown', lastSuccess:info?.server === d.server ? info.lastSuccess : 0};
  }
  state.instance = d.instance;
  // Another browser may have switched the shared Helper. Do not fight it on every poll.
  if (!state.align && !state.job && state.actual) state.desired = state.actual;
}

function completeJob(job, result) {
  state.job = null;
  if (result.check && (String(result.check.id) !== state.actual || result.check.server === state.nodes[state.actual]?.server)) setCheck(result.check);
  else if (job.action === 'test') setCheck({id:job.id, status:'unknown',error:result.error,server:state.nodes[job.id]?.server});
  if (job.action === 'switch' && !result.ok && job.id !== state.actual) {
    const old = state.nodes[job.id];
    state.nodes[job.id] = {server:old?.server || '', lastSuccess:old?.lastSuccess || 0,
      status:'unknown', error:describe(result.error)};
  }
  if (job.action === 'switch' && state.desired === job.id) {
    state.align = false;
    state.desired = state.actual || state.configured;
  }
  if (job.action !== 'test') {
    if (!result.ok) {
      const rollback = {ok:'，已恢复原线路',unreachable:'，旧配置已恢复但无法联网',failed:'，原线路恢复失败'};
      state.notice = describe(result.error) + (rollback[result.rollback] || '');
    } else if (result.warning) state.notice = describe(result.warning);
    else if (result.source === 'cache') state.notice = '下载失败，已使用本地配置';
    else if (job.action === 'update') state.notice = '当前线路配置已更新';
    else if (job.action === 'reconnect') state.notice = '已重新连接';
    else state.notice = '';
  }
  return result.ok;
}

// A command is persisted before POST. A restarted worker observes its result instead
// of replaying the command. Each individual fetch has its own short deadline.
async function settle() {
  const job = state.job;
  const deadline = Date.now() + 100000;
  while (true) {
    const d = await request('/status' + (job ? '?op=' + job.token : ''));
    if (d.error) throw Error(d.error);
    if (d.api !== 4 || d.port !== PORT || !IDS.includes(String(d.node))) throw Error('outdated');
    if (!d.busy) {
      acceptStatus(d);
      return job ? completeJob(job, d.result || {ok:false,error:'unknown'}) : true;
    }
    if (Date.now() >= deadline) throw Error('timeout');
    if (!job && !active()) return false;
    if (!state.busy) { state.busy = 'waiting'; await publish(); }
    await sleep(750);
  }
}

async function run(action,id) {
  const token = crypto.randomUUID().replaceAll('-','');
  state.job = {action,id,token};
  state.busy = action;
  await publish();
  if (!active() || (action === 'switch' && state.desired !== id)) { state.job = null; return false; }
  const reply = await request('/'+action+'/'+id+'/'+token,true);
  if (!reply.accepted) {
    state.job = null;
    throw Error(reply.error || 'outdated');
  }
  return settle();
}

async function reconcile() {
  await settle();
  if (!active()) return;
  if (!state.actual && !(state.align && state.desired !== state.configured) && !['reconnect','update'].includes(queue[0]?.action)) {
    if (!await run('recover',state.configured) || !active()) {
      state.align = false;
      queue = [];
      return;
    }
  }
  if (state.align) {
    if (state.configured !== state.desired) {
      await run('switch',state.desired);
      return;
    }
    state.align = false;
  }
  while (active() && !state.align && queue.length) {
    const next = queue.shift();
    await run(next.action,next.id);
  }
  const info = state.nodes[state.actual];
  if (active() && state.actual && !state.align && (!info?.checkedAt || Date.now()-info.checkedAt >= 300000)) {
    await run('test',state.actual);
  }
}

function sync() {
  syncRequested = true;
  if (!pumpTask) pumpTask = (async () => {
    try {
      while (syncRequested) {
        syncRequested = false;
        try { if (active() || state.job) await reconcile(); }
        catch (err) {
          state.actual = null;
          state.helperError = describe(err.message);
          queue = [];
          if (state.job?.action === 'test') {
            const id = state.job.id;
            setCheck({id,server:state.nodes[id]?.server,status:'timeout',error:err.message});
          }
        }
        state.busy = '';
        await publish();
      }
    } finally { pumpTask = null; }
  })();
  return pumpTask;
}

async function dispatch(m) {
  await ready;
  if (m.action === 'sync') return sync();
  if (m.action === 'preferences') {
    const wasActive = active();
    if (typeof m.enabled === 'boolean') state.enabled = m.enabled;
    if (modes.includes(m.mode)) state.mode = m.mode;
    if (!active()) {
      queue = [];
      state.align = false;
      state.desired = state.actual || state.configured || state.desired;
      state.notice = '';
    } else if (!wasActive) { state.align = true; state.actual = null; state.instance = ''; }
    await applyProxy();
    if (active()) await sync();
    return;
  }
  if (!active()) return;
  if (state.helperError && !state.busy && m.action === 'refresh') {
    await sync();
    if (state.helperError || !active()) return;
  }
  if (m.action === 'switch' && IDS.includes(m.id)) {
    if (state.desired === m.id && (state.actual === m.id || state.align)) {
      if (state.helperError) await sync();
      return;
    }
    state.desired = m.id;
    state.align = true;
    queue = [];
  } else if (m.action === 'refresh') {
    if (state.busy || queue.length || state.align) return;
    queue = IDS.map(id => ({action:'test',id}));
  } else if (['update','reconnect'].includes(m.action)) {
    if (state.busy || queue.length || state.align) return;
    queue = [{action:m.action,id:state.configured || state.desired}];
  } else return;
  state.notice = '';
  await publish();
  await sync();
}

async function init() {
  const saved = await chrome.storage.local.get(['view','enabled','mode','activeNode']);
  const old = saved.view || saved;
  state = {
    enabled:old.enabled === true, mode:modes.includes(old.mode) ? old.mode : 'rule',
    desired:IDS.includes(old.desired || old.activeNode) ? (old.desired || old.activeNode) : '1',
    configured:old.configured, actual:null, instance:old.instance, nodes:old.nodes || {},
    align:old.align ?? true, job:old.job || null, busy:'', notice:old.notice || '',
    helperError:'', proxyError:old.proxyError || '', initialized:!!old.initialized, port:PORT
  };
  if (!active()) state.align = false;
  await applyProxy(true);
}
const ready = init();
// Control can change after a successful apply (another extension or browser policy).
chrome.proxy.settings.onChange.addListener(async change => {
  await ready;
  await applying;
  if (!state.enabled || change.incognitoSpecific) return;
  const current = await chrome.proxy.settings.get({incognito:false});
  if (current.levelOfControl !== 'controlled_by_this_extension') {
    state.proxyError = '代理控制权已变更，请检查其他扩展或浏览器策略';
    await publish();
  } else if (state.proxyError) await applyProxy(true);
});
chrome.runtime.onInstalled.addListener(() => dispatch({action:'sync'}));
chrome.runtime.onStartup.addListener(async () => {
  await ready;
  if (active() && !state.job) state.align = true;
  await sync();
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) dispatch({action:'sync'});
});
chrome.runtime.onMessage.addListener((m,sender,reply) => {
  dispatch(m).then(() => reply({view:state}), err => reply({error:err.message}));
  return true;
});
