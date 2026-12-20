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
  loaded: false,
  phase: "loading",
  activeId: null,
  serverReady: false,
  live: false,
  request: { seq: 0, type: "", row: null },
  command: { seq: 0, type: "", id: "", title: "" },
  listeners: []
};

var OC_NAV_FETCH = { busy: false };

function ocNavSnapshot() {
  return {
    source: OC_NAV.source,
    sessions: OC_NAV.sessions,
    sessionsLoading: OC_NAV.sessionsLoading,
    sessionsError: OC_NAV.sessionsError,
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

function OpenCodeSidebarBridge(props) {
  var lang = props && (props.lang === "zh" || props.lang === "en") ? props.lang : ocI18nLang();
  var t = ocMakeT(props, lang);
  var nav = ocNavUseState();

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
  var searchInputRef = React.useRef(null);
  var renameInputRef = React.useRef(null);
  var menuRef = React.useRef(null);

  // Mount a stable portal host as the first child of DSH's sidebar workspaces
  // slot wrapper. The wrapper uses `display: contents`, so our host is a flex
  // sibling of the native WorkspaceBrowser and shares its layout/theme.
  React.useEffect(function () {
    if (!OC_REACT_DOM || typeof document === "undefined") return;
    var active = true;
    var wrapper = null;
    var hostEl = null;
    var observer = null;
    var timer = null;
    function detach() {
      if (wrapper) {
        try { wrapper.removeAttribute("data-oc-source"); } catch (error) { /* ignore */ }
      }
      if (hostEl && hostEl.parentNode) {
        try { hostEl.parentNode.removeChild(hostEl); } catch (error) { /* ignore */ }
      }
      wrapper = null;
      hostEl = null;
    }
    function ensure() {
      if (!active) return;
      var found = document.querySelector('[data-slot="sidebar.workspaces"]');
      if (!found) return;
      if (found === wrapper && hostEl && hostEl.parentNode === found) return;
      detach();
      wrapper = found;
      hostEl = document.createElement("div");
      hostEl.className = "oc-sidebar-portal-host";
      hostEl.setAttribute("data-oc-side-host", "1");
      hostEl.setAttribute("data-oc-source", OC_NAV.source);
      wrapper.insertBefore(hostEl, wrapper.firstChild);
      setHost(hostEl);
    }
    ensure();
    try {
      observer = new MutationObserver(function () {
        if (!hostEl || !hostEl.isConnected) ensure();
      });
      if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    } catch (error) { observer = null; }
    timer = setInterval(function () {
      if (!hostEl || !hostEl.isConnected) ensure();
    }, 800);
    return function () {
      active = false;
      if (observer) { try { observer.disconnect(); } catch (error) { /* ignore */ } }
      if (timer) clearInterval(timer);
      detach();
      setHost(null);
    };
  }, []);

  React.useEffect(function () {
    if (!host) return;
    try { host.setAttribute("data-oc-source", nav.source); } catch (error) { /* ignore */ }
    if (host.parentNode) {
      try { host.parentNode.setAttribute("data-oc-source", nav.source); } catch (error) { /* ignore */ }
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

  function renderRow(row, depth) {
    var title = row.title || t("side.untitled");
    var isActive = nav.activeId === row.id;
    var isRenaming = renameId === row.id;
    var isConfirm = confirmId === row.id;
    var isMenu = menuId === row.id;
    var stamp = ocRelativeTime(row.updated || row.created, lang, t);
    var rowClass = ocCls("oc-side-row", isActive && "is-selected", (isMenu || isRenaming) && "is-menu-open", row.busy && "is-busy", isConfirm && "is-confirm");
    if (isConfirm) {
      return h("div", { key: row.id, className: rowClass, style: { "--dsh-workspace-indent": (depth * 12) + "px" }, "data-oc-side-session": row.id, role: "treeitem", "aria-selected": "false" },
        h("span", { className: "oc-side-confirm-text" }, t("side.deleteConfirm")),
        h("span", { className: "oc-side-confirm-actions" },
          h("button", { type: "button", className: "oc-side-mini-btn is-danger", onClick: function (event) { event.stopPropagation(); commitDelete(row); } }, t("side.deleteYes")),
          h("button", { type: "button", className: "oc-side-mini-btn", onClick: function (event) { event.stopPropagation(); setConfirmId(null); } }, t("side.deleteNo"))
        )
      );
    }
    return h("div", {
      key: row.id,
      className: rowClass,
      style: { "--dsh-workspace-indent": (depth * 12) + "px" },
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
      isRenaming ? null : h("span", { className: "oc-side-row-actions", onClick: function (event) { event.stopPropagation(); }, onDoubleClick: function (event) { event.stopPropagation(); } },
        h("button", {
          type: "button",
          className: "oc-side-icon-btn oc-side-row-more",
          "aria-label": t("side.rename") + " / " + t("side.delete"),
          "aria-haspopup": "menu",
          "aria-expanded": isMenu ? "true" : "false",
          title: t("side.sessions"),
          onClick: function (event) { if (event) event.stopPropagation(); setConfirmId(null); setMenuId(isMenu ? null : row.id); }
        }, ocIcon("more", 16))
      ),
      isMenu ? h("div", {
        ref: menuRef,
        className: "oc-side-menu",
        role: "menu",
        onClick: function (event) { event.stopPropagation(); }
      },
        h("button", {
          type: "button", role: "menuitem", className: "oc-side-menu-item",
          onClick: function () { beginRename(row); }
        }, ocIcon("edit", 14), h("span", null, t("side.rename"))),
        h("button", {
          type: "button", role: "menuitem", className: "oc-side-menu-item is-danger",
          onClick: function () { setMenuId(null); setConfirmId(row.id); }
        }, ocIcon("trash", 14), h("span", null, t("side.delete")))
      ) : null
    );
  }

  var source = nav.source;
  var sessions = Array.isArray(nav.sessions) ? nav.sessions : [];
  var groups = source === "opencode" ? ocSideGroupSessions(sessions, search) : [];
  var query = String(search || "").trim();
  var total = sessions.length;

  var switcher = h("div", { className: "oc-side-source", role: "tablist", "aria-label": t("side.source.aria"), "data-oc-side-source": source },
    h("button", {
      type: "button", role: "tab", "aria-selected": source === "dsh" ? "true" : "false",
      className: ocCls("oc-side-source-btn", source === "dsh" && "is-active"),
      "data-oc-side-source-btn": "dsh",
      title: t("side.source.dshAria"),
      onClick: function () { pickSource("dsh"); }
    }, t("side.source.dsh")),
    h("button", {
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
    } else if (!groups.length) {
      rows.push(h("div", { key: "nomatch", className: "oc-side-state" }, t("side.noMatch", { query: query })));
    } else {
      for (var gi = 0; gi < groups.length; gi++) {
        var group = groups[gi];
        var isUngrouped = group.key === "__ungrouped__";
        var label = isUngrouped ? t("side.group.ungrouped") : (ocBasename(group.dir) || group.dir || t("side.group.ungrouped"));
        var isCollapsed = !!collapsed[group.key];
        rows.push(h("div", {
          key: "g:" + group.key,
          className: ocCls("oc-side-group", isCollapsed && "is-collapsed"),
          "data-oc-side-group": group.key,
          role: "treeitem",
          "aria-expanded": isCollapsed ? "false" : "true",
          title: isUngrouped ? label : group.dir,
          onClick: function () { toggleGroup(group.key); }
        },
          h("span", { className: ocCls("oc-side-group-chevron", !isCollapsed && "is-open") }, ocIcon("chevronRight", 14)),
          h("span", { className: "oc-side-group-icon" }, ocIcon("folder", 16)),
          h("span", { className: "oc-side-group-title" }, label)
        ));
        if (!isCollapsed) {
          for (var ri = 0; ri < group.rows.length; ri++) rows.push(renderRow(group.rows[ri], 1));
        }
      }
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
          }, ocIcon("search", 16)),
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
              }, ocIcon("x", 14))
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
        }, ocIcon("plus", 16))
      )
    );

    listNode = h("div", { className: "oc-side-opencode", "data-oc-side-list": "1" },
      head,
      notice ? h("div", { className: "oc-side-notice", role: "alert" }, notice) : null,
      h("div", { className: "oc-side-list", role: "tree", "aria-label": t("side.sessions") }, rows)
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
.oc-side-root{box-sizing:border-box;display:flex;flex-direction:column;flex:none;min-width:0;padding-right:var(--dsh-sidebar-inline-padding,12px);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:20px;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
[data-slot="sidebar.workspaces"][data-oc-source="opencode"] .oc-side-root{flex:1 1 auto;min-height:0}
.oc-side-root *,.oc-side-root *:before,.oc-side-root *:after{box-sizing:border-box}
.oc-side-root button,.oc-side-root input{font-family:inherit}
.oc-side-root button:focus-visible,.oc-side-root input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.oc-side-root button:focus:not(:focus-visible){outline:none}
.oc-side-source{display:flex;align-items:center;gap:2px;flex:none;margin:2px 0 8px;padding:2px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-source-btn{flex:1 1 0;min-width:0;height:28px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;font-weight:400;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .15s var(--ds-ease-in-out),color .15s var(--ds-ease-in-out)}
.oc-side-source-btn:hover{color:var(--dsw-alias-label-secondary)}
.oc-side-source-btn.is-active{background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:0 0 0 .5px var(--dsw-alias-border-l2),0 1px 2px rgba(0,0,0,.04)}
.oc-side-opencode{display:flex;flex-direction:column;flex:1 1 auto;min-height:0}
.oc-side-section{display:flex;align-items:center;gap:4px;height:36px;flex:none;margin:2px 0 4px;padding-left:4px;color:var(--dsw-alias-label-tertiary);overflow:hidden}
.oc-side-section-label{flex:none;min-width:0;max-width:45%;overflow:hidden;white-space:nowrap;font-size:14px;line-height:20px;transition:max-width .18s var(--ds-ease-in-out),margin-right .18s var(--ds-ease-in-out),opacity .12s var(--ds-ease-in-out)}
.oc-side-section.is-search .oc-side-section-label{max-width:0;opacity:0;margin-right:-4px;visibility:hidden}
.oc-side-search-slot{box-sizing:border-box;display:flex;align-items:center;justify-content:flex-end;flex:1 1 auto;min-width:0;margin-left:auto}
.oc-side-section.is-search .oc-side-search-slot{justify-content:flex-start;padding-left:0}
.oc-side-searchbox{display:flex;align-items:center;width:100%;max-width:28px;height:28px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);overflow:hidden;transition:max-width .18s var(--ds-ease-in-out),border-color .18s var(--ds-ease-in-out),background-color .18s var(--ds-ease-in-out)}
.oc-side-section.is-search .oc-side-searchbox{max-width:100%;height:30px;margin-inline:-2px;padding-right:4px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-button-elevated-fill,transparent);color:var(--dsw-alias-label-caption)}
.oc-side-icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.oc-side-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.oc-side-section.is-search .oc-side-searchbox > .oc-side-icon-btn:hover{background:transparent}
.oc-side-search-input{flex:1 1 auto;min-width:0;height:100%;padding:0 2px;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px}
.oc-side-search-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.oc-side-search-clear{width:24px;height:24px;border-radius:var(--dsw-radius-sm)}
.oc-side-section-actions{display:flex;align-items:center;gap:4px;flex:none}
.oc-side-notice{margin:0 4px 6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08));color:var(--dsw-alias-state-error-primary,#ec1313);font-size:12px;line-height:17px;word-break:break-word}
.oc-side-list{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;margin-left:-4px;padding:0 2px 16px 4px;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2,rgba(0,0,0,.18)) transparent}
.oc-side-list::-webkit-scrollbar{width:5px;height:5px}
.oc-side-list::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(0,0,0,.18));border-radius:8px}
.oc-side-list::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2,rgba(0,0,0,.28))}
.oc-side-state{padding:18px 8px;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.oc-side-state.is-error{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-state-text{display:block;margin-bottom:6px;word-break:break-word}
.oc-side-text-btn{padding:0;border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#4176e6);font-size:13px;line-height:20px;cursor:pointer}
.oc-side-text-btn:hover{text-decoration:underline}
.oc-side-group{display:flex;align-items:center;gap:4px;height:34px;padding:0 8px;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none;min-width:0}
.oc-side-group:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-group-chevron{display:inline-flex;align-items:center;justify-content:center;flex:none;width:12px;height:20px;color:var(--dsw-alias-label-tertiary);transition:transform .15s var(--ds-ease-in-out)}
.oc-side-group-chevron.is-open{transform:rotate(90deg)}
.oc-side-group-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:20px;color:var(--dsw-alias-label-tertiary)}
.oc-side-group-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px}
.oc-side-row{position:relative;display:flex;align-items:center;height:32px;padding:0 8px;padding-inline-start:calc(8px + var(--dsh-workspace-indent,0px));border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none;min-width:0}
.oc-side-row:hover,.oc-side-row.is-selected,.oc-side-row.is-menu-open{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-row-slot{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:20px;color:var(--dsw-alias-label-tertiary)}
.oc-side-row-busy{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#4176e6);animation:oc-side-pulse 1.4s ease-in-out infinite}
@keyframes oc-side-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.oc-side-row-title{flex:1 1 auto;min-width:0;margin:0 6px 0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px}
.oc-side-row-time{flex:none;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px;white-space:nowrap}
.oc-side-row-actions{display:none;flex:none;align-items:center;gap:1px}
.oc-side-row:hover .oc-side-row-actions,.oc-side-row.is-menu-open .oc-side-row-actions{display:inline-flex}
.oc-side-row:hover .oc-side-row-time,.oc-side-row.is-menu-open .oc-side-row-time{display:none}
.oc-side-row-more{width:22px;height:22px;border-radius:var(--dsw-radius-sm)}
.oc-side-rename-input{flex:1 1 auto;min-width:0;height:20px;margin:0 4px;padding:0 2px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-1,#fff));color:inherit;outline:none;font-size:14px;line-height:20px}
.oc-side-menu{position:absolute;top:calc(100% - 2px);right:4px;z-index:80;min-width:148px;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1,#fff));box-shadow:var(--dsw-elevation-prominent,0 0 0 .5px rgba(0,0,0,.08),0 6px 20px rgba(0,0,0,.12));display:flex;flex-direction:column;gap:1px;cursor:default}
.oc-side-menu-item{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer;text-align:left;white-space:nowrap}
.oc-side-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.oc-side-menu-item.is-danger,.oc-side-menu-item.is-danger:hover{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-menu-item.is-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08))}
.oc-side-row.is-confirm{cursor:default;padding-inline-start:8px;justify-content:space-between;gap:6px}
.oc-side-confirm-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.oc-side-confirm-actions{display:inline-flex;align-items:center;gap:4px;flex:none}
.oc-side-mini-btn{height:24px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;cursor:pointer}
.oc-side-mini-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.oc-side-mini-btn.is-danger{color:var(--dsw-alias-state-error-primary,#ec1313)}
.oc-side-mini-btn.is-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08))}
`);
