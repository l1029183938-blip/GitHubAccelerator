var DEFAULT_NODES = [
  { id: "1", name: "线路 1" },
  { id: "2", name: "线路 2" },
];

var $ = function (s) { return document.querySelector(s); };
var masterToggle = $("#masterToggle");
var segmented = $("#segmented");
var statusDot = $("#statusDot");
var statusText = $("#statusText");
var nodeList = $("#nodeList");
var btnRefresh = $("#btnRefresh");
var autoSelect = $("#autoSelect");

var _switchingPopup = false;

async function load() {
  var s = await chrome.storage.local.get(["enabled","mode","activeNode","nodeStatus","autoSelect","nodeInfo","helperPort"]);
  var enabled = s.enabled === true;
  var mode = s.mode || "rule";
  var activeId = s.activeNode || "1";
  var nodeStatus = s.nodeStatus || {};
  var nodeInfo = s.nodeInfo || {};
  var port = s.helperPort || "?";

  masterToggle.checked = enabled;
  autoSelect.checked = s.autoSelect === true;

  var btns = segmented.querySelectorAll("button");
  btns.forEach(function (b) { b.classList.toggle("active", b.dataset.mode === mode); });

  updateStatusBar(enabled, mode, activeId, nodeStatus, nodeInfo, port);
  renderNodeList(enabled, mode, activeId, nodeStatus, nodeInfo);
}

function updateStatusBar(enabled, mode, activeId, nodeStatus, nodeInfo, port) {
  statusDot.className = "status-dot";
  if (!enabled) { statusText.textContent = "代理已关闭"; return; }
  if (mode === "direct") { statusText.textContent = "直连模式"; return; }

  var info = (nodeInfo && nodeInfo[activeId]) || {};
  var loc = info.location || "";
  var s = nodeStatus[activeId];

  if (s === "switching") {
    statusDot.classList.add("checking");
    statusText.textContent = "切换中...";
  } else if (s === "ok") {
    statusDot.classList.add("ok");
    statusText.textContent = loc ? "连接正常 - " + loc : "连接正常";
  } else if (s === "down") {
    statusDot.classList.add("down");
    statusText.textContent = "无响应";
  } else {
    statusText.textContent = "";
  }
}

function renderNodeList(enabled, mode, activeId, nodeStatus, nodeInfo) {
  if (!enabled || mode === "direct") { nodeList.style.display = "none"; return; }
  nodeList.style.display = "";

  var html = "";
  for (var i = 0; i < DEFAULT_NODES.length; i++) {
    var n = DEFAULT_NODES[i];
    var isActive = n.id === activeId;
    var s = nodeStatus[n.id] || "";
    var info = (nodeInfo && nodeInfo[n.id]) || {};
    var detail = info.location || (s === "switching" ? "切换中..." : "");

    html += '<div class="node-item' + (isActive ? " active" : "") + '" data-id="' + n.id + '">' +
      '<span class="radio"></span>' +
      '<div class="node-info">' +
        '<div class="node-name">' + esc(n.name) + '</div>' +
        '<div class="node-detail">' + esc(detail) + '</div>' +
      '</div>' +
      '<span class="node-status ' + s + '"></span>' +
    '</div>';
  }

  nodeList.innerHTML = html;

  nodeList.querySelectorAll(".node-item").forEach(function (item) {
    item.addEventListener("click", async function () {
      if (_switchingPopup || item.dataset.id === activeId) return;
      _switchingPopup = true;
      await chrome.storage.local.set({ activeNode: item.dataset.id });
      setTimeout(function () { _switchingPopup = false; }, 3000);
    });
  });
}

masterToggle.addEventListener("change", async function () {
  await chrome.storage.local.set({ enabled: masterToggle.checked });
});

segmented.addEventListener("click", function (e) {
  if (e.target.tagName === "BUTTON" && e.target.dataset.mode) {
    chrome.storage.local.set({ mode: e.target.dataset.mode });
  }
});

btnRefresh.addEventListener("click", async function () {
  if (btnRefresh.disabled) return;
  btnRefresh.disabled = true;
  btnRefresh.textContent = "检测中...";
  try {
    await chrome.runtime.sendMessage({ action: "refreshNodes" });
    await load();
    // 也拉一下归属地
    chrome.runtime.sendMessage({ action: "pollLocation" });
  } catch (e) { } finally {
    btnRefresh.disabled = false;
    btnRefresh.textContent = "刷新检测";
  }
});

autoSelect.addEventListener("change", async function () {
  await chrome.storage.local.set({ autoSelect: autoSelect.checked });
});

chrome.storage.onChanged.addListener(function () { load(); });

function esc(s) {
  var d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

load();
