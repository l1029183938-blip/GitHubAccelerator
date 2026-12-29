// Only the service worker writes the UI snapshot. The Helper owns the committed line.
importScripts('rules/gfw-domains.js');
importScripts('regions.js');
const BASE = 'http://127.0.0.1:9877/v4';
const PORT = 7890;
const ALARM = 'route-status';
const IDS = ['1', '2'];
const validId = id => /^(?:[12]|[pu][a-f0-9]{16})$/.test(id);
const modes = ['direct', 'rule', 'global'];
const errors = {
  yaml_missing:'内置 YAML 组件不可用，请完整解压并运行 setup.bat',
  python_missing:'请重新运行新版 setup.bat 以升级本地后台', optimizer_failed:'优选失败，请更新后台后重试',
  unsupported_feed:'订阅中无兼容线路，保留原名单',
  no_sources:'未能获取可用订阅，已保留原名单', no_candidates:'本轮没有达标线路，已保留原名单',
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

// An absolute deadline survives popup closure and service worker restarts.
function setNotice(text='', autoHide=false) {
  state.notice=text;
  state.noticeId=text ? crypto.randomUUID() : '';
  state.noticeUntil=text && autoHide ? Date.now()+5000 : 0;
}

function publish() {
  if (state.noticeUntil && state.noticeUntil<=Date.now()) setNotice();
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

async function request(path, post=false, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(BASE + path, {
      method:post ? 'POST' : 'GET', body, cache:'no-store', signal:controller.signal,
      headers:post ? {'X-GHA-Client':'4'} : {}
    });
    if (!response.ok) throw Error('offline');
    return await response.json();
  } catch { throw Error(controller.signal.aborted ? 'timeout' : 'offline'); }
  finally { clearTimeout(timer); }
}

const country = code => typeof code==='string' && /^[A-Z]{2}$/.test(code) && code!=='XX' ? code : 'ZZ';
function setCheck(check) {
  const id = String(check.id);
  if (!validId(id)) return;
  const previous = state.nodes[id];
  const now = Number(check.checkedAt) || Date.now();
  state.nodes[id] = {
    server:check.server || '', region:id.startsWith('u') ? subscriptionRegion(state.personal.find(r=>r.id===id)?.name) : country(check.region), status:check.status,
    latency:check.status === 'ok' ? check.latency : 0, error:check.error ? describe(check.error) : '',
    checkedAt:now, lastSuccess:check.status === 'ok' ? now :
      (previous?.server === check.server ? previous.lastSuccess : 0)
  };
}

function acceptStatus(d) {
  state.helperError = '';
  state.optimizer = !!d.optimizer;
  state.subscriptions=!!d.subscriptions;
  state.batchTest=!!d.batchTest;
  state.personal=Array.isArray(d.personal) ? d.personal.filter(r=>validId(r.id)&&r.id.startsWith('u')).slice(0,300)
    .map(({id,group,name,server,online})=>({id,group,name,region:subscriptionRegion(name),server,online})) : [];
  state.regional = !!d.regional;
  state.best = Array.isArray(d.best) ? d.best.filter(x => validId(x.id) && x.id.startsWith('p')).slice(0,32) : [];
  for (const row of state.best) row.region=row.verified ? country(row.region) : 'ZZ';
  state.configured = String(d.node);
  for (const key of Object.keys(state.nodes)) {
    if (!IDS.includes(key) && key !== state.configured && ![...state.best,...state.personal].some(r => r.id === key)) delete state.nodes[key];
  }
  for (const row of state.best) {
    if (row.id !== state.configured && row.checkedAt > (state.nodes[row.id]?.checkedAt || 0)) {
      setCheck({...row, status:'ok', latency:row.median});
    }
  }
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

function updateBatch(job,checks,testing=[]) {
  const valid = new Set(job.ids);
  const done = new Set();
  for (const check of checks || []) {
    if (!valid.has(check.id) || done.has(check.id)) continue;
    done.add(check.id);
    if (!state.personal.some(row=>row.id===check.id)) continue;
    if (check.checkedAt && state.nodes[check.id]?.checkedAt >= check.checkedAt) continue;
    setCheck(check);
  }
  const inFlight=testing.filter(id=>valid.has(id) && !done.has(id));
  const changed = job.done!==done.size || String(job.testing)!==String(inFlight);
  job.done=done.size;
  job.testing=inFlight;
  return changed;
}

function stopBatch() {
  const job=state.job;
  if (job?.action!=='batch' || job.stopping) return;
  job.stopping=true;
  // The pump retries cancellation if a stop races the initial POST.
  request('/cancel/1/'+job.token,true).catch(()=>{});
}

function completeJob(job, result) {
  state.job = null;
  if (job.action==='batch') {
    if (result.checks) updateBatch(job,result.checks);
    if (active() && !state.align) {
      const passed=job.ids.filter(id=>result.checks?.some(c=>c.id===id && c.status==='ok')).length;
      setNotice(!result.ok ? describe(result.error) : result.cancelled ?
        '已停止 · 完成 '+job.done+'/'+job.ids.length+' 条' : '检测完成 · '+passed+'/'+job.ids.length+' 条可用',
        result.ok && (result.cancelled || passed>0));
    }
    return result.ok;
  }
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
      setNotice(describe(result.error) + (rollback[result.rollback] || ''));
    } else if (result.warning) setNotice(describe(result.warning));
    else if (result.source === 'cache') setNotice('下载失败，已使用本地配置');
    else if (job.action === 'optimize') {
      const count = state.best.filter(r => job.id==='1' || (r.region==='—'?'ZZ':r.region)===job.id).length;
      setNotice('本次范围推荐 ' + count + ' 条 · 当前线路保持不变',true);
    }
    else if (job.action === 'update') setNotice('当前线路配置已更新',true);
    else if (job.action === 'reconnect') setNotice('已重新连接',true);
    else setNotice();
  }
  return result.ok;
}

// A command is persisted before POST. A restarted worker observes its result instead
// of replaying the command. Each individual fetch has its own short deadline.
async function settle() {
  const job = state.job;
  const deadline = Date.now() + (job?.action === 'batch' ? 30000+Math.ceil(job.ids.length/4)*18000 : job?.action === 'optimize' ? 280000 : 100000);
  while (true) {
    const d = await request('/status' + (job ? '?op=' + job.token : ''));
    if (d.error) throw Error(d.error);
    if (d.api !== 4 || d.port !== PORT || !validId(String(d.node))) throw Error('outdated');
    if (!d.busy) {
      acceptStatus(d);
      return job ? completeJob(job, d.result || {ok:false,error:'unknown'}) : true;
    }
    if (job?.action==='batch' && d.busy==='batch') {
      if (job.stopping) await request('/cancel/1/'+job.token,true);
      if (updateBatch(job,d.checks,d.testing)) await publish();
    }
    if (Date.now() >= deadline) throw Error('timeout');
    if (!job && !active()) return false;
    if (!state.busy) { state.busy = 'waiting'; await publish(); }
    await sleep(750);
  }
}

async function run(action,id,ids) {
  const token = crypto.randomUUID().replaceAll('-','');
  state.job = ids ? {action,id,token,ids,done:0,testing:[]} : {action,id,token};
  state.busy = action;
  await publish();
  if (!active() || state.job.stopping || (action === 'switch' && state.desired !== id)) { state.job = null; return false; }
  const reply = await request('/'+action+'/'+id+'/'+token,true,ids?.join(','));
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
  const manualTest=queue.some(item=>item.action==='test'||item.action==='batch');
  while (active() && !state.align && queue.length) {
    const next = queue.shift();
    await run(next.action,next.id,next.ids);
  }
  if (manualTest) return;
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
  if (m.action === 'dismissNotice') {
    if (state.noticeId && m.id===state.noticeId) {
      setNotice();
      await publish();
    }
    return;
  }
  if (m.action === 'sync') return sync();
  if (m.action === 'subscriptionsChanged') {
    // A re-import can change the route behind the same display name.
    for (const id of Object.keys(state.nodes)) if (id.startsWith('u') && id!==state.actual) delete state.nodes[id];
    if (active()) await sync();
    else {state.personal=[]; await publish();}
    return;
  }
  if (m.action === 'stopRefresh') {
    if (state.job?.action==='batch') {
      stopBatch();
      await publish();
    }
    return;
  }
  if (m.action === 'preferences') {
    const wasActive = active();
    if (typeof m.enabled === 'boolean') state.enabled = m.enabled;
    if (modes.includes(m.mode)) state.mode = m.mode;
    if (!active()) {
      stopBatch();
      queue = [];
      state.align = false;
      state.desired = state.actual || state.configured || state.desired;
      setNotice();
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
  if (m.action === 'switch' && (IDS.includes(m.id) || [...state.best,...state.personal].some(x => x.id === m.id))) {
    if (state.desired === m.id && (state.actual === m.id || state.align)) {
      if (state.helperError) await sync();
      return;
    }
    stopBatch();
    state.desired = m.id;
    state.align = true;
    queue = [];
  } else if (m.action === 'optimize') {
    if (state.busy || queue.length || state.align || !state.optimizer) return;
    const scope = m.region || '1';
    if (scope !== '1' && (!state.regional || !/^[A-Z]{2}$/.test(scope))) return;
    queue = [{action:'optimize',id:scope}];
  } else if (m.action === 'refresh') {
    if (state.busy || queue.length || state.align) return;
    const mine=m.source==='personal';
    const rows=mine ? state.personal : [...state.best,...IDS.map(id=>({id}))];
    const ids=rows.filter(row=>!m.region || routeRegion(state,row)===m.region).map(row=>row.id);
    if (mine && Array.isArray(m.visible)) ids.unshift(...m.visible.filter(id=>ids.includes(id)));
    if (state.actual && state.actual.startsWith('u')===mine && (!m.region || ids.includes(state.actual))) ids.unshift(state.actual);
    const targets=[...new Set(ids)];
    if (!targets.length) return;
    queue=mine && state.batchTest ? [{action:'batch',id:'1',ids:targets}] : targets.map(id=>({action:'test',id}));
  } else if (['update','reconnect'].includes(m.action)) {
    if (state.busy || queue.length || state.align) return;
    queue = [{action:m.action,id:state.configured || state.desired}];
  } else return;
  setNotice();
  await publish();
  await sync();
}

async function init() {
  const saved = await chrome.storage.local.get(['view','enabled','mode','activeNode']);
  const old = saved.view || saved;
  state = {
    enabled:old.enabled === true, mode:modes.includes(old.mode) ? old.mode : 'rule',
    best:old.best || [], personal:old.personal || [], optimizer:false, subscriptions:false,
    desired:validId(old.desired || old.activeNode) ? (old.desired || old.activeNode) : '1',
    configured:old.configured, actual:null, instance:old.instance, nodes:old.nodes || {},
    align:old.align ?? true, job:old.job || null, busy:old.job?.action || '',
    notice:old.noticeId ? old.notice : '', noticeId:old.noticeId || '', noticeUntil:old.noticeUntil || 0,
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
