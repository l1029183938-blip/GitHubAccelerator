// ==================== 线路 ====================
var DEFAULT_NODES = [
  { id: "1", name: "线路 1 - Hysteria2" },
  { id: "2", name: "线路 2 - Hysteria" },
];

var DEFAULTS = {
  enabled: false,
  mode: "rule",
  activeNode: "1",
  nodes: DEFAULT_NODES,
  nodeStatus: {},
  autoSelect: false,
  helperPort: 7890,
};

importScripts("rules/gfw-domains.js");

var pacCache = new Map();
var _refreshing = false;
var _switching = false;
var HELPER = "http://127.0.0.1:9878";

// ==================== 初始化 ====================
async function init() {
  var s = await chrome.storage.local.get(["enabled","mode","activeNode","nodes","nodeStatus","autoSelect","helperPort"]);
  if (!s.nodes || s.nodes.length === 0) await chrome.storage.local.set(DEFAULTS);
  await chrome.storage.local.set({ enabled: false });

  // 从 helper 获取端口
  try {
    var resp = await fetch(HELPER + "/status", { mode: "cors" });
    var d = await resp.json();
    if (d.port && d.port > 0) {
      await chrome.storage.local.set({ helperPort: d.port });
    }
  } catch (e) { }

  await applySettings();
  setTimeout(function () { pollLocation(); }, 4000);
}

// ==================== PAC 脚本 ====================
function buildPacScript(port) {
  var key = "pac_" + port;
  if (pacCache.has(key)) return pacCache.get(key);

  var entries = [];
  for (var i = 0; i < GFW_DOMAINS.length; i++) {
    entries.push('_d["' + GFW_DOMAINS[i] + '"]=1');
  }

  var pac = 'function FindProxyForURL(url,host){' +
    'if(!host||isPlainHostName(host))return"DIRECT";' +
    'if(/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(host))return"DIRECT";' +
    'host=host.toLowerCase();var d=host;' +
    'while(1){if(_d[d])return"PROXY 127.0.0.1:' + port + '";' +
    'var i=d.indexOf(".");if(i<0)return"DIRECT";d=d.substring(i+1);}' +
    '}' +
    'var _d={};' + entries.join(";") + ';';

  pacCache.set(key, pac);
  return pac;
}

// ==================== 代理设置 ====================
async function applySettings() {
  if (_refreshing || _switching) return;

  var s = await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus","helperPort"]);
  var enabled = s.enabled === true;
  var mode = s.mode || "rule";
  var nodeStatus = s.nodeStatus || {};
  var port = s.helperPort || 7890;

  if (!enabled) {
    await chrome.proxy.settings.set({ value: { mode: "direct" }, scope: "regular" });
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setIcon({ path: { "16": "icon16_off.png", "48": "icon48_off.png", "128": "icon128_off.png" } });
    return;
  }

  try {
    if (mode === "direct") {
      await chrome.proxy.settings.set({ value: { mode: "direct" }, scope: "regular" });
    } else if (mode === "global") {
      await chrome.proxy.settings.set({
        value: { mode: "fixed_servers", rules: { singleProxy: { scheme: "http", host: "127.0.0.1", port: port } } },
        scope: "regular",
      });
    } else {
      await chrome.proxy.settings.set({
        value: { mode: "pac_script", pacScript: { data: buildPacScript(port) } },
        scope: "regular",
      });
    }

    var status = nodeStatus[s.activeNode || "1"];
    if (status === "ok") {
      await chrome.action.setBadgeText({ text: "ON" });
      await chrome.action.setBadgeBackgroundColor({ color: "#34c759" });
    } else if (status === "down") {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#ff3b30" });
    } else {
      await chrome.action.setBadgeText({ text: "ON" });
      await chrome.action.setBadgeBackgroundColor({ color: "#007aff" });
    }
    await chrome.action.setIcon({ path: { "16": "icon16.png", "48": "icon48.png", "128": "icon128.png" } });
  } catch (e) {
    console.error("[代理开关] 设置失败:", e.message);
  }
}

// ==================== 切换线路 ====================
async function switchLine(id) {
  _switching = true;
  try {
    var resp = await fetch(HELPER + "/switch?id=" + id, { mode: "cors" });
    var d = await resp.json();
    if (d.ok) {
      // 更新端口
      if (d.port) await chrome.storage.local.set({ helperPort: d.port });
      // 标记 switching
      var ns = {}; ns[id] = "switching";
      await chrome.storage.local.set({ nodeStatus: ns });
    }
    return d.ok === true;
  } catch (e) {
    return false;
  } finally {
    _switching = false;
  }
}

// ==================== 异步拉归属地 ====================
async function pollLocation() {
  try {
    var resp = await fetch(HELPER + "/location", { mode: "cors" });
    var d = await resp.json();
    if (d.location) {
      var s = await chrome.storage.local.get(["activeNode"]);
      var nid = s.activeNode || "1";
      var ni = {};
      ni[nid] = { location: d.location, server: d.server || "?" };
      await chrome.storage.local.set({ nodeInfo: ni });
    }
  } catch (e) { }
  // 继续轮询（查到后停止）
  if (!d || !d.location) {
    setTimeout(function () { pollLocation(); }, 2000);
  }
}

// ==================== 连通检查 ====================
async function checkCurrentNode() {
  try {
    var c = new AbortController();
    setTimeout(function () { c.abort(); }, 3000);
    await fetch("https://www.google.com", { mode: "no-cors", signal: c.signal });
    return "ok";
  } catch (e) { return "down"; }
}

async function refreshAllNodes() {
  _refreshing = true;
  var s = await chrome.storage.local.get(["activeNode","nodeStatus","autoSelect"]);
  var status = s.nodeStatus || {};
  var activeId = s.activeNode || "1";

  status[activeId] = await checkCurrentNode();
  await chrome.storage.local.set({ nodeStatus: status });

  // 挂了且允许自动选择 → 切另一条
  if (status[activeId] === "down" && s.autoSelect) {
    var other = activeId === "1" ? "2" : "1";
    var ok = await switchLine(other);
    if (ok) {
      status[other] = await checkCurrentNode();
      if (status[other] === "ok") {
        await chrome.storage.local.set({ activeNode: other, nodeStatus: status });
      }
    }
  }

  _refreshing = false;
  await applySettings();
  return status;
}

// ==================== 事件 ====================
chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

chrome.storage.onChanged.addListener(function (changes) {
  if (!_refreshing && !_switching) {
    if (changes.activeNode && changes.activeNode.newValue) {
      var id = changes.activeNode.newValue;
      switchLine(id).then(function (ok) {
        if (ok) {
          checkCurrentNode().then(function (r) {
            var u = {}; u[id] = r;
            chrome.storage.local.set({ nodeStatus: u });
          });
          // 触发异步归属地查询
          pollLocation();
        }
      });
    }
    applySettings();
  }
});

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg.action === "refreshNodes") {
    refreshAllNodes().then(function (s) { sendResponse({ nodeStatus: s }); });
    return true;
  }
  if (msg.action === "pollLocation") {
    pollLocation().then(function () {
      chrome.storage.local.get(["nodeInfo"]).then(function (s) {
        sendResponse(s.nodeInfo || {});
      });
    });
    return true;
  }
});
