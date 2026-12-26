// opencode sidebar integration (source: src/client/sidebar-nav.js)
// Reuses DSH's own sidebar. A tiny always-mounted slot component
// (`sidebar.footer.action`) portals a `dsh / opencode` source switcher and the
// OpenCode session list into DSH's `sidebar.workspaces` region. The native
// workspace browser stays in place for `dsh`; for `opencode` it is hidden and
// the list below uses DSH's sidebar tokens, row geometry and interactions.

var OC_STORE_SOURCE = "opencode.sidebarSource";

var OC_REACT_DOM = null;
try {
  var ocReactDomModule = require("react-dom");
  if (ocReactDomModule && typeof ocReactDomModule.createPortal === "function") OC_REACT_DOM = ocReactDomModule;
} catch (error) {
  OC_REACT_DOM = null;
}

// ---------- shared store between the sidebar portal and the main panel ----------

var OC_NAV = {
  source: (function () {
    var stored = ocReadStore(OC_STORE_SOURCE, "dsh");
    return stored === "opencode" ? "opencode" : "dsh";
  })(),
  sessions: [],
  sessionsLoading: false,
  sessionsError: "",
  links: {},
  loaded: false,
  phase: "loading",
  activeId: null,
  serverReady: false,
  live: false,
  request: { seq: 0, type: "", row: null },
  command: { seq: 0, type: "", id: "", title: "" },
  listeners: []
};

var OC_NAV_FETCH = { busy: false, linksBusy: false };

function ocNavSnapshot() {
  return {
    source: OC_NAV.source,
    sessions: OC_NAV.sessions,
    sessionsLoading: OC_NAV.sessionsLoading,
    sessionsError: OC_NAV.sessionsError,
    links: OC_NAV.links,
    loaded: OC_NAV.loaded,
    phase: OC_NAV.phase,
    activeId: OC_NAV.activeId,
    serverReady: OC_NAV.serverReady,
    live: OC_NAV.live,
    request: OC_NAV.request,
    command: OC_NAV.command
  };
}

function ocNavSubscribe(listener) {
  OC_NAV.listeners.push(listener);
  return function () {
    var index = OC_NAV.listeners.indexOf(listener);
    if (index >= 0) OC_NAV.listeners.splice(index, 1);
  };
}

function ocNavEmit() {
  var list = OC_NAV.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try { list[i](); } catch (error) { /* listener errors must not break others */ }
  }
}

function ocNavUseState() {
  var pair = React.useState(function () { return ocNavSnapshot(); });
  var snapshot = pair[0];
  var setSnapshot = pair[1];
  React.useEffect(function () {
    function sync() { setSnapshot(ocNavSnapshot()); }
    var off = ocNavSubscribe(sync);
    sync();
    return off;
  }, []);
  return snapshot;
}

// ---------- DSH native sessions (read + continue in DSH) ----------

var OC_DSH_SESSIONS = { rows: [], open: null, listeners: [] };

function ocDshSessionsPublish(rows, open) {
  OC_DSH_SESSIONS.rows = Array.isArray(rows) ? rows : [];
  if (open) OC_DSH_SESSIONS.open = open;
  var list = OC_DSH_SESSIONS.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try { list[i](OC_DSH_SESSIONS.rows); } catch (error) { /* listener errors must not break others */ }
  }
}

function ocDshSessionsSubscribe(listener) {
  OC_DSH_SESSIONS.listeners.push(listener);
  return function () {
    var index = OC_DSH_SESSIONS.listeners.indexOf(listener);
    if (index >= 0) OC_DSH_SESSIONS.listeners.splice(index, 1);
  };
}

function ocDshOpenSession(sessionId) {
  try {
    var opener = OC_DSH_SESSIONS.open;
    if (opener && typeof opener.openSession === "function") {
      opener.openSession(sessionId);
      return true;
    }
  } catch (error) { /* the DSH UI keeps its current session */ }
  return false;
}

// Read DSH's own session catalog from the client session service so the
// OpenCode source can also open (and continue) native DSH conversations.
function ocAttachDshSessions(ctx) {
  if (!ctx || typeof ctx.inject !== "function") return;
  try {
    ctx.inject(["sessions", "uiWorkspace"], function (scope) {
      var store = scope && scope.sessions ? scope.sessions.list : null;
      var opener = scope ? scope.uiWorkspace : null;
      function read() {
        var rows = [];
        try {
          var snap = store && typeof store.getSnapshot === "function" ? store.getSnapshot() : null;
          var byId = snap && snap.byId ? snap.byId : null;
          if (byId) {
            var ids = Array.isArray(snap.ids) && snap.ids.length ? snap.ids : Object.keys(byId);
            for (var i = 0; i < ids.length; i++) {
              var row = byId[ids[i]];
              if (!row || row.archived || row.blank) continue;
              rows.push({
                id: row.id,
                title: row.title || "",
                directory: row.cwd || "",
                updated: row.updatedAt || row.createdAt || 0,
                running: !!row.running
              });
            }
          }
        } catch (error) { rows = []; }
        rows.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
        ocDshSessionsPublish(rows, opener);
      }
      if (store && typeof store.subscribe === "function") {
        try { store.subscribe(read); } catch (error) { /* optional */ }
      }
      read();
    });
  } catch (error) { /* DSH session services are optional */ }
}

function ocNavSource() {
  return OC_NAV.source;
}

function ocNavSetSource(next) {
  var value = next === "opencode" ? "opencode" : "dsh";
  if (value === OC_NAV.source) return;
  OC_NAV.source = value;
  ocWriteStore(OC_STORE_SOURCE, value);
  ocNavEmit();
}

function ocNavOpenPanel() {
  try {
    var ctx = OPENCODE_APPLY_CTX;
    if (!ctx) return;
    var layout = null;
    try { if (typeof ctx.get === "function") layout = ctx.get("layout"); } catch (error) { layout = null; }
    if (!layout && ctx.layout) layout = ctx.layout;
    if (layout && typeof layout.selectPanel === "function") layout.selectPanel("opencode");
  } catch (error) { /* layout may not be ready yet; opening again from the list retries */ }
}

function ocNavPublish(patch) {
  if (!patch || typeof patch !== "object") return;
  var changed = false;
  var keys = ["sessions", "sessionsLoading", "sessionsError", "loaded", "phase", "activeId", "serverReady", "live"];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!(key in patch)) continue;
    if (OC_NAV[key] !== patch[key]) {
      OC_NAV[key] = patch[key];
      changed = true;
    }
  }
  if (changed) ocNavEmit();
}

function ocNavRefreshSessions() {
  if (OC_NAV_FETCH.busy) return Promise.resolve(null);
  OC_NAV_FETCH.busy = true;
  if (!OC_NAV.sessions.length && !OC_NAV.loaded) {
    OC_NAV.sessionsLoading = true;
    ocNavEmit();
  }
  return ocApiListSessions("", { all: true }).then(function (data) {
    OC_NAV_FETCH.busy = false;
    var list = data && Array.isArray(data.sessions) ? data.sessions : [];
    OC_NAV.sessions = list;
    OC_NAV.sessionsLoading = false;
    OC_NAV.sessionsError = "";
    OC_NAV.loaded = true;
    ocNavEmit();
    // Pick up DSH <-> OpenCode links after the session list settles so rows
    // can show the linked badge and the continue action.
    if (typeof ocApiInteropLinks === "function") ocNavRefreshInteropLinks();
    return list;
  }, function (error) {
    OC_NAV_FETCH.busy = false;
    OC_NAV.sessionsLoading = false;
    OC_NAV.sessionsError = ocStringifyError(error);
    OC_NAV.loaded = true;
    ocNavEmit();
    return null;
  });
}


// DSH <-> OpenCode interop links (host route /api/opencode/interop/links).
// Kept in the shared store so every sidebar render can label DSH rows that
// already have an OpenCode continuation without refetching per row.
function ocNavRefreshInteropLinks() {
  if (OC_NAV_FETCH.linksBusy || typeof ocApiInteropLinks !== "function") return Promise.resolve(null);
  OC_NAV_FETCH.linksBusy = true;
  return ocApiInteropLinks().then(function (data) {
    OC_NAV_FETCH.linksBusy = false;
    OC_NAV.links = data && data.links && typeof data.links === "object" ? data.links : {};
    ocNavEmit();
    return OC_NAV.links;
  }, function () {
    OC_NAV_FETCH.linksBusy = false;
    return null;
  });
}

function ocNavRememberLink(link) {
  if (!link || !link.dshSessionId) return;
  var next = Object.assign({}, OC_NAV.links || {});
  next[link.dshSessionId] = link;
  OC_NAV.links = next;
  ocNavEmit();
}

function ocNavSelectSession(row) {
  if (!row || !row.id) return;
  OC_NAV.request = { seq: OC_NAV.request.seq + 1, type: "select", row: row };
  ocNavEmit();
  ocNavOpenPanel();
}

function ocNavRequestNewChat() {
  OC_NAV.request = { seq: OC_NAV.request.seq + 1, type: "new", row: null };
  OC_NAV.activeId = null;
  ocNavEmit();
  ocNavOpenPanel();
}

function ocNavPatchSession(id, patch) {
  if (!id || !patch) return;
  var next = [];
  for (var i = 0; i < OC_NAV.sessions.length; i++) {
    var row = OC_NAV.sessions[i];
    if (!row || row.id !== id) { if (row) next.push(row); continue; }
    next.push(Object.assign({}, row, patch));
  }
  OC_NAV.sessions = next;
  ocNavEmit();
}

function ocNavRenameLocal(id, title) {
  OC_NAV.sessions = OC_NAV.sessions.map(function (row) {
    return row && row.id === id ? Object.assign({}, row, { title: title }) : row;
  });
  OC_NAV.command = { seq: OC_NAV.command.seq + 1, type: "rename", id: id, title: title };
  ocNavEmit();
}

function ocNavDeleteLocal(id) {
  var wasActive = OC_NAV.activeId === id;
  OC_NAV.sessions = OC_NAV.sessions.filter(function (row) { return !row || row.id !== id; });
  if (wasActive) OC_NAV.activeId = null;
  OC_NAV.command = { seq: OC_NAV.command.seq + 1, type: "delete", id: id, title: "" };
  ocNavEmit();
}

// ---------- DSH-matched sidebar components ----------

function ocSideNormDir(value) {
  return String(value == null ? "" : value).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function ocSideGroupSessions(sessions, query) {
  var q = String(query || "").trim().toLowerCase();
  var groups = [];
  var index = {};
  var list = Array.isArray(sessions) ? sessions.slice() : [];
  list.sort(function (a, b) { return ocToMs(b && (b.updated || b.created)) - ocToMs(a && (a.updated || a.created)); });
  for (var i = 0; i < list.length; i++) {
    var row = list[i];
    if (!row || !row.id) continue;
    if (q) {
      var hay = ((row.title || "") + " " + (row.directory || "") + " " + (row.id || "")).toLowerCase();
      if (hay.indexOf(q) < 0) continue;
    }
    var dir = typeof row.directory === "string" ? row.directory : "";
    var key = ocSideNormDir(dir) || "__ungrouped__";
    if (!index[key]) {
      index[key] = { key: key, dir: dir, rows: [], stamp: 0 };
      groups.push(index[key]);
    }
    index[key].rows.push(row);
    var stamp = ocToMs(row.updated || row.created);
    if (stamp > index[key].stamp) index[key].stamp = stamp;
  }
  groups.sort(function (a, b) {
    if (a.key === "__ungrouped__") return 1;
    if (b.key === "__ungrouped__") return -1;
    return b.stamp - a.stamp;
  });
  return groups;
}

function ocSideIcon(name, fallbackName, size, className) {
  var candidates = [name];
  var match = /^(.*?)(?:16|14)$/.exec(name);
  if (match) candidates.unshift(match[1] + "Regular");
  for (var i = 0; i < candidates.length; i++) {
    var comp = ocDshComponent(candidates[i]);
    if (comp) return h(comp, { className: ocCls("oc-side-icon-svg", className) });
  }
  return ocIcon(fallbackName || "chat", size || 16, ocCls("oc-side-icon-svg", className));
}

// ---------- DSH sidebar geometry (responsive shell) ----------
// The sidebar starts wide, collapses into an icon rail and finally slides
// off-canvas (<=760px). We read the real layout of the workspaces region
// instead of guessing from the viewport so the OpenCode drawer and the
// switcher always agree with what DSH is actually showing.
function ocSidebarRegionEl() {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
  var node = document.querySelector('[data-slot="sidebar.workspaces"]');
  while (node && node !== document.body && node.nodeType === 1) {
    var style = null;
    try { style = window.getComputedStyle(node); } catch (error) { style = null; }
    if (!style || style.display !== "contents") {
      var rect = node.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) return node;
    }
    node = node.parentElement;
  }
  return null;
}
function ocSidebarIsNarrow() {
  var region = ocSidebarRegionEl();
  if (!region) return true;
  var rect = region.getBoundingClientRect();
  return rect.width < 240 || rect.left < -40;
}
function ocSidebarObserve(callback) {
  if (typeof window === "undefined" || typeof callback !== "function") return function () {};
  var last = ocSidebarIsNarrow();
  var raf = 0;
  var stopped = false;
  var region = null;
  var ro = null;
  var timers = [];
  function read() {
    if (stopped) return;
    var next = ocSidebarIsNarrow();
    if (next === last) return;
    last = next;
    try { callback(next); } catch (error) { /* ignore */ }
  }
  function schedule() {
    if (stopped || raf) return;
    raf = requestAnimationFrame(function () { raf = 0; read(); });
  }
  function observeRegion() {
    if (typeof ResizeObserver !== "function") return;
    var found = ocSidebarRegionEl();
    if (!found || found === region) return;
    if (ro) { try { ro.disconnect(); } catch (error) { /* ignore */ } }
    region = found;
    try { ro = new ResizeObserver(schedule); ro.observe(found); } catch (error) { ro = null; }
  }
  observeRegion();
  window.addEventListener("resize", schedule);
  document.addEventListener("click", function () {
    [40, 160, 360, 640].forEach(function (ms) { timers.push(setTimeout(read, ms)); });
  }, true);
  var poll = setInterval(function () { observeRegion(); read(); }, 200);
  return function () {
    stopped = true;
    window.removeEventListener("resize", schedule);
    if (raf) cancelAnimationFrame(raf);
    clearInterval(poll);
    timers.forEach(clearTimeout);
    if (ro) { try { ro.disconnect(); } catch (error) { /* ignore */ } }
  };
}

function OpenCodeSidebarBridge(props) {
  var lang = props && (props.lang === "zh" || props.lang === "en") ? props.lang : ocI18nLang();
  var t = ocMakeT(props, lang);
  var nav = ocNavUseState();
  // The active source is read before the effects so their dependency list
  // sees the current value (var hoisting would otherwise hide it).
  var source = nav.source;

  var hostState = React.useState(null);
  var host = hostState[0];
  var setHost = hostState[1];
  var searchOpenState = React.useState(false);
  var searchOpen = searchOpenState[0];
  var setSearchOpen = searchOpenState[1];
  var searchState = React.useState("");
  var search = searchState[0];
  var setSearch = searchState[1];
  var collapsedState = React.useState({});
  var collapsed = collapsedState[0];
  var setCollapsed = collapsedState[1];
  var menuIdState = React.useState(null);
  var menuId = menuIdState[0];
  var setMenuId = menuIdState[1];
  var renameIdState = React.useState(null);
  var renameId = renameIdState[0];
  var setRenameId = renameIdState[1];
  var renameDraftState = React.useState("");
  var renameDraft = renameDraftState[0];
  var setRenameDraft = renameDraftState[1];
  var confirmIdState = React.useState(null);
  var confirmId = confirmIdState[0];
  var setConfirmId = confirmIdState[1];
  var noticeState = React.useState("");
  var notice = noticeState[0];
  var setNotice = noticeState[1];
  var importBusyState = React.useState(null);
  var importBusyId = importBusyState[0];
  var setImportBusyId = importBusyState[1];
  var searchInputRef = React.useRef(null);
  var renameInputRef = React.useRef(null);
  var menuRef = React.useRef(null);
  var sourceRef = React.useRef(null);
  var sourceBtnDshRef = React.useRef(null);
  var sourceBtnOpenCodeRef = React.useRef(null);
  var dshRowsState = React.useState(function () { return OC_DSH_SESSIONS.rows; });
  var dshRows = dshRowsState[0];
  var setDshRows = dshRowsState[1];
  var indicatorState = React.useState({ left: 0, width: 0, ready: false });
  var indicator = indicatorState[0];
  var setIndicator = indicatorState[1];

  // Native DSH sessions are read from DSH's own client services so the
  // OpenCode source can open (and continue) them without leaving DSH.
  React.useEffect(function () {
    function sync(rows) { setDshRows(rows); }
    var off = ocDshSessionsSubscribe(sync);
    sync(OC_DSH_SESSIONS.rows);
    return off;
  }, []);

  // The blue source indicator slides under the active tab; it is measured so
  // it stays correct while the sidebar (and the window) is resized.
  React.useLayoutEffect(function () {
    function measure() {
      var container = sourceRef.current;
      var active = source === "opencode" ? sourceBtnOpenCodeRef.current : sourceBtnDshRef.current;
      if (!container || !active) return;
      // getBoundingClientRect keeps sub-pixel precision (offsetLeft rounds to an
      // integer and can leave the underline up to 1px off in narrow layouts).
      var containerRect = container.getBoundingClientRect();
      var activeRect = active.getBoundingClientRect();
      var width = activeRect.width;
      var left = activeRect.left - containerRect.left - container.clientLeft;
      setIndicator(function (prev) {
        if (prev.ready && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.width - width) < 0.5) return prev;
        return { left: left, width: width, ready: true };
      });
    }
    measure();
    var container = sourceRef.current;
    var observer = null;
    try {
      if (container && typeof ResizeObserver === "function") {
        observer = new ResizeObserver(function () { measure(); });
        observer.observe(container);
        var activeBtn = source === "opencode" ? sourceBtnOpenCodeRef.current : sourceBtnDshRef.current;
        if (activeBtn) observer.observe(activeBtn);
      }
    } catch (error) { observer = null; }
    if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("resize", measure);
    // Web fonts can settle after first paint; re-measure once they are ready.
    try {
      if (typeof document !== "undefined" && document.fonts && document.fonts.ready && document.fonts.ready.then) {
        document.fonts.ready.then(function () { measure(); }, function () { /* ignore */ });
      }
    } catch (error) { /* ignore */ }
    return function () {
      if (observer) { try { observer.disconnect(); } catch (error) { /* ignore */ } }
      if (typeof window !== "undefined" && window.removeEventListener) window.removeEventListener("resize", measure);
    };
  }, [source, host]);

  // Mount a stable portal host: inside DSH's sidebar workspaces slot wrapper
  // when the sidebar is visible (wide layout), or inside the OpenCode
  // slide-over drawer when DSH has collapsed / hidden its sidebar. The DSH
  // wrapper uses `display: contents`, so the host is a flex sibling of the
  // native WorkspaceBrowser and shares its layout/theme.
  React.useEffect(function () {
    if (!OC_REACT_DOM || typeof document === "undefined") return;
    var active = true;
    var wrapper = null;
    var hostEl = null;
    var surface = "";
    var observer = null;
    var timer = null;
    var stopSide = null;
    function detach() {
      if (wrapper) {
        try { wrapper.removeAttribute("data-oc-source"); } catch (error) { /* ignore */ }
      }
      if (hostEl && hostEl.parentNode) {
        try { hostEl.parentNode.removeChild(hostEl); } catch (error) { /* ignore */ }
      }
      wrapper = null;
      hostEl = null;
      surface = "";
    }
    function target() {
      if (ocSidebarIsNarrow()) {
        var drawerSlot = document.querySelector("[data-oc-drawer-slot]");
        if (drawerSlot) return { parent: drawerSlot, surface: "drawer" };
      }
      var slot = document.querySelector('[data-slot="sidebar.workspaces"]');
      if (slot) return { parent: slot, surface: "sidebar" };
      return null;
    }
    function ensure() {
      if (!active) return;
      var next = target();
      if (!next) return;
      if (next.parent === wrapper && next.surface === surface && hostEl && hostEl.parentNode === next.parent && hostEl.isConnected) return;
      detach();
      wrapper = next.parent;
      surface = next.surface;
      hostEl = document.createElement("div");
      hostEl.className = "oc-sidebar-portal-host";
      hostEl.setAttribute("data-oc-side-host", "1");
      hostEl.setAttribute("data-oc-surface", surface);
      hostEl.setAttribute("data-oc-source", OC_NAV.source);
      wrapper.insertBefore(hostEl, wrapper.firstChild);
      setHost(hostEl);
    }
    ensure();
    try {
      observer = new MutationObserver(function () {
        if (!active) return;
        if (!hostEl || !hostEl.isConnected) { ensure(); return; }
        // The drawer slot appears when the OpenCode panel mounts; adopt it.
        if (hostEl.getAttribute("data-oc-surface") !== "drawer" && document.querySelector("[data-oc-drawer-slot]")) ensure();
      });
      if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    } catch (error) { observer = null; }
    timer = setInterval(ensure, 800);
    stopSide = ocSidebarObserve(function () { ensure(); });
    return function () {
      active = false;
      if (observer) { try { observer.disconnect(); } catch (error) { /* ignore */ } }
      if (timer) clearInterval(timer);
      if (stopSide) { try { stopSide(); } catch (error) { /* ignore */ } }
      detach();
      setHost(null);
    };
  }, []);

  React.useEffect(function () {
    if (!host) return;
    try { host.setAttribute("data-oc-source", nav.source); } catch (error) { /* ignore */ }
    var parent = host.parentNode;
    if (!parent) return;
    // Only the DSH sidebar wrapper reacts to data-oc-source (to hide the
    // native browser). Never leave that attribute on the drawer slot.
    var isDshSidebar = false;
    try { isDshSidebar = parent.getAttribute("data-slot") === "sidebar.workspaces"; } catch (error) { isDshSidebar = false; }
    if (isDshSidebar) {
      try { parent.setAttribute("data-oc-source", nav.source); } catch (error) { /* ignore */ }
    } else if (typeof parent.removeAttribute === "function") {
      try { parent.removeAttribute("data-oc-source"); } catch (error) { /* ignore */ }
    }
  }, [host, nav.source]);

  // The sidebar is always mounted (even when the OpenCode panel is not), so it
  // refreshes the session list itself whenever the opencode source is active.
  React.useEffect(function () {
    if (nav.source !== "opencode") return;
    ocNavRefreshSessions();
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      ocNavRefreshSessions();
    }, 6000);
    return function () { clearInterval(timer); };
  }, [nav.source]);

  React.useEffect(function () {
    if (searchOpen && searchInputRef.current) {
      try { searchInputRef.current.focus(); } catch (error) { /* ignore */ }
    }
  }, [searchOpen]);

  React.useEffect(function () {
    if (renameId && renameInputRef.current) {
      try { renameInputRef.current.focus(); renameInputRef.current.select(); } catch (error) { /* ignore */ }
    }
  }, [renameId]);

  React.useEffect(function () {
    if (!menuId) return;
    function onDocPointer(event) {
      if (menuRef.current && menuRef.current.contains(event.target)) return;
      setMenuId(null);
    }
    function onDocKey(event) {
      if (event.key === "Escape") setMenuId(null);
    }
    try { document.addEventListener("mousedown", onDocPointer, true); } catch (error) { /* ignore */ }
    try { document.addEventListener("keydown", onDocKey, true); } catch (error) { /* ignore */ }
    return function () {
      try { document.removeEventListener("mousedown", onDocPointer, true); } catch (error) { /* ignore */ }
      try { document.removeEventListener("keydown", onDocKey, true); } catch (error) { /* ignore */ }
    };
  }, [menuId]);

  function pickSource(next) {
    if (next === nav.source) return;
    setMenuId(null);
    setConfirmId(null);
    setRenameId(null);
    setNotice("");
    ocNavSetSource(next);
    if (next === "opencode") ocNavRefreshSessions();
  }

  function toggleGroup(key) {
    setCollapsed(function (prev) {
      var next = Object.assign({}, prev);
      next[key] = !next[key];
      return next;
    });
  }

  function beginRename(row) {
    if (!row || !row.id) return;
    setMenuId(null);
    setConfirmId(null);
    setNotice("");
    setRenameId(row.id);
    setRenameDraft(row.title || "");
  }

  function cancelRename() {
    setRenameId(null);
    setRenameDraft("");
  }

  async function commitRename(row) {
    if (!row || !row.id) return;
    var title = String(renameDraft || "").trim();
    if (!title || title === (row.title || "")) { cancelRename(); return; }
    try {
      await ocApiRenameSession(row.id, title);
      ocNavRenameLocal(row.id, title);
      cancelRename();
    } catch (error) {
      setNotice(t("side.renameFailed", { message: ocStringifyError(error) }));
    }
  }

  async function commitDelete(row) {
    if (!row || !row.id) return;
    setConfirmId(null);
    setMenuId(null);
    setNotice("");
    try {
      await ocApiDeleteSession(row.id);
      ocNavDeleteLocal(row.id);
    } catch (error) {
      setNotice(t("side.deleteFailed", { message: ocStringifyError(error) }));
    }
  }

  function ocInteropErrorText(error) {
    var code = error && error.code;
    if (code === "IMPORT_HAS_CONTINUATION" || code === "IMPORT_CONFLICT") return t("side.continueConflict");
    if (code === "DSH_SESSION_NOT_FOUND") return t("side.continueMissing");
    if (code === "DSH_SESSION_EMPTY") return t("side.continueEmpty");
    return ocStringifyError(error);
  }

  function openLinkedDsh(link) {
    if (!link || !link.sessionId) return;
    setMenuId(null);
    setNotice("");
    ocNavSetSource("opencode");
    ocNavRefreshSessions();
    ocNavSelectSession({
      id: link.sessionId,
      title: link.title || t("side.untitled"),
      directory: link.directory || "",
      updated: link.updated || Date.now()
    });
  }

  // Import a DSH conversation into OpenCode once, then open the returned
  // OpenCode session here. The host import is idempotent, so a double click
  // can never create two continuations; the pending guard also disables it.
  async function continueDshInOpenCode(row) {
    if (!row || !row.id || importBusyId || typeof ocApiInteropImport !== "function") return;
    setMenuId(null);
    setNotice("");
    setImportBusyId(row.id);
    try {
      var result = await ocApiInteropImport(row.id, { directory: row.directory });
      var link = result && result.link;
      if (!link && result && result.session && result.session.id) {
        link = {
          dshSessionId: row.id,
          sessionId: result.session.id,
          title: result.session.title || row.title || "",
          directory: result.session.directory || row.directory || "",
          updated: result.session.updated || Date.now()
        };
      }
      if (!link || !link.sessionId) throw new Error("missing link");
      link = Object.assign({ dshSessionId: row.id }, link);
      ocNavRememberLink(link);
      try { await ocNavRefreshSessions(); } catch (error) { /* list refresh is best effort */ }
      try { await ocNavRefreshInteropLinks(); } catch (error) { /* links refresh is best effort */ }
      ocNavSetSource("opencode");
      openLinkedDsh(link);
    } catch (error) {
      setNotice(t("side.continueFailed", { message: ocInteropErrorText(error) }));
    } finally {
      setImportBusyId(null);
    }
  }

  function renderRow(row) {
    var title = row.title || t("side.untitled");
    var isActive = nav.activeId === row.id;
    var isRenaming = renameId === row.id;
    var isConfirm = confirmId === row.id;
    var isMenu = menuId === row.id;
    var stamp = ocRelativeTime(row.updated || row.created, lang, t);
    var rowClass = ocCls("oc-side-row", isActive && "is-selected", (isMenu || isRenaming) && "is-menu-open", row.busy && "is-busy", isConfirm && "is-confirm");
    if (isConfirm) {
      return h("div", { key: row.id, className: rowClass, "data-oc-side-session": row.id, role: "treeitem", "aria-selected": "false" },
        h("span", { className: "oc-side-confirm-text" }, t("side.deleteConfirm")),
        h("span", { className: "oc-side-confirm-actions" },
          h("button", { type: "button", className: "oc-side-mini-btn is-danger", onClick: function (event) { event.stopPropagation(); commitDelete(row); } }, t("side.deleteYes")),
          h("button", { type: "button", className: "oc-side-mini-btn", onClick: function (event) { event.stopPropagation(); setConfirmId(null); } }, t("side.deleteNo"))
        )
      );
    }
    var moreButton = h("button", {
      type: "button",
      className: "oc-side-row-more",
      "aria-label": t("side.rename") + " / " + t("side.delete"),
      "aria-haspopup": "menu",
      "aria-expanded": isMenu ? "true" : "false",
      title: t("side.sessions"),
      onClick: function (event) { if (event) event.stopPropagation(); setConfirmId(null); setMenuId(isMenu ? null : row.id); }
    }, ocSideIcon("IconEllipsisOutline16", "more", 16));
    var MenuComp = ocDshComponent("Menu");
    var menuItems = [
      { id: "rename", label: t("side.rename"), icon: ocSideIcon("IconEditOutline16", "edit", 16) },
      { id: "delete", label: t("side.delete"), icon: ocSideIcon("IconTrashOutline16", "trash", 16), danger: true }
    ];
    var actions = h("span", { className: "oc-side-row-actions", onClick: function (event) { event.stopPropagation(); }, onDoubleClick: function (event) { event.stopPropagation(); } },
      MenuComp
        ? h(MenuComp, {
            open: isMenu,
            anchor: moreButton,
            items: menuItems,
            portal: true,
            closeOnPointerLeave: true,
            onClose: function () { setMenuId(null); },
            onSelect: function (id) {
              setMenuId(null);
              if (id === "rename") beginRename(row);
              else if (id === "delete") setConfirmId(row.id);
            }
          })
        : h(React.Fragment, null,
            moreButton,
            isMenu ? h("div", {
              ref: menuRef,
              className: "oc-side-menu",
              role: "menu",
              onClick: function (event) { event.stopPropagation(); }
            },
              h("button", { type: "button", role: "menuitem", className: "oc-side-menu-item", onClick: function () { beginRename(row); } }, ocSideIcon("IconEditOutline16", "edit", 16), h("span", null, t("side.rename"))),
              h("button", { type: "button", role: "menuitem", className: "oc-side-menu-item is-danger", onClick: function () { setMenuId(null); setConfirmId(row.id); } }, ocSideIcon("IconTrashOutline16", "trash", 16), h("span", null, t("side.delete")))
            ) : null
          )
    );
    return h("div", {
      key: row.id,
      className: rowClass,
      "data-oc-side-session": row.id,
      role: "treeitem",
      "aria-selected": isActive ? "true" : "false",
      title: title,
      onClick: function () { if (!isRenaming) ocNavSelectSession(row); },
      onDoubleClick: function (event) { if (event) event.stopPropagation(); if (!isRenaming) beginRename(row); }
    },
      h("span", { className: "oc-side-row-slot" },
        row.busy ? h("span", { className: "oc-side-row-busy", title: t("side.busy"), "aria-label": t("side.busy") }) : null
      ),
      isRenaming
        ? h("input", {
            ref: renameInputRef,
            className: "oc-side-rename-input",
            value: renameDraft,
            "aria-label": t("side.renamePlaceholder"),
            spellCheck: false,
            autoComplete: "off",
            onClick: function (event) { event.stopPropagation(); },
            onChange: function (event) { setRenameDraft(event.target.value); },
            onKeyDown: function (event) {
              if (event.key === "Enter") { event.preventDefault(); commitRename(row); }
              else if (event.key === "Escape") { event.stopPropagation(); cancelRename(); }
            }
          })
        : h("span", { className: "oc-side-row-title" }, title),
      isRenaming ? null : h("span", { className: "oc-side-row-time" }, stamp),
      isRenaming ? null : actions
    );
  }

  var sessions = Array.isArray(nav.sessions) ? nav.sessions : [];
  var query = String(search || "").trim();
  var total = sessions.length;

  // One group renderer for both sources: DSH-native sessions and OpenCode
  // sessions share the directory grouping and the same DSH-styled rows.
  function renderGroups(items, kind) {
    var out = [];
    var groups = ocSideGroupSessions(items, query);
    for (var gi = 0; gi < groups.length; gi++) {
      var group = groups[gi];
      var isUngrouped = group.key === "__ungrouped__";
      var label = isUngrouped ? t("side.group.ungrouped") : (ocBasename(group.dir) || group.dir || t("side.group.ungrouped"));
      var isCollapsed = !!collapsed[group.key];
      var groupActive = group.rows.some(function (r) { return r && r.id === nav.activeId; });
      out.push(h("div", {
        key: (kind === "dsh" ? "dsh-g:" : "g:") + group.key,
        className: ocCls("oc-side-group", isCollapsed && "is-collapsed"),
        "data-oc-side-group": group.key,
        "data-oc-side-group-source": kind,
        role: "treeitem",
        "aria-expanded": isCollapsed ? "false" : "true",
        title: isUngrouped ? label : group.dir,
        onClick: function () { toggleGroup(group.key); }
      },
        h("span", { className: ocCls("oc-side-group-slot oc-side-folder", groupActive && "is-active") },
          ocSideIcon(isCollapsed ? "IconFolderClose16" : "IconFolderOpen16", "folder", 16)
        ),
        h("span", { className: "oc-side-group-slot oc-side-chevron" },
          ocSideIcon("IconTriangleRightFill14", "chevronRight", 14, ocCls("oc-side-arrow", !isCollapsed && "is-open"))
        ),
        h("span", { className: "oc-side-group-title" }, label)
      ));
      if (!isCollapsed) {
        for (var ri = 0; ri < group.rows.length; ri++) {
          out.push(kind === "dsh" ? renderDshRow(group.rows[ri]) : renderRow(group.rows[ri]));
        }
      }
    }
    return out;
  }

  function renderDshRow(row) {
    var title = row.title || t("side.untitled");
    var stamp = ocRelativeTime(row.updated, lang, t);
    var link = nav.links && nav.links[row.id] ? nav.links[row.id] : null;
    var busy = importBusyId === row.id;
    return h("div", {
      key: row.id,
      className: ocCls("oc-side-row", "is-dsh", link && "is-linked", busy && "is-busy"),
      "data-oc-side-dsh-session": row.id,
      "data-oc-side-linked": link ? link.sessionId : undefined,
      role: "treeitem",
      title: link ? title + " — " + t("side.linkedTitle") : title,
      onClick: function () { if (link) openLinkedDsh(link); else ocDshOpenSession(row.id); }
    },
      h("span", { className: "oc-side-row-slot" },
        row.busy ? h("span", { className: "oc-side-row-busy", title: t("side.busy"), "aria-label": t("side.busy") }) : null
      ),
      h("span", { className: "oc-side-row-title" }, title),
      link
        ? h("span", { className: "oc-side-row-badge is-linked", title: t("side.linkedTitle") }, t("side.badge.linked"))
        : h("span", { className: "oc-side-row-badge" }, t("side.badge.dsh")),
      link ? null : h("span", { className: "oc-side-dsh-actions" },
        h("button", {
          type: "button",
          className: "oc-side-continue-btn",
          "data-oc-side-continue": row.id,
          disabled: busy,
          title: t("side.continueInOpenCode"),
          "aria-label": t("side.continueInOpenCode") + ": " + title,
          onClick: function (event) { if (event) event.stopPropagation(); continueDshInOpenCode(row); }
        }, busy ? h("span", { className: "oc-side-continue-spin", "aria-hidden": "true" }) : null, busy ? t("side.continueBusy") : t("side.continueInOpenCode"))
      ),
      h("span", { className: "oc-side-row-time" }, stamp)
    );
  }

  var switcher = h("div", {
    ref: sourceRef,
    className: ocCls("oc-side-source", indicator.ready && "is-ready"),
    role: "tablist",
    "aria-label": t("side.source.aria"),
    "data-oc-side-source": source
  },
    h("span", {
      className: "oc-side-source-indicator",
      "aria-hidden": "true",
      "data-oc-side-indicator": "1",
      style: {
        transform: "translateX(" + indicator.left + "px)",
        width: indicator.width + "px",
        opacity: indicator.ready ? "1" : "0"
      }
    }),
    h("button", {
      ref: sourceBtnDshRef,
      type: "button", role: "tab", "aria-selected": source === "dsh" ? "true" : "false",
      className: ocCls("oc-side-source-btn", source === "dsh" && "is-active"),
      "data-oc-side-source-btn": "dsh",
      title: t("side.source.dshAria"),
      onClick: function () { pickSource("dsh"); }
    }, t("side.source.dsh")),
    h("button", {
      ref: sourceBtnOpenCodeRef,
      type: "button", role: "tab", "aria-selected": source === "opencode" ? "true" : "false",
      className: ocCls("oc-side-source-btn", source === "opencode" && "is-active"),
      "data-oc-side-source-btn": "opencode",
      title: t("side.source.opencodeAria"),
      onClick: function () { pickSource("opencode"); }
    }, t("side.source.opencode"))
  );

  var listNode = null;
  if (source === "opencode") {
    var rows = [];
    if (!nav.loaded && nav.sessionsLoading) {
      rows.push(h("div", { key: "sk", className: "oc-side-state", "aria-busy": "true" }, t("side.loading")));
    } else if (nav.sessionsError && !total) {
      rows.push(h("div", { key: "err", className: "oc-side-state is-error" },
        h("span", { className: "oc-side-state-text" }, t("chat.refreshFailed", { message: nav.sessionsError })),
        h("button", { type: "button", className: "oc-side-text-btn", onClick: function () { ocNavRefreshSessions(); } }, t("chat.retry"))
      ));
    } else if (!total) {
      rows.push(h("div", { key: "empty", className: "oc-side-state" }, t("side.empty")));
    } else {
      var openCodeGroups = renderGroups(sessions, "opencode");
      for (var og = 0; og < openCodeGroups.length; og++) rows.push(openCodeGroups[og]);
    }
    if (!total && !dshRows.length) {
      rows.push(h("div", { key: "nomatch", className: "oc-side-state" }, t("side.noMatch", { query: query })));
    }
    // Native DSH sessions stay readable and continuable from the same list.
    if (dshRows.length) {
      rows.push(h("div", { key: "dsh-head", className: "oc-side-subhead", role: "presentation" },
        h("span", { className: "oc-side-subhead-label" }, t("side.dshSessions")),
        h("span", { className: "oc-side-subhead-count" }, String(dshRows.length))
      ));
      var dshGroups = renderGroups(dshRows, "dsh");
      for (var dg = 0; dg < dshGroups.length; dg++) rows.push(dshGroups[dg]);
    }

    var head = h("div", { className: ocCls("oc-side-section", searchOpen && "is-search") },
      h("span", { className: "oc-side-section-label" }, t("side.sessions")),
      h("div", { className: "oc-side-search-slot" },
        h("div", { className: ocCls("oc-side-searchbox", searchOpen && "is-open") },
          h("button", {
            type: "button",
            className: "oc-side-icon-btn",
            "aria-label": t("side.search"),
            title: t("side.search"),
            "aria-expanded": searchOpen ? "true" : "false",
            onClick: function () {
              if (searchOpen) { setSearch(""); setSearchOpen(false); }
              else setSearchOpen(true);
            }
          }, ocSideIcon("IconSearchOutline16", "search", 16)),
          searchOpen ? h("input", {
            ref: searchInputRef,
            className: "oc-side-search-input",
            value: search,
            placeholder: t("side.search"),
            "aria-label": t("side.search"),
            spellCheck: false,
            autoComplete: "off",
            onChange: function (event) { setSearch(event.target.value); },
            onKeyDown: function (event) {
              if (event.key === "Escape") { event.stopPropagation(); setSearch(""); setSearchOpen(false); }
            }
          }) : null,
          searchOpen && search
            ? h("button", {
                type: "button",
                className: "oc-side-icon-btn oc-side-search-clear",
                "aria-label": t("side.searchClear"),
                title: t("side.searchClear"),
                onClick: function () { setSearch(""); }
              }, ocSideIcon("IconCloseOutline16", "x", 16))
            : null
        )
      ),
      h("div", { className: "oc-side-section-actions" },
        h("button", {
          type: "button",
          className: "oc-side-icon-btn",
          "aria-label": t("side.new"),
          title: t("side.new"),
          "data-oc-side-new": "1",
          onClick: function () { setNotice(""); ocNavRequestNewChat(); }
        }, ocSideIcon("IconNewChatOutline16", "plus", 16))
      )
    );

    listNode = h("div", { className: "oc-side-opencode", "data-oc-side-list": "1" },
      head,
      notice ? h("div", { className: "oc-side-notice", role: "alert" }, notice) : null,
      h("div", { className: "oc-side-list-area" },
        h("div", { className: "oc-side-list", role: "tree", "aria-label": t("side.sessions") }, rows)
      )
    );
  }

  var content = h("div", { className: "oc-side-root", "data-oc-side-root": "1" }, switcher, listNode);

  if (!OC_REACT_DOM || !host) return null;
  try {
    return OC_REACT_DOM.createPortal(content, host);
  } catch (error) {
    return null;
  }
}

// Registered in DSH's `sidebar.footer.action` slot: always mounted while the
// sidebar exists; renders nothing in the footer itself (the UI is portalled
// into the session region).
ocAddStyles(`
[data-slot="sidebar.workspaces"] > .oc-sidebar-portal-host{display:flex;flex-direction:column;flex:none;min-width:0;min-height:0}
[data-slot="sidebar.workspaces"][data-oc-source="opencode"] > :not(.oc-sidebar-portal-host){display:none!important}
[data-slot="sidebar.workspaces"][data-oc-source="opencode"] > .oc-sidebar-portal-host{flex:1 1 auto;min-height:0}
.oc-side-root{box-sizing:border-box;display:flex;flex-direction:column;flex:none;min-width:0;padding-right:var(--dsh-sidebar-inline-padding,12px);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:normal;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
[data-slot="sidebar.workspaces"][data-oc-source="opencode"] .oc-side-root{flex:1 1 auto;min-height:0}
.oc-sidebar-portal-host{display:flex;flex-direction:column;flex:none;min-width:0;min-height:0}
[data-oc-drawer-slot] > .oc-sidebar-portal-host{flex:1 1 auto;min-height:0;width:100%}
[data-oc-drawer-slot] .oc-side-root{flex:1 1 auto;min-height:0;width:100%;height:100%;padding:2px 12px 8px}
.oc-side-root *,.oc-side-root *:before,.oc-side-root *:after{box-sizing:border-box}
.oc-side-root button,.oc-side-root input{font-family:inherit}
.oc-side-root button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.oc-side-root button:focus:not(:focus-visible){outline:none}
.oc-side-icon-svg{display:block;flex:none}
.oc-side-source{position:relative;display:flex;align-items:center;gap:2px;flex:none;margin:2px 2px 4px;padding:0}
.oc-side-source-btn{position:relative;z-index:1;flex:1 1 0;min-width:0;height:36px;padding:7px 8px;border:0;border-radius:var(--dsw-radius-md,12px);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;font-weight:400;line-height:22px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .15s var(--ds-ease-in-out),color .15s var(--ds-ease-in-out)}
.oc-side-source-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-source-btn.is-active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.oc-side-source-indicator{position:absolute;left:0;bottom:-1px;height:2px;width:0;border-radius:2px;background:var(--dsw-alias-state-business-primary,#4176e6);pointer-events:none;transition:transform .34s cubic-bezier(.22,.8,.24,1),width .34s cubic-bezier(.22,.8,.24,1),opacity .18s var(--ds-ease-in-out);z-index:2;will-change:transform,width}
.oc-side-source:not(.is-ready) .oc-side-source-indicator{transition:none}
.oc-side-subhead{display:flex;align-items:center;gap:6px;height:28px;margin:10px 4px 2px;padding-left:4px;border-top:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.oc-side-subhead-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-side-subhead-count{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums}
.oc-side-row-badge{flex:none;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px;letter-spacing:.02em}
.oc-side-row:hover .oc-side-row-badge{background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-interactive-bg-hover))}
.oc-side-opencode{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0}
.oc-side-section{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex:none;height:36px;margin:2px -4px 4px 0;padding-left:4px;border-radius:var(--dsw-radius-md,12px);color:var(--dsw-alias-label-tertiary);overflow:hidden}
.oc-side-section-label{flex:none;min-width:0;max-width:45%;overflow:hidden;white-space:nowrap;font-size:14px;line-height:20px;transition:max-width .18s var(--ds-ease-in-out),margin-right .18s var(--ds-ease-in-out),opacity .12s var(--ds-ease-in-out),visibility 0s linear}
.oc-side-section.is-search .oc-side-section-label{max-width:0;opacity:0;visibility:hidden;margin-right:-4px;transition-delay:0s,0s,0s,.18s;transform:translate(-4px)}
.oc-side-search-slot{min-width:0;max-width:28px;flex:1;align-items:center;margin-left:auto;padding-left:0;display:flex;transition:max-width .18s var(--ds-ease-in-out),padding-left .18s var(--ds-ease-in-out)}
.oc-side-section.is-search .oc-side-search-slot{max-width:100%;padding-left:0}
.oc-side-searchbox{box-sizing:border-box;border-radius:var(--dsw-radius-sm,8px);cursor:text;width:100%;height:28px;color:var(--dsw-alias-label-secondary);background:transparent;border:none;flex:none;align-items:center;gap:0;margin:0;padding:0;display:flex;overflow:hidden}
.oc-side-section.is-search .oc-side-searchbox{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);width:calc(100% + 4px);height:30px;color:var(--dsw-alias-label-caption);background:transparent;margin-inline:-2px;padding:0 4px 0 0}
.oc-side-icon-btn{border-radius:var(--dsw-radius-sm,8px);cursor:pointer;width:28px;height:28px;color:var(--dsw-alias-label-secondary);background:transparent;border:none;flex:none;justify-content:center;align-items:center;padding:0;display:inline-flex}
.oc-side-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-section.is-search .oc-side-searchbox > .oc-side-icon-btn{width:28px;height:30px}
.oc-side-section.is-search .oc-side-searchbox > .oc-side-icon-btn:hover{background:transparent}
.oc-side-search-input{opacity:0;pointer-events:none;width:0;min-width:0;color:var(--dsw-alias-label-primary);transition:opacity .12s var(--ds-ease-in-out);background:transparent;border:none;outline:none;flex:1;font-size:13px;line-height:18px}
.oc-side-section.is-search .oc-side-search-input{opacity:1;pointer-events:auto;margin-left:-2px}
.oc-side-search-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.oc-side-search-clear{width:24px;height:24px;border-radius:var(--dsw-radius-sm,8px)}
.oc-side-section-actions{display:flex;align-items:center;gap:4px;flex:none}
.oc-side-notice{margin:0 4px 6px;padding:6px 8px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08));color:var(--dsw-alias-state-error-primary,#ec1313);font-size:12px;line-height:17px;word-break:break-word}
.oc-side-list-area{min-height:0;margin-left:-4px;margin-right:calc(-1 * var(--dsh-sidebar-inline-padding,12px));padding-left:4px;flex:1;display:flex;flex-direction:column;overflow:visible}
.oc-side-list{box-sizing:border-box;min-height:0;margin-left:-4px;margin-right:2px;padding:0 5px 16px 4px;scrollbar-gutter:stable;flex:1;overflow-y:auto;overflow-x:hidden}
.oc-side-list::-webkit-scrollbar{width:5px;height:5px}
.oc-side-list::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(0,0,0,.18));border-radius:8px}
.oc-side-list::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2,rgba(0,0,0,.28))}
.oc-side-state{padding:18px 8px;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.oc-side-state.is-error{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-state-text{display:block;margin-bottom:6px;word-break:break-word}
.oc-side-text-btn{padding:0;border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#4176e6);font-size:13px;line-height:20px;cursor:pointer}
.oc-side-text-btn:hover{text-decoration:underline}
.oc-side-group{box-sizing:border-box;display:flex;align-items:center;gap:6px;height:34px;padding:0 8px;border-radius:var(--dsw-radius-md,12px);color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none;min-width:0}
.oc-side-group:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-group-slot{width:16px;height:20px;color:var(--dsw-alias-label-tertiary);flex:none;justify-content:center;align-items:center;display:inline-flex}
.oc-side-group-slot.is-active{color:var(--dsw-alias-state-business-primary)}
.oc-side-folder{display:inline-flex}
.oc-side-chevron{display:none}
.oc-side-group:hover .oc-side-chevron{display:inline-flex}
.oc-side-group:hover .oc-side-folder{display:none}
.oc-side-arrow{transition:transform .15s var(--ds-ease-in-out)}
.oc-side-arrow.is-open{transform:rotate(90deg)}
.oc-side-group-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px}
.oc-side-row{box-sizing:border-box;position:relative;display:flex;align-items:center;height:32px;padding:0 8px;border-radius:var(--dsw-radius-md,12px);color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none;min-width:0;gap:0}
.oc-side-row:hover,.oc-side-row.is-selected,.oc-side-row.is-menu-open{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-row-slot{width:16px;height:20px;color:var(--dsw-alias-label-tertiary);flex:none;justify-content:center;align-items:center;display:inline-flex}
.oc-side-row-busy{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#4176e6);animation:oc-side-pulse 1.4s ease-in-out infinite}
@keyframes oc-side-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.oc-side-row-title{flex:1;min-width:0;margin:0 6px 0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px}
.oc-side-row-time{color:var(--dsw-alias-label-tertiary);flex:none;font-size:10px;line-height:16px;white-space:nowrap}
.oc-side-dsh-actions{flex:none;display:inline-flex;align-items:center;opacity:0;width:0;overflow:hidden;pointer-events:none;transition:opacity .12s ease}
.oc-side-row:hover .oc-side-dsh-actions,.oc-side-row:focus-within .oc-side-dsh-actions,.oc-side-row.is-busy .oc-side-dsh-actions{opacity:1;width:auto;pointer-events:auto}
.oc-side-row:hover .oc-side-row-time,.oc-side-row:focus-within .oc-side-row-time,.oc-side-row.is-busy .oc-side-row-time{display:none}
.oc-side-continue-btn{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 7px;border:0;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-business-primary,#4176e6);font-family:inherit;font-size:11px;line-height:16px;white-space:nowrap;cursor:pointer;flex:none}
.oc-side-continue-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-interactive-bg-hover))}
.oc-side-continue-btn:disabled{cursor:default;opacity:.65}
.oc-side-continue-spin{display:inline-block;width:9px;height:9px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:oc-side-spin .8s linear infinite}
@keyframes oc-side-spin{to{transform:rotate(360deg)}}
.oc-side-row-badge.is-linked{color:var(--dsw-alias-state-business-primary,#4176e6);background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:none){.oc-side-dsh-actions{opacity:1;width:auto;pointer-events:auto}.oc-side-row.is-dsh .oc-side-row-time{display:none}.oc-side-row.is-dsh .oc-side-row-badge{margin-right:4px}}
.oc-side-row-actions{flex:none;align-items:center;gap:15px;display:none}
.oc-side-row:hover .oc-side-row-actions,.oc-side-row.is-menu-open .oc-side-row-actions{display:inline-flex}
.oc-side-row:hover .oc-side-row-time,.oc-side-row.is-menu-open .oc-side-row-time{display:none}
.oc-side-row-more{border-radius:var(--dsw-radius-xs,4px);cursor:pointer;width:16px;height:16px;color:var(--dsw-alias-label-tertiary);background:transparent;border:none;flex:none;justify-content:center;align-items:center;padding:0;display:inline-flex}
.oc-side-row-more:hover{color:var(--dsw-alias-label-secondary)}
.oc-side-rename-input{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-button-elevated-fill);min-width:0;color:inherit;outline:none;padding:0 2px;font-size:14px;line-height:20px;flex:1;height:20px;margin:0 4px}
.oc-side-menu{position:absolute;top:calc(100% - 2px);right:4px;z-index:80;min-width:148px;padding:4px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1,#fff));box-shadow:var(--dsw-elevation-prominent,0 0 0 .5px rgba(0,0,0,.08),0 6px 20px rgba(0,0,0,.12));display:flex;flex-direction:column;gap:1px;cursor:default}
.oc-side-menu-item{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer;text-align:left;white-space:nowrap}
.oc-side-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-menu-item.is-danger,.oc-side-menu-item.is-danger:hover{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-menu-item.is-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08))}
.oc-side-row.is-confirm{cursor:default;justify-content:space-between;gap:6px}
.oc-side-confirm-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.oc-side-confirm-actions{display:inline-flex;align-items:center;gap:4px;flex:none}
.oc-side-mini-btn{height:24px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;cursor:pointer}
.oc-side-mini-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.oc-side-mini-btn.is-danger{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-mini-btn.is-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08))}
@media (prefers-reduced-motion: reduce){
.oc-side-source-indicator{transition:none!important}
.oc-side-source-btn,.oc-side-section-label,.oc-side-search-slot,.oc-side-search-input,.oc-side-arrow{transition:none!important}
.oc-side-row-busy{animation:none!important}
.oc-side-continue-spin{animation:none!important}
}
`);
