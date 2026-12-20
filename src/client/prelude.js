// opencode browser bundle prelude (source: src/client/prelude.js)
// The DSH client module loader serves one browser bundle per package; every
// src/client/*.js file is concatenated into one factory and shares this scope.
// Rules: no import/export, no top-level await, no JSX, unique top-level names.

const React = require("react");
const h = React.createElement;

// DSH's shared UI primitives (markdown, code/terminal blocks, icons, buttons…).
// They are part of DSH's frozen platform module table, so every plugin bundle
// can reuse the exact components the native chat renders. Optional: when a
// host (or SSR test) does not provide them we fall back to our own renderers.
var OC_DSH_UI = null;
try {
  var ocDshUiModule = require("@deepseek-ai/dsh-client-ui-primitives");
  if (ocDshUiModule && typeof ocDshUiModule === "object") OC_DSH_UI = ocDshUiModule;
} catch (error) {
  OC_DSH_UI = null;
}

function ocDshComponent(name) {
  var ui = OC_DSH_UI;
  if (!ui) return null;
  var component = ui[name];
  return typeof component === "function" || (component && typeof component === "object" && component.$$typeof) ? component : null;
}

// Preferred model: the user's own API-key DeepSeek V4.1 Flash 1214 inside
// OpenCode (deepseek/deepseek-flash), never minimax-cn's identically named
// model and never OpenCode's raw default when it points elsewhere.
const OC_PREFERRED_MODEL = {
  providerID: "deepseek",
  modelID: "deepseek-flash",
  name: "DeepSeek V4.1 Flash 1214",
  variants: ["none", "low", "high", "max"],
  defaultVariant: "high"
};

const OPENCODE_NS = "opencode";
const OC_NS = OPENCODE_NS;
const OC_API_BASE = "/api/opencode";
const OC_STYLE_CHUNKS = [];
const OC_STORE_RECENTS = "opencode.recents";
const OC_STORE_MODEL = "opencode.model";
const OC_STORE_SIDE = "opencode.sidebar";

// ---------- tiny helpers ----------

function ocCls() {
  var out = [];
  for (var i = 0; i < arguments.length; i++) {
    var value = arguments[i];
    if (value) out.push(String(value));
  }
  return out.join(" ");
}

function ocIsAbsolutePath(value) {
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(String(value == null ? "" : value).trim());
}

function ocBasename(value) {
  var text = String(value == null ? "" : value).replace(/[\\/]+$/, "");
  if (!text) return "";
  var parts = text.split(/[\\/]/);
  return parts[parts.length - 1] || text;
}

function ocToMs(value) {
  if (typeof value === "number" && isFinite(value)) return value;
  if (typeof value === "string" && value) {
    var parsed = Date.parse(value);
    if (!isNaN(parsed)) return parsed;
    var num = Number(value);
    if (isFinite(num)) return num;
  }
  return 0;
}

function ocFormatTime(value, lang) {
  var ms = ocToMs(value);
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleTimeString(lang === "zh" ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit" });
  } catch (error) {
    return "";
  }
}

function ocDayKey(value) {
  var ms = ocToMs(value);
  if (!ms) return "";
  var d = new Date(ms);
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

function ocDayLabel(value, lang, t) {
  var ms = ocToMs(value);
  if (!ms) return "";
  var d = new Date(ms);
  var now = new Date();
  var dayStart = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
  var diff = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (diff === 0) return t("time.today");
  if (diff === 1) return t("time.yesterday");
  try {
    return d.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  } catch (error) {
    return d.toDateString();
  }
}

function ocRelativeTime(value, lang, t) {
  var ms = ocToMs(value);
  if (!ms) return "";
  var diff = Date.now() - ms;
  if (diff < 45000) return t("time.justNow");
  var mins = Math.round(diff / 60000);
  if (mins < 60) return t("time.minutesAgo", { count: mins });
  var hours = Math.round(mins / 60);
  if (hours < 24) return t("time.hoursAgo", { count: hours });
  var days = Math.round(hours / 24);
  if (days < 7) return t("time.daysAgo", { count: days });
  try {
    return new Date(ms).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
  } catch (error) {
    return "";
  }
}

// ---------- stylesheet collector ----------

function ocAddStyles(css) {
  if (typeof css === "string" && css) OC_STYLE_CHUNKS.push(css);
}

function ocInjectStyles() {
  try {
    if (typeof document === "undefined" || !document.head) return false;
    var existing = document.getElementById("opencode-plugin-styles");
    if (existing) return true;
    var style = document.createElement("style");
    style.id = "opencode-plugin-styles";
    style.textContent = OC_STYLE_CHUNKS.join("\n");
    document.head.appendChild(style);
    return true;
  } catch (error) {
    return false;
  }
}

// ---------- localStorage helpers (never throw) ----------

function ocReadStore(key, fallback) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return fallback;
    var raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    var value = JSON.parse(raw);
    return value === null || value === undefined ? fallback : value;
  } catch (error) {
    return fallback;
  }
}

function ocWriteStore(key, value) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (value === null || value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // storage may be unavailable (private mode / quota); preferences are best effort
  }
}

// ---------- icons (24x24 stroke, currentColor) ----------

const OC_ICON_PATHS = {
  chat: ["M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.6 8.6 0 0 1-3.6-.8L3 21l1.8-5.4A8.5 8.5 0 1 1 21 11.5z", "M8.5 10.5h7", "M8.5 14h4.5"],
  plus: ["M12 5v14", "M5 12h14"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.35-4.35"],
  refresh: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"],
  key: ["M21 2l-2 2", "M15.5 7.5l3 3L22 7l-3-3", "M11.39 11.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78z", "M11.39 11.61L15.5 7.5"],
  folder: ["M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"],
  x: ["M18 6L6 18", "M6 6l12 12"],
  chevronDown: ["M6 9l6 6 6-6"],
  chevronRight: ["M9 18l6-6-6-6"],
  send: ["M12 19V5", "M5 12l7-7 7 7"],
  stop: ["M6 6h12v12H6z"],
  copy: ["M9 9h11v11H9z", "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"],
  check: ["M20 6L9 17l-5-5"],
  trash: ["M3 6h18", "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2", "M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6", "M10 11v6", "M14 11v6"],
  edit: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"],
  alert: ["M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z", "M12 9v4", "M12 17h.01"],
  server: ["M4 4h16v6H4z", "M4 14h16v6H4z", "M8 7h.01", "M8 17h.01"],
  wrench: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],
  sparkle: ["M12 3l1.9 5.8L19.7 10.7l-5.8 1.9L12 18.4l-1.9-5.8L4.3 10.7l5.8-1.9z", "M19 3v3", "M17.5 4.5h3"],
  panel: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M9 3v18"],
  info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-4", "M12 8h.01"],
  arrowDown: ["M12 5v14", "M19 12l-7 7-7-7"],
  clock: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  chart: ["M4 20V10", "M10 20V4", "M16 20v-7", "M22 20H2"]
};

function ocIcon(name, size, className) {
  var paths = OC_ICON_PATHS[name] || OC_ICON_PATHS.chat;
  var px = size || 16;
  var children = [];
  for (var i = 0; i < paths.length; i++) children.push(h("path", { key: i, d: paths[i] }));
  return h("svg", {
    className: ocCls("oc-icon", className),
    width: px,
    height: px,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false"
  }, children);
}

// ---------- DSH current working directory (best effort, never blocks) ----------
// ctx.inject(["sessions", "workspaces"]) -> sessions.list.getSnapshot() gives
// { byId, ids }; the main-view session row carries retainedBy.mainView > 0 and
// usually a cwd. Its owning workspace path (workspaces.list snapshot) is the
// fallback. The value is published through a tiny module-level bus so both the
// main panel and the settings page can follow it without blocking render.

const OC_CWD = { value: "", source: "none", listeners: [] };

function ocCwdGet() {
  return OC_CWD.value;
}

function ocCwdSet(value, source) {
  var next = typeof value === "string" ? value : "";
  var nextSource = next ? (source || "dsh") : "none";
  if (next === OC_CWD.value && nextSource === OC_CWD.source) return;
  OC_CWD.value = next;
  OC_CWD.source = nextSource;
  var list = OC_CWD.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try { list[i](next, nextSource); } catch (error) { /* listener errors must not break others */ }
  }
}

function ocCwdSubscribe(listener) {
  OC_CWD.listeners.push(listener);
  return function () {
    var index = OC_CWD.listeners.indexOf(listener);
    if (index >= 0) OC_CWD.listeners.splice(index, 1);
  };
}

function ocWorkspaceItems(snap) {
  if (!snap || typeof snap !== "object") return [];
  if (Array.isArray(snap.items)) return snap.items;
  if (Array.isArray(snap.workspaces)) return snap.workspaces;
  return [];
}

function ocSessionRows(snap) {
  var rows = [];
  if (!snap || typeof snap !== "object" || !snap.byId) return rows;
  var ids = Array.isArray(snap.ids) && snap.ids.length ? snap.ids : Object.keys(snap.byId);
  for (var i = 0; i < ids.length; i++) {
    var row = snap.byId[ids[i]];
    if (row && typeof row === "object") rows.push(row);
  }
  return rows;
}

function ocWorkspacePath(ws) {
  if (!ws || typeof ws !== "object") return "";
  var value = ws.path || ws.cwd || ws.directory || ws.dir || "";
  return typeof value === "string" ? value : "";
}

function ocWorkspaceId(ws) {
  if (!ws || typeof ws !== "object") return "";
  var value = ws.workspaceId || ws.id || "";
  return typeof value === "string" ? value : "";
}

function ocRowDirectory(row, workspaces) {
  if (!row || typeof row !== "object") return "";
  var direct = row.cwd || row.directory || row.dir || (row.location && row.location.directory) || "";
  if (typeof direct === "string" && direct) return direct;
  var wsId = row.workspaceId || row.workspace || "";
  var sessionId = row.sessionId || row.id || "";
  for (var i = 0; i < workspaces.length; i++) {
    var ws = workspaces[i];
    if (!ws) continue;
    var id = ocWorkspaceId(ws);
    var list = ws.sessionIds || ws.sessions || [];
    var owns = (wsId && id === wsId) || (sessionId && Array.isArray(list) && list.indexOf(sessionId) >= 0);
    if (owns) {
      var path = ocWorkspacePath(ws);
      if (path) return path;
    }
  }
  return "";
}

function ocRowStamp(row) {
  if (!row || typeof row !== "object") return 0;
  return ocToMs(row.updatedAt || row.updated || row.lastActivityAt || row.createdAt || row.created || 0);
}

function ocResolveDshCwd(sessionsSnap, workspacesSnap) {
  var workspaces = ocWorkspaceItems(workspacesSnap);
  var rows = ocSessionRows(sessionsSnap);
  var main = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var by = row.retainedBy && typeof row.retainedBy === "object" ? row.retainedBy : null;
    if (by && Number(by.mainView) > 0) main.push(row);
  }
  main.sort(function (a, b) { return ocRowStamp(b) - ocRowStamp(a); });
  for (var j = 0; j < main.length; j++) {
    var dir = ocRowDirectory(main[j], workspaces);
    if (dir) return dir;
  }
  // Fallback: the workspace the main row belongs to, even when the row has no cwd.
  for (var k = 0; k < main.length; k++) {
    var wsId = main[k].workspaceId || main[k].workspace || "";
    var sid = main[k].sessionId || main[k].id || "";
    for (var w = 0; w < workspaces.length; w++) {
      var ws = workspaces[w];
      if (!ws) continue;
      var list = ws.sessionIds || ws.sessions || [];
      if ((wsId && ocWorkspaceId(ws) === wsId) || (sid && Array.isArray(list) && list.indexOf(sid) >= 0)) {
        var path = ocWorkspacePath(ws);
        if (path) return path;
      }
    }
  }
  // Last resort: an explicitly active workspace, or the only workspace there is.
  var activeId = (workspacesSnap && (workspacesSnap.activeWorkspaceId || workspacesSnap.currentWorkspaceId)) || "";
  if (activeId) {
    for (var a = 0; a < workspaces.length; a++) {
      if (ocWorkspaceId(workspaces[a]) === activeId) {
        var activePath = ocWorkspacePath(workspaces[a]);
        if (activePath) return activePath;
      }
    }
  }
  if (workspaces.length === 1) {
    var onlyPath = ocWorkspacePath(workspaces[0]);
    if (onlyPath) return onlyPath;
  }
  return "";
}

function ocAttachDshCwd(ctx) {
  var disposed = false;
  var services = null;
  var unsubs = [];
  var timer = null;

  function refresh() {
    if (disposed) return;
    var sessionSnap = null;
    var workspaceSnap = null;
    try {
      if (services && services.sessions && services.sessions.list && typeof services.sessions.list.getSnapshot === "function") {
        sessionSnap = services.sessions.list.getSnapshot();
      }
    } catch (error) { /* optional service */ }
    try {
      if (services && services.workspaces && services.workspaces.list && typeof services.workspaces.list.getSnapshot === "function") {
        workspaceSnap = services.workspaces.list.getSnapshot();
      }
    } catch (error) { /* optional service */ }
    var found = ocResolveDshCwd(sessionSnap, workspaceSnap);
    if (found) ocCwdSet(found, "dsh");
    else if (OC_CWD.value) ocCwdSet("", "none");
  }

  function bindScope(scope) {
    if (disposed || !scope) return;
    try {
      var sessions = typeof scope.get === "function" ? scope.get("sessions") : scope.sessions;
      var workspaces = typeof scope.get === "function" ? scope.get("workspaces") : scope.workspaces;
      services = { sessions: sessions, workspaces: workspaces };
    } catch (error) {
      services = null;
    }
    if (!services) return;
    var stores = [services.sessions && services.sessions.list, services.workspaces && services.workspaces.list];
    for (var i = 0; i < stores.length; i++) {
      try {
        var store = stores[i];
        if (store && typeof store.subscribe === "function") {
          var off = store.subscribe(refresh);
          if (typeof off === "function") unsubs.push(off);
        }
      } catch (error) { /* ignore */ }
    }
    refresh();
  }

  try {
    if (ctx && typeof ctx.inject === "function") {
      ctx.inject(["sessions", "workspaces"], function (scope) {
        bindScope(scope);
        return function () {
          for (var i = 0; i < unsubs.length; i++) {
            try { unsubs[i](); } catch (error) { /* ignore */ }
          }
          unsubs = [];
          services = null;
        };
      });
    }
  } catch (error) { /* sessions/workspaces not available: settings default directory still applies */ }

  timer = setInterval(refresh, 1500);
  return function () {
    disposed = true;
    if (timer) clearInterval(timer);
    timer = null;
    for (var i = 0; i < unsubs.length; i++) {
      try { unsubs[i](); } catch (error) { /* ignore */ }
    }
    unsubs = [];
    services = null;
  };
}

