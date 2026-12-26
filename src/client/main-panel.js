// opencode main panel (source: src/client/main-panel.js)
// Full-height chat client rendered into the DSH "main" slot (key "opencode").

// ---------- small top-level helpers (unique names) ----------

function ocNormDir(value) {
  var text = String(value === null || value === undefined ? "" : value).trim();
  text = text.split("/").join("\\");
  while (text.length > 1 && text.charAt(text.length - 1) === "\\") text = text.slice(0, -1);
  return text.toLowerCase();
}

function ocSameDir(a, b) {
  var x = ocNormDir(a);
  return !!x && x === ocNormDir(b);
}

function ocSameModelRef(a, b) {
  if (!a || !b) return false;
  var ap = String(a.providerID || "");
  var bp = String(b.providerID || "");
  if (ap !== bp) return false;
  var aid = String(a.id || a.modelID || "");
  var bid = String(b.id || b.modelID || "");
  if (!aid || !bid) return false;
  return aid === bid || (ap + "/" + aid) === bid || (bp + "/" + bid) === aid;
}

function ocDelay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function ocIsNarrow() {
  try { return typeof window !== "undefined" && window.innerWidth <= 760; } catch (error) { return false; }
}

function ocStatusRow(label, value) {
  return h("div", { className: "oc-status-row" },
    h("span", { className: "oc-status-k" }, label),
    h("span", { className: "oc-status-v" }, value)
  );
}

function ocReconcileOptimistic(list, optimistic) {
  if (!optimistic || !optimistic.length) return list;
  var remaining = [];
  for (var i = 0; i < optimistic.length; i++) {
    var opt = optimistic[i];
    if (!opt) continue;
    var matched = false;
    var optTime = ocToMs(opt.time && opt.time.created);
    for (var j = 0; j < list.length; j++) {
      var m = list[j];
      if (m && m.type === "user" && typeof m.text === "string" && m.text === opt.text && ocToMs(m.time && m.time.created) >= optTime - 8000) {
        matched = true;
        break;
      }
    }
    if (!matched && Date.now() - optTime < 12000) remaining.push(opt);
  }
  return remaining.concat(list);
}

// ---------- MainPanel ----------

function MainPanel(props) {
  var lang = props && (props.lang === "zh" || props.lang === "en") ? props.lang : ocI18nLang();
  var t = ocMakeT(props, lang);

  // ----- state -----
  var phaseState = React.useState("loading"); var phase = phaseState[0]; var setPhase = phaseState[1];
  var bootErrorState = React.useState(""); var bootError = bootErrorState[0]; var setBootError = bootErrorState[1];
  var serverState = React.useState(null); var server = serverState[0]; var setServer = serverState[1];
  var settingsState = React.useState(null); var settings = settingsState[0]; var setSettings = settingsState[1];
  var modelsState = React.useState([]); var models = modelsState[0]; var setModels = modelsState[1];
  var sessionsState = React.useState([]); var sessions = sessionsState[0]; var setSessions = sessionsState[1];
  var viewState = React.useState("chat"); var view = viewState[0]; var setView = viewState[1];
  var liveState = React.useState(false); var live = liveState[0]; var setLive = liveState[1];
  var modelListOpenState = React.useState(true); var modelListOpen = modelListOpenState[0]; var setModelListOpen = modelListOpenState[1];
  var modelSearchState = React.useState(""); var modelSearch = modelSearchState[0]; var setModelSearch = modelSearchState[1];
  var keysState = React.useState(null); var keys = keysState[0]; var setKeys = keysState[1];
  var hostDirState = React.useState(""); var hostDir = hostDirState[0]; var setHostDir = hostDirState[1];
  var keysLoadingState = React.useState(false); var keysLoading = keysLoadingState[0]; var setKeysLoading = keysLoadingState[1];
  var keysErrorState = React.useState(""); var keysError = keysErrorState[0]; var setKeysError = keysErrorState[1];
  var keysBusyState = React.useState(""); var keysBusy = keysBusyState[0]; var setKeysBusy = keysBusyState[1];
  var activeIdState = React.useState(null); var activeId = activeIdState[0]; var setActiveId = activeIdState[1];
  var activeRowState = React.useState(null); var activeRow = activeRowState[0]; var setActiveRow = activeRowState[1];
  var messagesState = React.useState([]); var messages = messagesState[0]; var setMessages = messagesState[1];
  var busyState = React.useState(false); var busy = busyState[0]; var setBusy = busyState[1];
  var waitingState = React.useState(false); var waiting = waitingState[0]; var setWaiting = waitingState[1];
  var loadingMsgsState = React.useState(false); var loadingMsgs = loadingMsgsState[0]; var setLoadingMsgs = loadingMsgsState[1];
  var msgErrorState = React.useState(""); var msgError = msgErrorState[0]; var setMsgError = msgErrorState[1];
  var sessionsLoadingState = React.useState(false); var sessionsLoading = sessionsLoadingState[0]; var setSessionsLoading = sessionsLoadingState[1];
  var sessionsErrorState = React.useState(""); var sessionsError = sessionsErrorState[0]; var setSessionsError = sessionsErrorState[1];
  var dshCwdState = React.useState(function () { return ocCwdGet() || ""; }); var dshCwd = dshCwdState[0]; var setDshCwd = dshCwdState[1];
  var dirModeState = React.useState("auto"); var dirMode = dirModeState[0]; var setDirMode = dirModeState[1];
  var manualDirState = React.useState(""); var manualDir = manualDirState[0]; var setManualDir = manualDirState[1];
  var recentsState = React.useState(function () {
    var stored = ocReadStore(OC_STORE_RECENTS, []);
    return Array.isArray(stored) ? stored.filter(function (item) { return typeof item === "string" && item; }).slice(0, 8) : [];
  });
  var recents = recentsState[0]; var setRecents = recentsState[1];
  var draftState = React.useState(""); var draft = draftState[0]; var setDraft = draftState[1];
  var sendingState = React.useState(false); var sending = sendingState[0]; var setSending = sendingState[1];
  var stoppingState = React.useState(false); var stopping = stoppingState[0]; var setStopping = stoppingState[1];
  var nav = ocNavUseState();
  var popoverState = React.useState(null); var popover = popoverState[0]; var setPopover = popoverState[1];
  var toastState = React.useState(null); var toast = toastState[0]; var setToast = toastState[1];
  var restartingState = React.useState(false); var restarting = restartingState[0]; var setRestarting = restartingState[1];
  var refreshingState = React.useState(false); var refreshing = refreshingState[0]; var setRefreshing = refreshingState[1];
  var dirDraftState = React.useState(""); var dirDraft = dirDraftState[0]; var setDirDraft = dirDraftState[1];
  var dirErrorState = React.useState(""); var dirError = dirErrorState[0]; var setDirError = dirErrorState[1];
  var jumpState = React.useState(false); var jump = jumpState[0]; var setJump = jumpState[1];
  var sidebarNarrowState = React.useState(function () { return typeof ocSidebarIsNarrow === "function" ? ocSidebarIsNarrow() : false; });
  var sidebarNarrow = sidebarNarrowState[0]; var setSidebarNarrow = sidebarNarrowState[1];
  var drawerOpenState = React.useState(false); var drawerOpen = drawerOpenState[0]; var setDrawerOpen = drawerOpenState[1];

  // ----- refs -----
  var mountedRef = React.useRef(true);
  var latestRef = React.useRef({});
  var activeIdRef = React.useRef(null);
  var activeRowRef = React.useRef(null);
  var waitingRef = React.useRef(false);
  var busyRef = React.useRef(false);
  var promptAtRef = React.useRef(0);
  var seenBusyRef = React.useRef(false);
  var msgTokenRef = React.useRef(0);
  var bootTokenRef = React.useRef(0);
  var dirModeRef = React.useRef("auto");
  var manualDirRef = React.useRef("");
  var dshCwdRef = React.useRef("");
  var settingsRef = React.useRef(null);
  var serverRef = React.useRef(null);
  var serverReadyRef = React.useRef(false);
  var phaseRef = React.useRef("loading");
  var liveMsgTimerRef = React.useRef(null);
  var liveSessionsTimerRef = React.useRef(null);
  var messagesRef = React.useRef([]);
  var sessionsRef = React.useRef([]);
  var recentsRef = React.useRef([]);
  var draftRef = React.useRef("");
  var followRef = React.useRef(true);
  var isWorkingRef = React.useRef(false);
  var sendingRef = React.useRef(false);
  var stoppingRef = React.useRef(false);
  var creatingRef = React.useRef(false);
  var refreshingRef = React.useRef(false);
  var restartingRef = React.useRef(false);
  var keysOpRef = React.useRef("");
  var sessionsBusyRef = React.useRef(false);
  var statusBusyRef = React.useRef(false);
  var lastDshCwdRef = React.useRef(null);
  var textareaRef = React.useRef(null);
  var listRef = React.useRef(null);
  var dirInputRef = React.useRef(null);
  var statusAnchorRef = React.useRef(null);
  var dirAnchorRef = React.useRef(null);
  var modelAnchorRef = React.useRef(null);
  var keysAnchorRef = React.useRef(null);
  var handledRequestRef = React.useRef(0);
  var handledCommandRef = React.useRef(0);
  var rootRef = React.useRef(null);
  var composerWrapRef = React.useRef(null);
  var drawerRef = React.useRef(null);
  var drawerTriggerRef = React.useRef(null);

  // ----- derived -----
  var serverStateKey = server && server.state ? String(server.state) : (phase === "loading" ? "starting" : "stopped");
  if (["starting", "ready", "error", "stopped"].indexOf(serverStateKey) < 0) serverStateKey = "stopped";
  var serverReady = serverStateKey === "ready";
  var isWorking = waiting || busy;

  function computeDir() {
    if (dirModeRef.current === "manual" && ocIsAbsolutePath(manualDirRef.current)) return manualDirRef.current;
    if (dshCwdRef.current) return dshCwdRef.current;
    var s = settingsRef.current;
    if (s && typeof s.defaultDirectory === "string" && s.defaultDirectory) return s.defaultDirectory;
    return "";
  }

  function currentDirValue() {
    if (dirMode === "manual" && ocIsAbsolutePath(manualDir)) return manualDir;
    if (dshCwd) return dshCwd;
    if (settings && typeof settings.defaultDirectory === "string" && settings.defaultDirectory) return settings.defaultDirectory;
    return "";
  }

  var currentDir = currentDirValue();
  var displayDir = currentDir || hostDir || "";
  // Only an open session carries a model. New chats send no model at all so
  // OpenCode applies whatever model the user has configured there.
  var selectedModel = activeRow && activeRow.model ? activeRow.model : null;
  var selectedModelLabel = selectedModel ? ocModelLabel(selectedModel, models) : t("model.none");
  var selectedVariantLabel = selectedModel && selectedModel.variant ? ocVariantLabel(selectedModel.variant, t) : "";
  var selectedModelFullLabel = selectedModel ? ocModelFullLabel(selectedModel, models) + (selectedVariantLabel ? " · " + selectedVariantLabel : "") : t("model.none");

  // keep refs in sync with the latest render
  activeIdRef.current = activeId;
  activeRowRef.current = activeRow;
  waitingRef.current = waiting;
  busyRef.current = busy;
  dirModeRef.current = dirMode;
  manualDirRef.current = manualDir;
  dshCwdRef.current = dshCwd;
  settingsRef.current = settings;
  serverRef.current = server;
  serverReadyRef.current = serverReady;
  phaseRef.current = phase;
  sessionsRef.current = sessions;
  recentsRef.current = recents;
  draftRef.current = draft;
  isWorkingRef.current = isWorking;

  // ----- helper functions -----
  function setMessageList(list) {
    messagesRef.current = list;
    setMessages(list);
  }

  function showToast(kind, text) {
    if (mountedRef.current) setToast({ kind: kind, text: text });
  }

  function focusComposer() {
    var el = textareaRef.current;
    if (el && typeof el.focus === "function") { try { el.focus(); } catch (error) { /* ignore */ } }
  }

  function closePopover() {
    setPopover(null);
  }

  function pushRecent(dir) {
    if (!dir || !ocIsAbsolutePath(dir)) return;
    var prev = recentsRef.current || [];
    var next = [dir];
    for (var i = 0; i < prev.length; i++) {
      if (prev[i] && ocIsAbsolutePath(prev[i]) && !ocSameDir(prev[i], dir)) next.push(prev[i]);
    }
    next = next.slice(0, 8);
    recentsRef.current = next;
    setRecents(next);
    ocWriteStore(OC_STORE_RECENTS, next);
  }

  function applyBootData(data) {
    if (!data || typeof data !== "object") return;
    if (data.server && typeof data.server === "object") setServer(data.server);
    if (data.settings && typeof data.settings === "object") setSettings(data.settings);
    if (Array.isArray(data.models)) setModels(data.models);
    if (Array.isArray(data.sessions)) {
      setSessions(data.sessions);
      if (activeIdRef.current) {
        var found = null;
        for (var i = 0; i < data.sessions.length; i++) {
          if (data.sessions[i] && data.sessions[i].id === activeIdRef.current) { found = data.sessions[i]; break; }
        }
        if (found) setActiveRow(found);
      }
    }
    if (data.keys && typeof data.keys === "object") setKeys(data.keys);
    if (typeof data.directory === "string") setHostDir(data.directory);
  }

  // ----- boot / refresh -----
  async function softBoot() {
    var token = ++bootTokenRef.current;
    var dir = computeDir();
    var data = await ocApiBootstrap(dir || undefined);
    if (!mountedRef.current || token !== bootTokenRef.current) return null;
    applyBootData(data);
    if (phaseRef.current !== "ready") setPhase("ready");
    return data;
  }

  async function initialBoot() {
    setPhase("loading");
    setBootError("");
    try {
      var data = await ocApiBootstrap(computeDir() || undefined);
      if (!mountedRef.current) return;
      applyBootData(data);
      setPhase("ready");
    } catch (error) {
      if (!mountedRef.current) return;
      setBootError(ocStringifyError(error));
      setPhase("error");
    }
  }

  async function refreshAll(silent) {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    if (mountedRef.current) setRefreshing(true);
    try {
      if (phaseRef.current === "ready") {
        await softBoot();
        if (activeIdRef.current) refreshMessages(activeIdRef.current, { silent: true });
      } else {
        await initialBoot();
      }
    } catch (error) {
      if (mountedRef.current) showToast("error", t("chat.refreshFailed", { message: ocStringifyError(error) }));
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function refreshSessions() {
    if (sessionsBusyRef.current) return;
    sessionsBusyRef.current = true;
    if (mountedRef.current && !sessionsRef.current.length && phaseRef.current === "ready") setSessionsLoading(true);
    try {
      var dir = computeDir();
      var data = await ocApiListSessions(dir || undefined, { all: true });
      if (!mountedRef.current) return;
      var list = data && Array.isArray(data.sessions) ? data.sessions : [];
      sessionsRef.current = list;
      setSessions(list);
      setSessionsError("");
      if (activeIdRef.current && !waitingRef.current && !busyRef.current) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === activeIdRef.current) { setActiveRow(list[i]); break; }
        }
      }
    } catch (error) {
      if (mountedRef.current) setSessionsError(ocStringifyError(error));
    } finally {
      sessionsBusyRef.current = false;
      if (mountedRef.current) setSessionsLoading(false);
    }
  }

  async function refreshMessages(sid, opts) {
    var id = sid || activeIdRef.current;
    if (!id) return;
    var silent = !!(opts && opts.silent);
    if (!silent && !messagesRef.current.length) setLoadingMsgs(true);
    var myToken = ++msgTokenRef.current;
    try {
      var data = await ocApiMessages(id);
      if (!mountedRef.current || myToken !== msgTokenRef.current || activeIdRef.current !== id) return;
      var rawList = data && Array.isArray(data.messages) ? data.messages : [];
      var list = [];
      for (var i = 0; i < rawList.length; i++) {
        var norm = ocNormalizeMessage(rawList[i]);
        if (norm) list.push(norm);
      }
      var optimistic = [];
      var prev = messagesRef.current || [];
      for (var j = 0; j < prev.length; j++) if (prev[j] && prev[j].__optimistic) optimistic.push(prev[j]);
      var merged = ocReconcileOptimistic(list, optimistic);
      setMessageList(merged);
      setMsgError("");
      var srvBusy = !!(data && data.busy);
      busyRef.current = srvBusy;
      setBusy(srvBusy);
      if (srvBusy) seenBusyRef.current = true;
      if (waitingRef.current && !srvBusy) {
        var promptAt = promptAtRef.current || 0;
        var idleAfter = false;
        for (var k = 0; k < list.length; k++) {
          if (list[k] && list[k].type === "idle" && ocToMs(list[k].time && list[k].time.created) >= promptAt - 1500) { idleAfter = true; break; }
        }
        var elapsed = Date.now() - promptAt;
        if (seenBusyRef.current || idleAfter || elapsed > 2500) {
          waitingRef.current = false;
          setWaiting(false);
          promptAtRef.current = 0;
          seenBusyRef.current = false;
          refreshSessions();
        }
      }
    } catch (error) {
      if (!mountedRef.current || myToken !== msgTokenRef.current || activeIdRef.current !== id) return;
      setMsgError(ocStringifyError(error));
    } finally {
      if (mountedRef.current && myToken === msgTokenRef.current) setLoadingMsgs(false);
    }
  }

  async function pollStatus() {
    if (statusBusyRef.current) return;
    statusBusyRef.current = true;
    try {
      var data = await ocApiStatus();
      if (!mountedRef.current) return;
      var nextServer = data && data.server ? data.server : null;
      var prev = serverRef.current;
      if (nextServer) setServer(nextServer);
      if (data && data.settings) setSettings(data.settings);
      if (data && typeof data.directory === "string" && data.directory) setHostDir(data.directory);
      var changed = !prev || !nextServer || prev.state !== nextServer.state || prev.port !== nextServer.port || prev.error !== nextServer.error;
      if (nextServer && nextServer.state !== "starting" && (changed || phaseRef.current !== "ready")) {
        softBoot().catch(function () { /* next poll retries */ });
      }
    } catch (error) {
      /* server may still be starting; keep polling */
    } finally {
      statusBusyRef.current = false;
    }
  }

  async function restartServer() {
    if (restartingRef.current) return;
    restartingRef.current = true;
    if (mountedRef.current) setRestarting(true);
    try {
      await ocApiRestartServer();
      var attempts = 0;
      var lastData = null;
      while (mountedRef.current && attempts < 25) {
        await ocDelay(700);
        if (!mountedRef.current) break;
        try {
          var data = await ocApiBootstrap(computeDir() || undefined);
          lastData = data;
          if (data && data.server && data.server.state && data.server.state !== "starting") break;
        } catch (error) { /* keep polling */ }
        attempts++;
      }
      if (!mountedRef.current) return;
      if (lastData) {
        applyBootData(lastData);
        if (phaseRef.current !== "ready") setPhase("ready");
        var st = lastData.server && lastData.server.state;
        if (st === "ready") showToast("ok", t("settings.restarted"));
        else if (st === "error") showToast("error", t("settings.restartFailed", { message: (lastData.server && lastData.server.error) || t("error.unknown") }));
      } else {
        showToast("error", t("settings.restartFailed", { message: t("error.unknown") }));
      }
    } catch (error) {
      if (mountedRef.current) showToast("error", t("settings.restartFailed", { message: ocStringifyError(error) }));
    } finally {
      restartingRef.current = false;
      if (mountedRef.current) setRestarting(false);
    }
  }

  // ----- credentials -----
  async function refreshKeys() {
    if (keysOpRef.current) return;
    keysOpRef.current = "refresh";
    if (mountedRef.current) { setKeysBusy("refresh"); setKeysError(""); if (!keys) setKeysLoading(true); }
    try {
      var data = await ocApiKeysRefresh();
      if (mountedRef.current && data && data.keys) setKeys(data.keys);
    } catch (error) {
      if (mountedRef.current) setKeysError(ocStringifyError(error));
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) { setKeysBusy(""); setKeysLoading(false); }
    }
  }

  async function syncKey(providerId, providerName) {
    if (!providerId || keysOpRef.current) return;
    keysOpRef.current = providerId + ":sync";
    if (mountedRef.current) setKeysBusy(providerId + ":sync");
    try {
      var data = await ocApiKeysSync(providerId);
      if (!mountedRef.current) return;
      setKeys(function (prev) { return ocApplyKeysResult(prev, data); });
      showToast("ok", t("keys.synced", { provider: providerName || providerId }));
      softBoot().catch(function () { /* best effort */ });
    } catch (error) {
      if (mountedRef.current) showToast("error", t("keys.syncFailed", { message: ocStringifyError(error) }));
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) setKeysBusy("");
    }
  }

  async function useKey(providerId, source, providerName) {
    if (!providerId || keysOpRef.current) return;
    keysOpRef.current = providerId + ":" + source;
    if (mountedRef.current) setKeysBusy(providerId + ":" + source);
    try {
      var data = await ocApiKeysUse(providerId, source);
      if (!mountedRef.current) return;
      setKeys(function (prev) { return ocApplyKeysResult(prev, data); });
      showToast("ok", t(source === "dsh" ? "keys.usedDsh" : "keys.usedOpencode", { provider: providerName || providerId }));
      softBoot().catch(function () { /* best effort */ });
      if (activeIdRef.current) refreshMessages(activeIdRef.current, { silent: true });
    } catch (error) {
      if (mountedRef.current) showToast("error", t("keys.useFailed", { message: ocStringifyError(error) }));
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) setKeysBusy("");
    }
  }

  // ----- sessions -----
  function selectSession(row) {
    if (!row || !row.id) return;
    var sid = row.id;
    msgTokenRef.current++;
    activeIdRef.current = sid;
    activeRowRef.current = row;
    setActiveId(sid);
    setActiveRow(row);
    waitingRef.current = false;
    setWaiting(false);
    busyRef.current = false;
    setBusy(false);
    promptAtRef.current = 0;
    seenBusyRef.current = false;
    setMessageList([]);
    setMsgError("");
    setLoadingMsgs(false);
    setPopover(null);
    followRef.current = true;
    setJump(false);
    var dir = typeof row.directory === "string" ? row.directory : "";
    if (dir && ocIsAbsolutePath(dir)) {
      var same = dshCwdRef.current && ocSameDir(dir, dshCwdRef.current);
      var nextMode = same ? "auto" : "manual";
      dirModeRef.current = nextMode;
      manualDirRef.current = same ? "" : dir;
      setDirMode(nextMode);
      setManualDir(same ? "" : dir);
    }
    refreshMessages(sid, { silent: false });
    softBoot().catch(function () { /* keep the current view */ });
    focusComposer();
  }

  function startNewChat() {
    msgTokenRef.current++;
    activeIdRef.current = null;
    activeRowRef.current = null;
    setActiveId(null);
    setActiveRow(null);
    waitingRef.current = false;
    setWaiting(false);
    busyRef.current = false;
    setBusy(false);
    promptAtRef.current = 0;
    seenBusyRef.current = false;
    setMessageList([]);
    setMsgError("");
    setLoadingMsgs(false);
    setDraft("");
    setPopover(null);
    followRef.current = true;
    setJump(false);
    focusComposer();
  }

  async function createSession(options) {
    var opts = options || {};
    var dir = computeDir();
    var payload = {};
    if (dir) payload.directory = dir;
    if (opts.title) payload.title = opts.title;
    var data = await ocApiCreateSession(payload);
    var row = data && data.session ? data.session : null;
    if (row && row.id) {
      msgTokenRef.current++;
      activeIdRef.current = row.id;
      activeRowRef.current = row;
      setActiveId(row.id);
      setActiveRow(row);
      waitingRef.current = false;
      setWaiting(false);
      busyRef.current = false;
      setBusy(false);
      promptAtRef.current = 0;
      seenBusyRef.current = false;
      setMessageList([]);
      setMsgError("");
      setLoadingMsgs(false);
      setSessions(function (prev) {
        var next = [];
        for (var i = 0; i < prev.length; i++) if (prev[i] && prev[i].id !== row.id) next.push(prev[i]);
        return [row].concat(next);
      });
      followRef.current = true;
      setJump(false);
    }
    return row;
  }

  // ----- directory -----
  function setDirectory(nextDir) {
    var dir = String(nextDir || "").trim();
    if (!ocIsAbsolutePath(dir)) return false;
    var sameAsCwd = !!(dshCwdRef.current && ocSameDir(dir, dshCwdRef.current));
    var nextMode = sameAsCwd ? "auto" : "manual";
    dirModeRef.current = nextMode;
    manualDirRef.current = sameAsCwd ? "" : dir;
    setDirMode(nextMode);
    setManualDir(sameAsCwd ? "" : dir);
    var sid = activeIdRef.current;
    if (sid) {
      var row = activeRowRef.current;
      var rowDir = row && typeof row.directory === "string" ? row.directory : "";
      if (rowDir && !ocSameDir(rowDir, dir)) {
        msgTokenRef.current++;
        activeIdRef.current = null;
        activeRowRef.current = null;
        setActiveId(null);
        setActiveRow(null);
        waitingRef.current = false;
        setWaiting(false);
        busyRef.current = false;
        setBusy(false);
        promptAtRef.current = 0;
        seenBusyRef.current = false;
        setMessageList([]);
        setMsgError("");
        setLoadingMsgs(false);
      }
    }
    pushRecent(dir);
    softBoot().catch(function (error) {
      if (mountedRef.current) showToast("error", t("chat.refreshFailed", { message: ocStringifyError(error) }));
    });
    return true;
  }

  function applyDirFromPopover(value) {
    var raw = typeof value === "string" ? value : dirDraft;
    var dir = String(raw || "").trim();
    if (!ocIsAbsolutePath(dir)) {
      setDirError(t("dir.invalid"));
      return;
    }
    setDirError("");
    setPopover(null);
    if (setDirectory(dir)) {
      showToast("ok", t("dir.applied", { path: dir }));
      focusComposer();
    }
  }

  function useCurrentWorkspace() {
    var dir = dshCwdRef.current || ocCwdGet() || "";
    if (!dir || !ocIsAbsolutePath(dir)) {
      setDirError(t("dir.noCurrent"));
      return;
    }
    setDirError("");
    setPopover(null);
    if (setDirectory(dir)) {
      showToast("ok", t("dir.applied", { path: dir }));
      focusComposer();
    }
  }

  // ----- model (in-session switching only; no default/preferred model) -----
  function setSessionModel(rowId, model) {
    setActiveRow(function (prev) { return prev && prev.id === rowId ? Object.assign({}, prev, { model: model }) : prev; });
    setSessions(function (prev) {
      return prev.map(function (row) { return row && row.id === rowId ? Object.assign({}, row, { model: model }) : row; });
    });
  }

  async function applyModelRef(ref, errorKey) {
    if (!ref) return;
    var sid = activeIdRef.current;
    if (!sid) return;
    var prevRow = activeRowRef.current;
    var prevModel = prevRow && prevRow.id === sid && prevRow.model ? prevRow.model : null;
    // Optimistic update keeps the menu/slider responsive; reverted on failure.
    setSessionModel(sid, ref);
    try {
      await ocApiSetModel(sid, ref);
    } catch (error) {
      if (mountedRef.current) {
        setSessionModel(sid, prevModel);
        showToast("error", t(errorKey || "model.switchFailed", { message: ocStringifyError(error) }));
      }
    }
  }

  async function chooseModel(option, variantOverride) {
    if (!option || !activeIdRef.current) return;
    var current = selectedModel;
    var sameBase = !!(current && String(current.providerID || "") === String(option.providerID || "")
      && String(current.id || current.modelID || "") === String(option.id || option.modelID || ""));
    if (!variantOverride && sameBase) { setPopover(null); return; }
    var levels = ocEffortLevels(option);
    var variant = variantOverride || (sameBase && current && current.variant && levels.indexOf(current.variant) >= 0 ? current.variant : undefined);
    var ref = ocModelRefFromOption(option, variant);
    if (!ref) return;
    // Choosing a model closes the popover; changing only the effort keeps it open so
    // the slider stays visible for further adjustments.
    if (!variantOverride) setPopover(null);
    await applyModelRef(ref, variantOverride && sameBase ? "model.switchVariantFailed" : "model.switchFailed");
  }

  function togglePopover(name) {
    if (popover === name) { setPopover(null); return; }
    if (name === "dir") {
      setDirDraft(displayDir);
      setDirError("");
    }
    if (name === "keys" && serverReadyRef.current) {
      setKeysError("");
      refreshKeys();
    }
    setPopover(name);
  }

  // ----- composer / prompt -----
  async function sendPrompt(text) {
    var value = typeof text === "string" ? text.trim() : String(draftRef.current || "").trim();
    if (!value || sendingRef.current || waitingRef.current || busyRef.current) return;
    if (phaseRef.current !== "ready" || !serverReadyRef.current) {
      showToast("error", t("chat.serverDown.title"));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    var optimisticAt = Date.now();
    var optimisticId = "optimistic-" + optimisticAt + "-" + Math.random().toString(36).slice(2, 7);
    try {
      var sid = activeIdRef.current;
      if (!sid) {
        var row = await createSession({});
        if (!row || !row.id) throw new Error(t("error.unknown"));
        sid = row.id;
        activeIdRef.current = sid;
      }
      var optimistic = { id: optimisticId, type: "user", time: { created: optimisticAt }, text: value, __optimistic: true };
      promptAtRef.current = optimisticAt;
      seenBusyRef.current = false;
      waitingRef.current = true;
      setWaiting(true);
      setDraft("");
      followRef.current = true;
      setJump(false);
      setMessageList((messagesRef.current || []).concat([optimistic]));
      try {
        await ocApiPrompt(sid, value);
        refreshMessages(sid, { silent: true });
        refreshSessions();
        if (mountedRef.current) focusComposer();
      } catch (error) {
        if (!mountedRef.current) return;
        waitingRef.current = false;
        setWaiting(false);
        promptAtRef.current = 0;
        seenBusyRef.current = false;
        setMessageList((messagesRef.current || []).filter(function (m) { return m && m.id !== optimisticId; }));
        setDraft(function (cur) { return cur ? cur : value; });
        showToast("error", t("composer.sendFailed", { message: ocStringifyError(error) }));
      }
    } catch (error) {
      if (mountedRef.current) showToast("error", t("composer.createFailed", { message: ocStringifyError(error) }));
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  }

  async function interrupt() {
    var sid = activeIdRef.current;
    if (!sid || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    try {
      var data = await ocApiInterrupt(sid);
      if (!mountedRef.current) return;
      if (data && data.interrupted === false) {
        showToast("info", t("chat.interruptNothing"));
      } else {
        showToast("ok", t("chat.stopped"));
        waitingRef.current = false;
        setWaiting(false);
        promptAtRef.current = 0;
        seenBusyRef.current = false;
      }
      refreshMessages(sid, { silent: true });
    } catch (error) {
      if (mountedRef.current) showToast("error", t("chat.interruptFailed", { message: ocStringifyError(error) }));
    } finally {
      stoppingRef.current = false;
      if (mountedRef.current) setStopping(false);
    }
  }

  function onComposerKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      if (event.nativeEvent && event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (!waitingRef.current && !busyRef.current) sendPrompt();
      return;
    }
    if (event.key === "Escape" && popover) {
      event.stopPropagation();
      setPopover(null);
    }
  }

  function onListScroll() {
    var el = listRef.current;
    if (!el) return;
    var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    followRef.current = nearBottom;
    if (nearBottom) setJump(false);
    else setJump(true);
  }

  function jumpToLatest() {
    var el = listRef.current;
    followRef.current = true;
    setJump(false);
    if (el) el.scrollTop = el.scrollHeight;
  }

  function fillSuggestion(text) {
    setDraft(text);
    focusComposer();
  }

  // ----- effects -----
  React.useEffect(function () {
    mountedRef.current = true;
    latestRef.current.initialBoot();
    var off = ocCwdSubscribe(function (value) {
      if (mountedRef.current) setDshCwd(value || "");
    });
    return function () {
      mountedRef.current = false;
      off();
    };
  }, []);

  // auto-grow the composer textarea
  React.useEffect(function () {
    var el = textareaRef.current;
    if (!el) return;
    try {
      el.style.height = "auto";
      var next = Math.min(220, Math.max(24, el.scrollHeight));
      el.style.height = next + "px";
    } catch (error) { /* ignore */ }
  }, [draft]);

  // follow the latest message while the user is at the bottom
  React.useEffect(function () {
    var el = listRef.current;
    if (!el) return;
    if (followRef.current) {
      el.scrollTop = el.scrollHeight;
      setJump(false);
    } else {
      var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
      if (nearBottom) { followRef.current = true; setJump(false); }
      else setJump(true);
    }
  }, [messages, waiting, busy]);

  // fast message polling while a reply is pending or the session is busy
  React.useEffect(function () {
    if (!(waiting || busy) || !activeId) return undefined;
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      latestRef.current.refreshMessages(undefined, { silent: true });
    }, 900);
    return function () { clearInterval(timer); };
  }, [waiting, busy, activeId]);

  // slow automatic refresh for the open session even while idle: picks up turns
  // sent from OpenCode's native client/Web or a remote (DSH Go) device.
  React.useEffect(function () {
    if (!activeId || phase !== "ready") return undefined;
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      latestRef.current.refreshMessages(undefined, { silent: true });
    }, 2200);
    return function () { clearInterval(timer); };
  }, [activeId, phase]);

  // live event bridge (host long-polls OpenCode's SSE stream) — instant sync
  // for text/tool/session updates coming from any client of the same server.
  React.useEffect(function () {
    if (phase !== "ready") { setLive(false); return undefined; }
    var stopped = false;
    var controller = new AbortController();
    var cursor = 0;
    function scheduleMessages() {
      if (liveMsgTimerRef.current) return;
      liveMsgTimerRef.current = setTimeout(function () {
        liveMsgTimerRef.current = null;
        if (!mountedRef.current) return;
        latestRef.current.refreshMessages(undefined, { silent: true });
      }, 110);
    }
    function scheduleSessions() {
      if (liveSessionsTimerRef.current) return;
      liveSessionsTimerRef.current = setTimeout(function () {
        liveSessionsTimerRef.current = null;
        if (!mountedRef.current) return;
        latestRef.current.refreshSessions();
      }, 260);
    }
    function pump() {
      if (stopped || !mountedRef.current) return;
      ocApiEvents(cursor, 12000, controller.signal).then(function (data) {
        if (stopped || !mountedRef.current) return;
        if (data && typeof data.cursor === "number") cursor = data.cursor;
        setLive(!!(data && data.live));
        var events = data && Array.isArray(data.events) ? data.events : [];
        if (data && data.reset) { scheduleSessions(); scheduleMessages(); }
        else {
          var activeSid = activeIdRef.current;
          var activeHit = false;
          var sessionHit = false;
          for (var ei = 0; ei < events.length; ei++) {
            var ev = events[ei];
            if (!ev) continue;
            if (ev.sessionId && activeSid && ev.sessionId === activeSid) activeHit = true;
            if (ev.kind === "session") sessionHit = true;
          }
          if (activeHit) scheduleMessages();
          if (sessionHit) scheduleSessions();
        }
        pump();
      }, function () {
        if (stopped) return;
        setLive(false);
        setTimeout(pump, 1200);
      });
    }
    pump();
    return function () {
      stopped = true;
      try { controller.abort(); } catch (error) { /* ignore */ }
      if (liveMsgTimerRef.current) { clearTimeout(liveMsgTimerRef.current); liveMsgTimerRef.current = null; }
      if (liveSessionsTimerRef.current) { clearTimeout(liveSessionsTimerRef.current); liveSessionsTimerRef.current = null; }
    };
  }, [phase]);

  // sessions list polling fallback while the panel is visible
  React.useEffect(function () {
    if (phase !== "ready") return undefined;
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      latestRef.current.refreshSessions();
    }, 3000);
    return function () { clearInterval(timer); };
  }, [phase]);

  // server status polling while the server is starting
  React.useEffect(function () {
    if (phase !== "ready" || serverStateKey !== "starting") return undefined;
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      latestRef.current.pollStatus();
    }, 900);
    return function () { clearInterval(timer); };
  }, [phase, serverStateKey]);

  // follow DSH workspace changes while the directory mode is automatic
  React.useEffect(function () {
    if (lastDshCwdRef.current === null) {
      lastDshCwdRef.current = dshCwd;
      return undefined;
    }
    if (lastDshCwdRef.current === dshCwd) return undefined;
    lastDshCwdRef.current = dshCwd;
    if (dirModeRef.current === "auto" && phaseRef.current === "ready" && dshCwd) {
      latestRef.current.softBoot().catch(function () { /* keep the current view */ });
    }
    return undefined;
  }, [dshCwd]);

  // focus the directory input when its popover opens
  React.useEffect(function () {
    if (popover !== "dir") return undefined;
    var timer = setTimeout(function () {
      var el = dirInputRef.current;
      if (el && typeof el.focus === "function") {
        el.focus();
        try { el.select(); } catch (error) { /* ignore */ }
      }
    }, 30);
    return function () { clearTimeout(timer); };
  }, [popover]);

  // toast auto dismiss
  React.useEffect(function () {
    if (!toast) return undefined;
    var ms = toast.kind === "error" ? 6000 : 3500;
    var timer = setTimeout(function () { if (mountedRef.current) setToast(null); }, ms);
    return function () { clearTimeout(timer); };
  }, [toast]);

  // ----- DSH sidebar integration (source switcher + session list) -----
  // Publish the panel's OpenCode session state into the shared sidebar store.
  React.useEffect(function () {
    var patch = {
      sessionsLoading: sessionsLoading,
      sessionsError: sessionsError,
      phase: phase,
      activeId: activeId,
      serverReady: serverReady,
      live: live
    };
    // While a freshly mounted panel is still booting, keep the list the sidebar
    // may already have loaded instead of flashing an empty state.
    if (phase === "ready" || sessions.length) {
      patch.sessions = sessions;
      patch.loaded = phase === "ready";
    }
    ocNavPublish(patch);
  }, [sessions, sessionsLoading, sessionsError, phase, activeId, serverReady, live]);

  // Process requests queued by the DSH sidebar (open session / new chat).
  React.useEffect(function () {
    var req = nav.request;
    if (!req || !req.seq || req.seq <= handledRequestRef.current) return;
    if (req.type === "select" && phase !== "ready") return;
    handledRequestRef.current = req.seq;
    if (req.type === "new") startNewChat();
    else if (req.type === "select" && req.row) selectSession(req.row);
  }, [nav.request, phase]);

  // Mirror sidebar rename/delete mutations into the panel's local state.
  React.useEffect(function () {
    var cmd = nav.command;
    if (!cmd || !cmd.seq || cmd.seq <= handledCommandRef.current) return;
    handledCommandRef.current = cmd.seq;
    if (cmd.type === "rename") {
      setSessions(function (prev) {
        return prev.map(function (row) { return row && row.id === cmd.id ? Object.assign({}, row, { title: cmd.title }) : row; });
      });
      setActiveRow(function (prev) { return prev && prev.id === cmd.id ? Object.assign({}, prev, { title: cmd.title }) : prev; });
    } else if (cmd.type === "delete") {
      setSessions(function (prev) { return prev.filter(function (row) { return !row || row.id !== cmd.id; }); });
      if (activeIdRef.current === cmd.id) {
        msgTokenRef.current++;
        activeIdRef.current = null;
        activeRowRef.current = null;
        setActiveId(null);
        setActiveRow(null);
        waitingRef.current = false;
        setWaiting(false);
        busyRef.current = false;
        setBusy(false);
        promptAtRef.current = 0;
        seenBusyRef.current = false;
        setMessageList([]);
        setMsgError("");
        setLoadingMsgs(false);
      }
    }
  }, [nav.command]);

  ocUseDismiss(statusAnchorRef, popover === "status", closePopover);
  ocUseDismiss(dirAnchorRef, popover === "dir", closePopover);
  ocUseDismiss(modelAnchorRef, popover === "model", closePopover);
  ocUseDismiss(keysAnchorRef, popover === "keys", closePopover);


  // ----- responsive shell: narrow drawer + composer-aware scroll -----
  React.useEffect(function () {
    var stop = ocSidebarObserve(function (narrow) { setSidebarNarrow(!!narrow); });
    setSidebarNarrow(ocSidebarIsNarrow());
    return stop;
  }, []);

  React.useEffect(function () {
    if (!sidebarNarrow && drawerOpen) setDrawerOpen(false);
  }, [sidebarNarrow, drawerOpen]);

  // Choosing a conversation (or starting a new chat) from the drawer closes
  // it, even when the clicked row is already the active conversation.
  var navRequestSeq = nav.request ? nav.request.seq : 0;
  React.useEffect(function () {
    if (drawerOpen) setDrawerOpen(false);
  }, [nav.activeId, navRequestSeq]);

  // Picking the native DSH source from the drawer returns to the DSH view.
  React.useEffect(function () {
    if (drawerOpen && nav.source === "dsh") setDrawerOpen(false);
  }, [nav.source]);

  React.useEffect(function () {
    if (!drawerOpen) return;
    var previous = null;
    try { previous = document.activeElement; } catch (error) { previous = null; }
    // The shell behind the modal is inert while the drawer is open; set the
    // attribute directly so it works regardless of React boolean handling.
    var shell = rootRef.current ? rootRef.current.querySelector(".oc-shell") : null;
    if (shell) { try { shell.setAttribute("inert", ""); } catch (error) { /* ignore */ } }
    var node = drawerRef.current;
    if (node) {
      var target = node.querySelector("button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled])");
      try { (target || node).focus({ preventScroll: true }); } catch (error) { try { (target || node).focus(); } catch (e2) { /* ignore */ } }
    }
    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      var root = drawerRef.current;
      if (!root) return;
      var list = Array.prototype.slice.call(root.querySelectorAll("button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"))
        .filter(function (el) { return el.offsetParent !== null || el === document.activeElement; });
      if (!list.length) return;
      var first = list[0];
      var last = list[list.length - 1];
      var inside = root.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (!inside || document.activeElement === last)) { event.preventDefault(); first.focus(); }
    }
    // Capture on window so Escape and Tab trapping win over page-level handlers.
    try { window.addEventListener("keydown", onKeyDown, true); } catch (error) { /* ignore */ }
    return function () {
      try { window.removeEventListener("keydown", onKeyDown, true); } catch (error) { /* ignore */ }
      if (shell) { try { shell.removeAttribute("inert"); } catch (error) { /* ignore */ } }
      try {
        if (previous && typeof previous.focus === "function" && document.contains(previous)) previous.focus({ preventScroll: true });
      } catch (error) { /* ignore */ }
    };
  }, [drawerOpen]);

  // The composer is a flex sibling of the scroll area, so the scroll content
  // can slide under the jump button / last message. Publish its real height as
  // a CSS variable and reserve that much room at the bottom of the list.
  React.useEffect(function () {
    var root = rootRef.current;
    if (!root) return;
    function apply() {
      var host = rootRef.current;
      if (!host) return;
      var wrap = composerWrapRef.current;
      var height = wrap ? Math.round(wrap.getBoundingClientRect().height) : 0;
      host.style.setProperty("--oc-composer-h", height + "px");
    }
    apply();
    var ro = null;
    var wrap = composerWrapRef.current;
    try {
      if (wrap && typeof ResizeObserver === "function") { ro = new ResizeObserver(apply); ro.observe(wrap); }
    } catch (error) { ro = null; }
    try { window.addEventListener("resize", apply); } catch (error) { /* ignore */ }
    return function () {
      if (ro) { try { ro.disconnect(); } catch (error) { /* ignore */ } }
      try { window.removeEventListener("resize", apply); } catch (error) { /* ignore */ }
      if (rootRef.current) { try { rootRef.current.style.removeProperty("--oc-composer-h"); } catch (error) { /* ignore */ } }
    };
  }, [activeId, view, phase, serverReady]);

  // expose the latest closures to interval callbacks
  latestRef.current = {
    initialBoot: initialBoot,
    softBoot: softBoot,
    refreshAll: refreshAll,
    refreshSessions: refreshSessions,
    refreshMessages: refreshMessages,
    pollStatus: pollStatus,
    refreshKeys: refreshKeys
  };

  // ----- model picker groups -----
  var optionList = [];
  var modelGroups = [];
  var modelGroupMap = {};
  var modelQuery = String(modelSearch || "").trim().toLowerCase();
  for (var mi = 0; mi < models.length; mi++) {
    var mm = models[mi];
    if (!mm || mm.enabled === false) continue;
    optionList.push(mm);
    if (modelQuery) {
      var mhay = ((mm.name || "") + " " + (mm.modelID || "") + " " + (mm.id || "") + " " + (mm.providerName || "") + " " + (mm.providerID || "")).toLowerCase();
      if (mhay.indexOf(modelQuery) < 0) continue;
    }
    var gname = mm.providerName || mm.providerID || "";
    if (!modelGroupMap[gname]) {
      modelGroupMap[gname] = { name: gname, providerID: mm.providerID || "", options: [] };
      modelGroups.push(modelGroupMap[gname]);
    }
    modelGroupMap[gname].options.push(mm);
  }
  var selectedOption = ocFindModelOption(selectedModel, optionList);
  var selectedLevels = ocEffortLevels(selectedOption);
  var selectedVariant = selectedModel && selectedModel.variant ? String(selectedModel.variant) : "";
  var selectedSameBase = function (option) {
    return !!(selectedModel && option && String(selectedModel.providerID || "") === String(option.providerID || "")
      && String(selectedModel.id || selectedModel.modelID || "") === String(option.id || option.modelID || ""));
  };

  // ----- header pieces -----
  var statusPopover = popover === "status"
    ? h("div", { className: "oc-pop align-left oc-status-pop", role: "dialog", "aria-label": t("status.popover.title") },
        h("div", { className: "oc-pop-head" },
          h("span", { className: "oc-pop-title" }, t("status.popover.title")),
          h("button", { type: "button", className: "oc-icon-btn oc-icon-btn-xs", "aria-label": t("status.dismiss"), onClick: closePopover }, ocIcon("x", 13))
        ),
        h("div", { className: "oc-pop-body" },
          ocStatusRow(t("status.field.state"), t("status." + serverStateKey)),
          server && server.version ? ocStatusRow(t("status.field.version"), String(server.version)) : null,
          server && server.url ? ocStatusRow(t("status.field.address"), String(server.url)) : null,
          server && server.port ? ocStatusRow(t("status.field.port"), String(server.port)) : null,
          server && server.pid ? ocStatusRow(t("status.field.pid"), String(server.pid)) : null,
          server && server.reused ? h("div", { className: "oc-pop-sub" }, t("status.reused")) : null,
          server && server.error ? h("div", { className: "oc-status-error" }, ocIcon("alert", 13), h("span", null, String(server.error))) : null,
          h("div", { className: "oc-pop-actions" },
            h("button", { type: "button", className: "oc-btn oc-btn-secondary oc-btn-sm", disabled: refreshing, onClick: function () { refreshAll(false); } },
              ocIcon("refresh", 13, refreshing ? "oc-spin" : ""), h("span", null, t("status.retry"))
            ),
            h("button", { type: "button", className: "oc-btn oc-btn-primary oc-btn-sm", disabled: restarting, onClick: restartServer },
              restarting ? h("span", { className: "oc-spinner oc-spinner-sm" }) : null,
              h("span", null, restarting ? t("status.restarting") : t("status.restart"))
            )
          )
        )
      )
    : null;

  var dirPopover = popover === "dir"
    ? h("div", { className: "oc-pop align-left oc-dir-pop", role: "dialog", "aria-label": t("dir.title") },
        h("div", { className: "oc-pop-head" },
          h("span", { className: "oc-pop-title" }, t("dir.title")),
          h("button", { type: "button", className: "oc-icon-btn oc-icon-btn-xs", "aria-label": t("status.dismiss"), onClick: closePopover }, ocIcon("x", 13))
        ),
        h("div", { className: "oc-dir-body" },
          h("label", { className: "oc-dir-label" }, t("dir.label")),
          h("input", {
            ref: dirInputRef,
            className: ocCls("oc-input oc-dir-input", dirError && "is-invalid"),
            value: dirDraft,
            placeholder: t("dir.placeholder"),
            spellCheck: false,
            autoComplete: "off",
            onChange: function (event) { setDirDraft(event.target.value); if (dirError) setDirError(""); },
            onKeyDown: function (event) { if (event.key === "Enter") { event.preventDefault(); applyDirFromPopover(); } }
          }),
          dirError ? h("div", { className: "oc-dir-error" }, dirError) : null,
          h("div", { className: "oc-dir-workspace" }, dshCwd ? t("dir.current", { path: dshCwd }) : t("dir.noCurrent")),
          h("div", { className: "oc-dir-actions" },
            h("button", { type: "button", className: "oc-btn oc-btn-primary oc-btn-sm", onClick: function () { applyDirFromPopover(); } },
              ocIcon("check", 13), h("span", null, t("dir.apply"))
            ),
            h("button", { type: "button", className: "oc-btn oc-btn-secondary oc-btn-sm", disabled: !dshCwd, onClick: useCurrentWorkspace },
              ocIcon("folder", 13), h("span", null, t("dir.useCurrent"))
            )
          ),
          h("div", { className: "oc-dir-recent-head" }, t("dir.recent")),
          recents.length
            ? h("div", { className: "oc-dir-recent" }, recents.map(function (dir) {
                return h("button", {
                  key: dir,
                  type: "button",
                  className: "oc-dir-recent-item",
                  title: dir,
                  onClick: function () { applyDirFromPopover(dir); }
                }, ocIcon("clock", 12), h("span", { className: "oc-dir-recent-text" }, dir));
              }))
            : h("div", { className: "oc-key-hint" }, t("dir.noRecent"))
        )
      )
    : null;

  var modelPopover = popover === "model"
    ? h("div", { className: "oc-pop align-right oc-model-pop", role: "menu", id: "oc-model-menu", "aria-label": t("model.picker.title"), "data-oc-model-menu": "1" },
        h("div", { className: "oc-pop-head" },
          h("span", { className: "oc-pop-title" }, t("model.picker.title")),
          selectedOption ? h("span", { className: "oc-model-current-provider" }, selectedOption.providerName || selectedOption.providerID || "") : null
        ),
        h("button", {
          type: "button",
          role: "menuitem",
          className: "oc-pop-item oc-model-current",
          "aria-haspopup": "menu",
          "aria-expanded": modelListOpen ? "true" : "false",
          "data-oc-model-current": selectedOption ? ((selectedOption.providerID || "") + "/" + (selectedOption.modelID || selectedOption.id || "")) : "",
          onClick: function () { setModelListOpen(!modelListOpen); }
        },
          h("span", { className: "oc-pop-item-main" }, selectedModelLabel),
          selectedVariantLabel ? h("span", { className: "oc-chip oc-chip-variant" }, selectedVariantLabel) : null,
          ocIcon(modelListOpen ? "chevronDown" : "chevronRight", 13)
        ),
        modelListOpen
          ? h(React.Fragment, null,
              h("div", { className: "oc-model-search" },
                ocIcon("search", 13),
                h("input", {
                  className: "oc-model-search-input",
                  value: modelSearch,
                  placeholder: t("model.picker.search"),
                  "aria-label": t("model.picker.search"),
                  spellCheck: false,
                  onChange: function (event) { setModelSearch(event.target.value); }
                }),
                modelSearch ? h("button", { type: "button", className: "oc-icon-btn oc-icon-btn-xs", onClick: function () { setModelSearch(""); }, title: t("side.searchClear"), "aria-label": t("side.searchClear") }, ocIcon("x", 12)) : null
              ),
              h("div", { className: "oc-model-list" },
                !optionList.length
                  ? h("div", { className: "oc-model-empty" },
                      h("span", { className: "oc-key-hint" }, t("model.picker.empty"))
                    )
                  : modelGroups.map(function (group) {
                      return h("div", { key: group.name, className: "oc-model-group", "data-oc-provider-group": group.providerID },
                        h("div", { className: "oc-pop-group" }, group.name),
                        group.options.map(function (option) {
                          var selected = selectedSameBase(option);
                          return h("button", {
                            key: (option.providerID || "") + "/" + (option.id || option.modelID || ""),
                            type: "button",
                            role: "menuitemradio",
                            "aria-checked": selected ? "true" : "false",
                            className: ocCls("oc-pop-item oc-model-item", selected && "is-selected"),
                            "data-oc-model-option": (option.providerID || "") + "/" + (option.modelID || option.id || ""),
                            "data-oc-provider-id": option.providerID || "",
                            "data-oc-model-id": option.modelID || option.id || "",
                            onClick: function () { chooseModel(option); }
                          },
                            h("span", { className: "oc-pop-item-main" }, option.name || option.modelID || option.id || ""),
                            selected ? ocIcon("check", 14) : null
                          );
                        })
                      );
                    })
              )
            )
          : null,
        h("div", { className: "oc-pop-sep" }),
        h("div", {
          className: "oc-model-effort",
          role: "menuitem",
          "aria-label": t("model.picker.effort"),
          "data-oc-effort-row": "1"
        },
          selectedOption
            ? (selectedLevels.length
                ? h(OcEffortSlider, {
                    levels: selectedLevels,
                    value: selectedVariant,
                    providerID: selectedOption.providerID || "",
                    modelID: selectedOption.modelID || selectedOption.id || "",
                    t: t,
                    lang: lang,
                    onChange: function (nextVariant) { chooseModel(selectedOption, nextVariant); }
                  })
                : h("div", { className: "oc-key-hint oc-model-effort-empty" }, t("model.picker.variantMissing")))
            : h("div", { className: "oc-key-hint oc-model-effort-empty" }, t("model.picker.selectFirst"))
        )
      )
    : null;

  var keysPopover = popover === "keys"
    ? h("div", { className: "oc-pop align-right oc-keys-pop", role: "dialog", "aria-label": t("keys.title") },
        h("div", { className: "oc-keys-pop-body" },
          h(OcKeysPanel, {
            keys: keys,
            loading: keysLoading,
            error: keysError,
            busyKey: keysBusy,
            needServer: !serverReady,
            onRefresh: refreshKeys,
            onSync: syncKey,
            onUse: useKey,
            t: t,
            compact: true
          })
        )
      )
    : null;

  var header = h("header", { className: "oc-header", "data-window-drag": "" },
    h("div", { className: "oc-header-left" },
      h("button", {
        type: "button",
        ref: drawerTriggerRef,
        className: "oc-icon-btn oc-side-drawer-trigger",
        onClick: function () { setDrawerOpen(true); },
        title: t("side.drawer.open"),
        "aria-label": t("side.drawer.open"),
        "aria-expanded": drawerOpen ? "true" : "false",
        "aria-controls": "oc-side-drawer",
        "data-oc-drawer-trigger": "1"
      }, ocIcon("panel", 16)),
      h("button", {
        type: "button",
        className: "oc-icon-btn",
        onClick: function () { startNewChat(); },
        title: t("side.new"),
        "aria-label": t("side.new"),
        "data-oc-new-chat": "1"
      }, ocIcon("plus", 16)),
      h("div", { className: "oc-brand" },
        h("span", { className: "oc-brand-mark", "aria-hidden": "true" }, ocIcon("chat", 15)),
        h("span", { className: "oc-brand-name" }, t("brand.name"))
      ),
      h("div", { className: "oc-anchor", ref: statusAnchorRef },
        h("button", {
          type: "button",
          className: ocCls("oc-status-pill", "is-" + serverStateKey),
          onClick: function () { togglePopover("status"); },
          "aria-expanded": popover === "status" ? "true" : "false",
          title: t("status.popover.title")
        },
          h("span", { className: "oc-status-dot" }),
          h("span", { className: "oc-status-label" }, t("status." + serverStateKey)),
          ocIcon("chevronDown", 12)
        ),
        statusPopover
      ),
      h("div", { className: "oc-anchor", ref: dirAnchorRef },
        h("button", {
          type: "button",
          className: "oc-dir-chip",
          onClick: function () { togglePopover("dir"); },
          "aria-expanded": popover === "dir" ? "true" : "false",
          title: displayDir || t("header.directoryTitle"),
          "aria-label": t("header.directory")
        },
          ocIcon("folder", 13),
          h("span", { className: "oc-dir-chip-text" }, displayDir ? (ocBasename(displayDir) || displayDir) : t("settings.notSet"))
        ),
        dirPopover
      )
    ),
    h("div", { className: "oc-header-right" },
      activeId ? h("div", { className: "oc-anchor", ref: modelAnchorRef },
        h("button", {
          type: "button",
          className: "oc-model-btn",
          onClick: function () { if (popover !== "model") setModelListOpen(true); togglePopover("model"); },
          "aria-haspopup": "menu",
          "aria-expanded": popover === "model" ? "true" : "false",
          "aria-controls": "oc-model-menu",
          "data-oc-model-trigger": "1",
          "data-oc-provider-id": selectedModel ? (selectedModel.providerID || "") : "",
          "data-oc-model-id": selectedModel ? (selectedModel.id || selectedModel.modelID || "") : "",
          "data-oc-variant": selectedVariant || "",
          title: t("model.label") + ": " + selectedModelFullLabel,
          "aria-label": t("model.label")
        },
          ocIcon("sparkle", 13),
          h("span", { className: "oc-model-btn-text" }, selectedModelLabel),
          selectedVariantLabel ? h("span", { className: "oc-model-btn-variant" }, selectedVariantLabel) : null,
          ocIcon("chevronDown", 12)
        ),
        modelPopover
      ) : null,
      h("div", { className: "oc-anchor", ref: keysAnchorRef },
        h("button", {
          type: "button",
          className: "oc-btn oc-btn-ghost oc-btn-sm oc-keys-btn",
          onClick: function () { togglePopover("keys"); },
          "aria-expanded": popover === "keys" ? "true" : "false",
          title: t("header.credentials"),
          "aria-label": t("header.credentials")
        },
          ocIcon("key", 14),
          h("span", { className: "oc-keys-btn-label" }, t("header.credentials"))
        ),
        keysPopover
      ),
      h("button", {
        type: "button",
        className: "oc-icon-btn",
        onClick: function () { refreshAll(false); },
        disabled: refreshing,
        title: t("header.refreshTitle"),
        "aria-label": t("header.refresh")
      }, ocIcon("refresh", 16, refreshing ? "oc-spin" : ""))
    )
  );

  // ----- chat pane pieces -----
  var suggestions = h("div", { className: "oc-suggestions" }, [1, 2, 3].map(function (idx) {
    var text = t("chat.suggestion." + idx);
    return h("button", { key: idx, type: "button", className: "oc-suggestion", onClick: function () { fillSuggestion(text); } },
      ocIcon("sparkle", 12), h("span", null, text)
    );
  }));

  var bootSkeleton = h("div", { className: "oc-center" },
    h("div", { className: "oc-skeleton-wrap", "aria-busy": "true" },
      h("div", { className: "oc-skeleton-row" },
        h("div", { className: "oc-skel oc-skel-avatar" }),
        h("div", { className: "oc-skel-col" },
          h("div", { className: "oc-skel oc-skel-line", style: { width: "34%" } }),
          h("div", { className: "oc-skel oc-skel-line", style: { width: "86%" } }),
          h("div", { className: "oc-skel oc-skel-line", style: { width: "62%" } })
        )
      ),
      h("div", { className: "oc-skeleton-row is-user" },
        h("div", { className: "oc-skel oc-skel-bubble" })
      ),
      h("div", { className: "oc-skeleton-row" },
        h("div", { className: "oc-skel oc-skel-avatar" }),
        h("div", { className: "oc-skel-col" },
          h("div", { className: "oc-skel oc-skel-line", style: { width: "72%" } }),
          h("div", { className: "oc-skel oc-skel-line", style: { width: "48%" } })
        )
      ),
      h("div", { className: "oc-skeleton-caption" },
        h("span", { className: "oc-spinner oc-spinner-sm" }),
        h("span", null, t("chat.connecting"))
      )
    )
  );

  var bootErrorView = h("div", { className: "oc-center" },
    h(OcEmpty, {
      icon: "alert",
      title: t("chat.bootError"),
      desc: t("chat.bootErrorDesc") + (bootError ? " (" + bootError + ")" : ""),
      t: t
    },
      h("button", { type: "button", className: "oc-btn oc-btn-primary", onClick: function () { refreshAll(false); } },
        ocIcon("refresh", 14), h("span", null, t("status.retry"))
      )
    )
  );

  var serverView;
  if (serverStateKey === "starting") {
    serverView = h("div", { className: "oc-center" },
      h("div", { className: "oc-empty" },
        h("div", { className: "oc-empty-icon" }, h("span", { className: "oc-spinner" })),
        h("div", { className: "oc-empty-title" }, t("status.starting")),
        h("div", { className: "oc-empty-desc" }, t("chat.connecting"))
      )
    );
  } else {
    var serverErrText = server && server.error ? String(server.error) : "";
    serverView = h("div", { className: "oc-center" },
      h("div", { className: "oc-empty" },
        h("div", { className: "oc-empty-icon" }, ocIcon("server", 22)),
        h("div", { className: "oc-empty-title" }, t("chat.serverDown.title")),
        h("div", { className: "oc-empty-desc" }, t("chat.serverDown.desc")),
        serverErrText ? h("div", { className: "oc-server-error" }, serverErrText) : null,
        h("div", { className: "oc-empty-actions" },
          h("button", { type: "button", className: "oc-btn oc-btn-secondary", disabled: refreshing, onClick: function () { refreshAll(false); } },
            ocIcon("refresh", 14, refreshing ? "oc-spin" : ""), h("span", null, t("status.retry"))
          ),
          h("button", { type: "button", className: "oc-btn oc-btn-primary", disabled: restarting, onClick: restartServer },
            restarting ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("server", 14),
            h("span", null, restarting ? t("status.restarting") : t("status.restart"))
          )
        )
      )
    );
  }

  var heroView = h("div", { className: "oc-center" },
    h("div", { className: "oc-hero" },
      h("div", { className: "oc-hero-mark" }, ocIcon("chat", 22)),
      h("h2", { className: "oc-hero-title" }, t("chat.empty.title")),
      suggestions
    )
  );

  var msgNodes = [];
  var lastDayKey = "";
  var lastNonIdle = null;
  for (var ki = 0; ki < messages.length; ki++) {
    var msg = messages[ki];
    if (!msg || typeof msg !== "object") continue;
    if (msg.type !== "idle") lastNonIdle = msg;
    var created = msg.time && msg.time.created;
    var dk = ocDayKey(created || "");
    if (dk && dk !== lastDayKey && (msg.type === "user" || msg.type === "assistant")) {
      lastDayKey = dk;
      msgNodes.push(h("div", { key: "day-" + dk, className: "oc-day" }, h("span", null, ocDayLabel(created, lang, t))));
    }
    if (msg.type === "user") {
      msgNodes.push(h(OcUserMessage, { key: msg.id || ("u" + ki), msg: msg, t: t, lang: lang }));
    } else if (msg.type === "assistant") {
      msgNodes.push(h(OcAssistantMessage, {
        key: msg.id || ("a" + ki),
        msg: msg,
        t: t,
        lang: lang,
        modelLabel: msg.model ? ocModelFullLabel(msg.model, models) : ""
      }));
    } else if (msg.type === "idle") {
      msgNodes.push(h(OcIdleMarker, { key: msg.id || ("i" + ki), msg: msg, t: t, lang: lang }));
    } else if (msg.type === "compaction") {
      var cst = msg.status || "";
      msgNodes.push(h("div", { key: msg.id || ("c" + ki), className: ocCls("oc-msg-note oc-compaction", cst === "failed" && "is-error") },
        ocIcon("sparkle", 13),
        h("span", null, cst === "running" ? t("chat.compaction.running") : cst === "failed" ? t("chat.compaction.failed") : t("chat.compaction.done"))
      ));
    }
  }
  var lastAssistantStreaming = !!(lastNonIdle && lastNonIdle.type === "assistant" && !(lastNonIdle.time && (lastNonIdle.time.completed || lastNonIdle.time.completedAt)));
  var showLiveRow = isWorking && !lastAssistantStreaming;
  var liveRow = showLiveRow
    ? h("div", { className: "oc-live" },
        h("div", { className: "oc-avatar" }, ocIcon("sparkle", 14)),
        h("div", { className: "oc-live-body" },
          h("span", { className: "oc-msg-author" }, t("brand.name")),
          h("span", { className: "oc-thinking-row" },
            h("span", { className: "oc-dots" }, h("i"), h("i"), h("i")),
            h("span", null, t("chat.working"))
          )
        )
      )
    : null;
  var liveErrorBanner = msgError && messages.length
    ? h("div", { className: "oc-live-error", role: "status" }, ocIcon("alert", 13), h("span", null, t("chat.liveError")))
    : null;

  var scrollInner;
  if (phase === "loading") {
    scrollInner = bootSkeleton;
  } else if (phase === "error") {
    scrollInner = bootErrorView;
  } else if (!serverReady) {
    scrollInner = serverView;
  } else if (!activeId) {
    scrollInner = heroView;
  } else if (loadingMsgs && !messages.length) {
    scrollInner = h("div", { className: "oc-center" },
      h("div", { className: "oc-loading-line" }, h("span", { className: "oc-spinner oc-spinner-sm" }), h("span", null, t("chat.loadingMessages")))
    );
  } else if (msgError && !messages.length) {
    scrollInner = h("div", { className: "oc-center" },
      h("div", { className: "oc-empty" },
        h(OcErrorBlock, {
          title: t("chat.msgError"),
          text: msgError,
          onRetry: function () { refreshMessages(activeId, { silent: false }); },
          retryLabel: t("chat.retry"),
          t: t
        })
      )
    );
  } else if (!messages.length && !isWorking) {
    scrollInner = h("div", { className: "oc-center" },
      h(OcEmpty, {
        icon: "chat",
        title: t("chat.empty.noMessagesTitle"),
        t: t
      }, suggestions)
    );
  } else {
    scrollInner = h(React.Fragment, null, msgNodes, liveRow, liveErrorBanner);
  }

  var showContext = !!(activeId && view === "context" && serverReady && phase === "ready");
  if (showContext) {
    scrollInner = h(OcContextInsights, { messages: messages, t: t, lang: lang, models: models, activeRow: activeRow });
  }
  var viewTabs = activeId && serverReady && phase === "ready"
    ? h("div", { className: "oc-viewtabs", role: "tablist", "aria-label": t("brand.name"), "data-oc-views": "1" },
        h("button", {
          type: "button", role: "tab", "aria-selected": !showContext ? "true" : "false",
          className: ocCls("oc-viewtab", !showContext && "is-active"), "data-oc-view": "chat",
          onClick: function () { setView("chat"); }
        }, ocIcon("chat", 13), h("span", null, t("chat.view.chat"))),
        h("button", {
          type: "button", role: "tab", "aria-selected": showContext ? "true" : "false",
          className: ocCls("oc-viewtab", showContext && "is-active"), "data-oc-view": "context",
          onClick: function () { setView("context"); }
        }, ocIcon("chart", 13), h("span", null, t("chat.view.context")))
      )
    : null;

  var composerDisabled = phase !== "ready" || !serverReady;
  var composer = showContext ? null : h("div", { className: "oc-composer-wrap", ref: composerWrapRef },
    h("div", { className: ocCls("oc-composer", composerDisabled && "is-disabled", isWorking && "is-busy") },
      h("textarea", {
        ref: textareaRef,
        className: "oc-textarea oc-composer-input",
        rows: 1,
        value: draft,
        placeholder: composerDisabled ? t("composer.placeholderOffline") : isWorking ? t("composer.placeholderBusy") : t("composer.placeholder"),
        disabled: composerDisabled,
        "aria-label": t("composer.placeholder"),
        onChange: function (event) { setDraft(event.target.value); },
        onKeyDown: onComposerKeyDown
      }),
      h("div", { className: "oc-composer-bar" },
        h("span", { className: "oc-composer-hint" }, isWorking ? t("composer.hintBusy") : t("composer.hint")),
        isWorking
          ? h("button", {
              type: "button",
              className: "oc-send-btn oc-stop-btn",
              onClick: interrupt,
              disabled: stopping || !activeId,
              title: t("composer.stop"),
              "aria-label": t("composer.stop")
            },
              stopping ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("stop", 12),
              h("span", null, stopping ? t("composer.stopping") : t("composer.stop"))
            )
          : h("button", {
              type: "button",
              className: "oc-send-btn",
              onClick: function () { sendPrompt(); },
              disabled: composerDisabled || sending || !String(draft || "").trim(),
              title: t("composer.send"),
              "aria-label": t("composer.send"),
              "data-oc-send": "1"
            },
              sending ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("send", 15),
              h("span", null, t("composer.send"))
            )
      )
    )
  );

  var chatPane = h("div", { className: "oc-chat" },
    viewTabs,
    h("div", {
      className: "oc-scroll",
      ref: listRef,
      onScroll: onListScroll,
      role: "log",
      "aria-live": "polite",
      "aria-busy": isWorking ? "true" : "false"
    }, h("div", { className: "oc-scroll-inner" }, scrollInner)),
    jump ? h("button", { type: "button", className: "oc-jump-btn", onClick: jumpToLatest },
      ocIcon("arrowDown", 13), h("span", null, t("chat.scrollBottom"))
    ) : null,
    composer
  );

  var drawerLayer = h("div", {
    className: ocCls("oc-drawer-layer", drawerOpen && "is-open"),
    "data-oc-drawer-layer": "1",
    "aria-hidden": drawerOpen ? "false" : "true"
  },
    h("div", { className: "oc-drawer-backdrop", onClick: function () { setDrawerOpen(false); } }),
    h("aside", {
      id: "oc-side-drawer",
      className: "oc-drawer",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": t("side.drawer.title"),
      tabIndex: -1,
      ref: drawerRef
    },
      h("div", { className: "oc-drawer-head" },
        h("span", { className: "oc-drawer-title" }, t("side.drawer.title")),
        h("button", {
          type: "button",
          className: "oc-icon-btn oc-drawer-close",
          onClick: function () { setDrawerOpen(false); },
          title: t("side.drawer.close"),
          "aria-label": t("side.drawer.close")
        }, ocIcon("x", 16))
      ),
      h("div", { className: "oc-drawer-slot", "data-oc-drawer-slot": "1" })
    )
  );

  return h("div", { className: ocCls("oc-root", sidebarNarrow && "is-narrow", drawerOpen && "is-drawer-open"), ref: rootRef },
    h("div", { className: "oc-shell", "aria-hidden": drawerOpen ? "true" : undefined },
      header,
      h("div", { className: "oc-body" }, h("main", { className: "oc-main" }, chatPane))
    ),
    drawerLayer,
    h(OcToast, { toast: toast, onDismiss: function () { setToast(null); }, t: t })
  );
}

// ---------- main panel CSS ----------

ocAddStyles(`
.oc-root{--oc-brand:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6);--oc-brand-strong:#3565d6;--oc-bg:var(--dsw-alias-bg-base,#ffffff);--oc-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);--oc-bg-2:var(--dsw-alias-bg-layer-2,#f7f8fa);--oc-bg-3:var(--dsw-alias-bg-module-platform,#eef0f4);--oc-border:var(--dsw-alias-border-l1,rgba(15,23,42,.08));--oc-border-2:var(--dsw-alias-border-l2,rgba(15,23,42,.14));--oc-text:var(--dsw-alias-label-primary,#1c1f24);--oc-text-2:var(--dsw-alias-label-secondary,#5f6672);--oc-text-3:var(--dsw-alias-label-tertiary,#8a919c);--oc-hover:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05));--oc-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,rgba(15,23,42,.06));--oc-ok:var(--dsw-alias-state-success-primary,#2e9e5b);--oc-warn:var(--dsw-alias-state-warn-primary,#c78a1f);--oc-err:var(--dsw-alias-state-error-primary,#e5484d);--oc-code-bg:var(--dsw-alias-markdown-code-block,#f4f5f7);--oc-mono:ui-monospace,SFMono-Regular,"Cascadia Code",Menlo,Consolas,"Liberation Mono",monospace;--oc-radius:var(--dsw-radius-md,12px);--oc-radius-sm:var(--dsw-radius-sm,8px);--oc-radius-panel:var(--dsw-radius-panel,16px);position:relative;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;background:var(--oc-bg);color:var(--oc-text);font-size:13px;line-height:1.45;padding-top:max(0px,calc(var(--dsh-frame-top-clearance,0px) - var(--dsh-windows-titlebar-height,0px)));box-sizing:border-box;font-family:inherit}
html[data-fullscreen] .oc-root{padding-top:0}
.oc-root *,.oc-root *:before,.oc-root *:after{box-sizing:border-box}
.oc-header{display:flex;align-items:center;justify-content:space-between;gap:10px;height:52px;flex:none;padding:0 14px 0 10px;border-bottom:0.5px solid var(--oc-border);background:var(--oc-bg-1);position:relative;z-index:30;user-select:none}
.oc-header-left{display:flex;align-items:center;gap:4px;min-width:0;flex:1}
.oc-header-right{display:flex;align-items:center;gap:4px;flex:none}
.oc-brand{display:flex;align-items:center;gap:7px;padding:0 6px 0 2px;min-width:0}
.oc-brand-mark{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;color:#fff;background:linear-gradient(135deg,#4176e6,#7a5cff);box-shadow:0 2px 6px rgba(65,118,230,.28);flex:none}
.oc-brand-name{font-size:14px;font-weight:650;letter-spacing:-.01em;white-space:nowrap}
.oc-anchor{position:relative;display:flex;align-items:center;min-width:0}
.oc-status-pill{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:999px;border:0.5px solid var(--oc-border);background:var(--oc-bg-2);color:var(--oc-text-2);font-family:inherit;font-size:11.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .15s ease,color .15s ease;flex:none}
.oc-status-pill:hover{background:var(--oc-hover-solid);color:var(--oc-text)}
.oc-status-pill .oc-icon{color:var(--oc-text-3)}
.oc-status-dot{width:7px;height:7px;border-radius:50%;background:var(--oc-text-3);flex:none}
.oc-status-pill.is-ready .oc-status-dot{background:var(--oc-ok);box-shadow:0 0 0 3px rgba(46,158,91,.16)}
.oc-status-pill.is-error .oc-status-dot{background:var(--oc-err);box-shadow:0 0 0 3px rgba(229,72,77,.16)}
.oc-status-pill.is-error{color:var(--oc-err);border-color:rgba(229,72,77,.3);background:rgba(229,72,77,.07)}
.oc-status-pill.is-starting .oc-status-dot{background:var(--oc-warn);animation:oc-pulse 1.1s ease-in-out infinite}
@keyframes oc-pulse{0%,100%{opacity:1}50%{opacity:.35}}
.oc-dir-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 8px;border-radius:8px;border:0.5px solid transparent;background:transparent;color:var(--oc-text-2);font-family:inherit;font-size:12px;cursor:pointer;min-width:0;max-width:220px;transition:background .15s ease,color .15s ease}
.oc-dir-chip:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-dir-chip .oc-icon{flex:none;color:var(--oc-text-3)}
.oc-dir-chip-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--oc-mono);font-size:11.5px}
.oc-model-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border-radius:8px;border:0.5px solid var(--oc-border);background:var(--oc-bg-1);color:var(--oc-text);font-family:inherit;font-size:12px;font-weight:500;cursor:pointer;max-width:190px;transition:background .15s ease,border-color .15s ease;min-width:0}
.oc-model-btn:hover{background:var(--oc-hover-solid)}
.oc-model-btn .oc-icon:first-child{color:var(--oc-brand);flex:none}
.oc-model-btn-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.oc-model-btn .oc-icon:last-child{color:var(--oc-text-3);flex:none}
.oc-status-pop{width:284px}
.oc-status-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:5px 10px;font-size:12px}
.oc-status-k{color:var(--oc-text-3);flex:none}
.oc-status-v{color:var(--oc-text);font-family:var(--oc-mono);font-size:11.5px;text-align:right;word-break:break-all;min-width:0}
.oc-status-error{display:flex;gap:6px;align-items:flex-start;font-size:11.5px;line-height:1.45;color:var(--oc-err);background:rgba(229,72,77,.07);border:0.5px solid rgba(229,72,77,.25);border-radius:7px;padding:6px 8px;margin:6px 6px 2px;word-break:break-word}
.oc-status-error .oc-icon{flex:none;margin-top:1px}
.oc-pop-actions{display:flex;gap:6px;justify-content:flex-end;padding:8px 6px 2px;flex-wrap:wrap}
.oc-dir-pop{width:344px;max-width:calc(100vw - 28px)}
.oc-dir-body{padding:2px 6px 6px;display:flex;flex-direction:column;gap:7px}
.oc-dir-desc{padding:0 4px 2px}
.oc-dir-label{font-size:11px;font-weight:600;color:var(--oc-text-3);text-transform:uppercase;letter-spacing:.04em;padding:0 4px}
.oc-dir-input{width:100%;font-family:var(--oc-mono);font-size:12px}
.oc-dir-error{font-size:11.5px;color:var(--oc-err);padding:0 4px}
.oc-dir-workspace{font-size:11.5px;color:var(--oc-text-3);padding:0 4px;word-break:break-all;line-height:1.45}
.oc-dir-actions{display:flex;gap:6px;flex-wrap:wrap;padding:2px 0}
.oc-dir-recent-head{font-size:11px;font-weight:600;color:var(--oc-text-3);text-transform:uppercase;letter-spacing:.04em;padding:7px 4px 0;border-top:0.5px solid var(--oc-border);margin-top:3px}
.oc-dir-recent{display:flex;flex-direction:column;gap:1px;max-height:150px;overflow:auto}
.oc-dir-recent-item{display:flex;align-items:center;gap:7px;width:100%;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:var(--oc-text-2);font-family:var(--oc-mono);font-size:11.5px;cursor:pointer;text-align:left}
.oc-dir-recent-item:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-dir-recent-item .oc-icon{flex:none;color:var(--oc-text-3)}
.oc-dir-recent-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.oc-model-pop{width:340px;max-width:calc(100vw - 28px)}
.oc-model-current-provider{font-size:11px;color:var(--oc-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px}
.oc-model-current{border:0.5px solid var(--oc-border);background:var(--oc-bg-2);margin:0 2px 5px;width:calc(100% - 4px)}
.oc-model-current .oc-icon:last-child{color:var(--oc-text-3);flex:none}
.oc-model-search{display:flex;align-items:center;gap:6px;margin:0 4px 5px;padding:0 6px 0 9px;height:28px;border-radius:8px;border:0.5px solid var(--oc-border);background:var(--oc-bg-1);color:var(--oc-text-3);flex:none}
.oc-model-search-input{flex:1;min-width:0;border:0;background:transparent;color:var(--oc-text);font-family:inherit;font-size:12px;outline:none;padding:0}
.oc-model-search-input::placeholder{color:var(--oc-text-3)}
.oc-model-list{max-height:min(300px,46vh);overflow:auto;padding:0 0 4px}
.oc-model-empty{padding:10px 10px 8px}
.oc-model-group{display:flex;flex-direction:column}
.oc-model-item{gap:7px}
.oc-model-item .oc-icon{color:var(--oc-brand);flex:none}
.oc-chip-variant{background:var(--oc-bg-3);color:var(--oc-text-2);border-color:transparent}
.oc-model-btn-variant{font-size:10.5px;color:var(--oc-text-3);background:var(--oc-bg-3);border-radius:999px;padding:1px 6px;flex:none;white-space:nowrap}
.oc-model-note{font-size:11px;color:var(--oc-text-3);padding:7px 10px 3px;border-top:0.5px solid var(--oc-border);margin-top:3px;line-height:1.45}
.oc-model-effort{padding:2px 0 0;outline:none}
.oc-model-effort-hint{padding:2px 12px 4px}
.oc-model-effort-empty{padding:2px 10px 4px}
.oc-viewtabs{display:flex;align-items:center;gap:4px;padding:6px 14px 0;flex:none;border-bottom:0.5px solid var(--oc-border);background:var(--oc-bg)}
.oc-viewtab{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--oc-text-2);font-family:inherit;font-size:12.5px;font-weight:500;cursor:pointer}
.oc-viewtab:hover{color:var(--oc-text)}
.oc-viewtab.is-active{color:var(--oc-text);border-bottom-color:var(--oc-brand);font-weight:600}
.oc-viewtab .oc-icon{color:currentColor}
.oc-keys-pop{width:404px;max-width:calc(100vw - 28px);padding:0}
.oc-keys-pop-body{padding:12px;max-height:min(540px,68vh);overflow:auto}
.oc-body{flex:1;min-height:0;display:flex;position:relative}
.oc-shell{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0}
.oc-side-drawer-trigger{display:none}
.oc-root.is-narrow .oc-side-drawer-trigger{display:inline-flex}
.oc-drawer-layer{position:absolute;inset:0;z-index:120;display:flex;pointer-events:none;visibility:hidden;transition:visibility 0s linear .28s}
.oc-drawer-layer.is-open{visibility:visible;pointer-events:auto;transition:none}
.oc-drawer-backdrop{position:absolute;inset:0;background:rgba(9,14,24,.38);opacity:0;transition:opacity .24s ease}
.oc-drawer-layer.is-open .oc-drawer-backdrop{opacity:1}
.oc-drawer{position:absolute;left:0;top:0;bottom:0;width:min(320px,86vw);max-width:100%;display:flex;flex-direction:column;background:var(--oc-bg-1);border-right:.5px solid var(--oc-border);box-shadow:var(--oc-elev-prominent);transform:translateX(-104%);transition:transform .28s cubic-bezier(.22,.8,.24,1);outline:none;overflow:hidden}
.oc-drawer-layer.is-open .oc-drawer{transform:translateX(0)}
.oc-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:8px;height:48px;flex:none;padding:0 10px 0 16px;border-bottom:.5px solid var(--oc-border)}
.oc-drawer-title{font-size:14px;font-weight:500;color:var(--oc-text)}
.oc-drawer-slot{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.oc-icon-btn-xs{width:24px;height:24px;border-radius:6px}
.oc-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--oc-bg);position:relative}
.oc-chat{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.oc-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2,rgba(15,23,42,.18)) transparent}
.oc-scroll::-webkit-scrollbar,.oc-model-list::-webkit-scrollbar,.oc-keys-pop-body::-webkit-scrollbar,.oc-reasoning-body::-webkit-scrollbar,.oc-tool-pre::-webkit-scrollbar,.oc-dir-recent::-webkit-scrollbar,.oc-server-error::-webkit-scrollbar{width:8px;height:8px}
.oc-scroll::-webkit-scrollbar-thumb,.oc-model-list::-webkit-scrollbar-thumb,.oc-keys-pop-body::-webkit-scrollbar-thumb,.oc-reasoning-body::-webkit-scrollbar-thumb,.oc-tool-pre::-webkit-scrollbar-thumb,.oc-dir-recent::-webkit-scrollbar-thumb,.oc-server-error::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(15,23,42,.18));border-radius:8px}
.oc-scroll::-webkit-scrollbar-thumb:hover,.oc-model-list::-webkit-scrollbar-thumb:hover,.oc-keys-pop-body::-webkit-scrollbar-thumb:hover,.oc-reasoning-body::-webkit-scrollbar-thumb:hover,.oc-tool-pre::-webkit-scrollbar-thumb:hover,.oc-dir-recent::-webkit-scrollbar-thumb:hover,.oc-server-error::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2,rgba(15,23,42,.28))}
.oc-scroll-inner{max-width:860px;margin:0 auto;padding:18px 24px calc(18px + var(--oc-composer-h,96px) * .25);min-height:100%;display:flex;flex-direction:column}
.oc-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:12px 0}
.oc-day{display:flex;justify-content:center;padding:10px 0 2px}
.oc-day span{font-size:11px;color:var(--oc-text-3);background:var(--oc-bg-2);border:0.5px solid var(--oc-border);border-radius:999px;padding:2px 10px}
.oc-hero{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:20px 10px}
.oc-hero-mark{width:48px;height:48px;border-radius:14px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,#4176e6,#7a5cff);box-shadow:0 8px 22px rgba(65,118,230,.28);margin-bottom:6px}
.oc-hero-title{margin:0;font-size:20px;font-weight:650;letter-spacing:-.015em;color:var(--oc-text)}
.oc-hero-desc{margin:0;font-size:13.5px;line-height:1.6;color:var(--oc-text-2);max-width:440px}
.oc-suggestions{display:flex;flex-wrap:wrap;gap:7px;justify-content:center;margin-top:12px}
.oc-suggestion{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:999px;border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text-2);font-family:inherit;font-size:12.5px;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.oc-suggestion:hover{background:var(--oc-hover-solid);color:var(--oc-text);border-color:var(--oc-brand)}
.oc-suggestion .oc-icon{color:var(--oc-brand)}
.oc-live{display:flex;gap:12px;padding:10px 0;align-items:flex-start}
.oc-live-body{flex:1;min-width:0}
.oc-live-body .oc-msg-author{display:block;margin-bottom:2px}
.oc-live-error{display:flex;align-items:center;gap:6px;justify-content:center;font-size:11.5px;color:var(--oc-warn);padding:6px 0}
.oc-loading-line{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--oc-text-2)}
.oc-server-error{font-family:var(--oc-mono);font-size:11.5px;line-height:1.5;color:var(--oc-err);background:rgba(229,72,77,.07);border:0.5px solid rgba(229,72,77,.25);border-radius:8px;padding:8px 10px;max-width:520px;white-space:pre-wrap;word-break:break-word;text-align:left;margin-top:4px;max-height:140px;overflow:auto}
.oc-compaction.is-error{color:var(--oc-err)}
.oc-skeleton-wrap{display:flex;flex-direction:column;gap:22px;padding:10px 0;width:100%;max-width:680px}
.oc-skeleton-row{display:flex;gap:12px;align-items:flex-start}
.oc-skeleton-row.is-user{justify-content:flex-end}
.oc-skel{background:var(--oc-bg-2);border-radius:8px;animation:oc-skel-pulse 1.4s ease-in-out infinite}
.oc-skel-avatar{width:26px;height:26px;border-radius:8px;flex:none}
.oc-skel-col{flex:1;display:flex;flex-direction:column;gap:8px;max-width:560px}
.oc-skel-line{height:11px}
.oc-skel-bubble{width:46%;height:40px;border-radius:14px 14px 4px 14px}
.oc-skeleton-caption{display:flex;align-items:center;justify-content:center;gap:8px;font-size:12.5px;color:var(--oc-text-3)}
@keyframes oc-skel-pulse{0%,100%{opacity:1}50%{opacity:.45}}
.oc-composer-wrap{padding:0 24px 14px;flex:none}
.oc-composer{max-width:860px;margin:0 auto;background:var(--oc-bg-1);border:0.5px solid var(--oc-border-2);border-radius:14px;padding:10px 12px 8px;box-shadow:0 2px 10px rgba(15,23,42,.05);transition:border-color .15s ease,box-shadow .15s ease}
.oc-composer:focus-within{border-color:var(--oc-brand);box-shadow:0 0 0 3px rgba(65,118,230,.14),0 2px 10px rgba(15,23,42,.05)}
.oc-composer.is-disabled{opacity:.72;background:var(--oc-bg-2)}
.oc-composer-input{display:block;min-height:24px;overflow-y:auto;padding:2px 2px 6px}
.oc-composer-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px}
.oc-composer-hint{font-size:11.5px;color:var(--oc-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-send-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:9px;border:0;background:var(--oc-brand);color:#fff;font-family:inherit;font-size:12.5px;font-weight:600;cursor:pointer;transition:background .15s ease,opacity .15s ease;flex:none}
.oc-send-btn:hover{background:var(--oc-brand-strong)}
.oc-send-btn:disabled{opacity:.42;cursor:not-allowed}
.oc-send-btn:focus-visible{outline:2px solid var(--oc-brand);outline-offset:2px}
.oc-stop-btn{background:var(--oc-err)}
.oc-stop-btn:hover{background:#c93a3f}
.oc-jump-btn{position:absolute;right:24px;bottom:calc(var(--oc-composer-h,90px) + 10px);z-index:12;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:999px;border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text-2);font-family:inherit;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(15,23,42,.12)}
.oc-jump-btn:hover{color:var(--oc-text);background:var(--oc-hover-solid)}
.oc-keys-btn-label{white-space:nowrap}

/* ======================================================================
   DSH alignment layer — mirrors DSH's own tokens, type scale and controls
   (ui-theme design-platform palette, radius scale, menu/composer/sidebar).
   ====================================================================== */
.oc-root{
  --oc-brand:var(--dsw-alias-state-business-primary,#4176e6);
  --oc-brand-strong:var(--dsw-alias-button-info-hover,#3565d6);
  --oc-bg:var(--dsw-alias-bg-base,#fff);
  --oc-bg-1:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1,#fff));
  --oc-bg-2:var(--dsw-alias-bg-module-platform,#f5f6f7);
  --oc-bg-3:var(--dsw-alias-bg-module-platform,#f1f3f5);
  --oc-bubble:var(--dsw-specific-bubble,#edf3fe);
  --oc-menu-bg:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1,#fff));
  --oc-border:var(--dsw-alias-border-l1,rgba(0,0,0,.04));
  --oc-border-2:var(--dsw-alias-border-l2,rgba(0,0,0,.10));
  --oc-border-3:var(--dsw-alias-border-l3,rgba(0,0,0,.12));
  --oc-border-4:var(--dsw-alias-border-l4,rgba(0,0,0,.16));
  --oc-text:var(--dsw-alias-label-primary,#0f1115);
  --oc-text-2:var(--dsw-alias-label-secondary,#61666b);
  --oc-text-3:var(--dsw-alias-label-tertiary,#81858c);
  --oc-caption:var(--dsw-alias-label-caption,#adb2b8);
  --oc-hover:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));
  --oc-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,#f1f3f5);
  --oc-active:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.10));
  --oc-ok:var(--dsw-alias-state-success-primary,#22c55e);
  --oc-warn:var(--dsw-alias-state-warn-primary,#f59e0b);
  --oc-err:var(--dsw-alias-state-error-primary,#ec1313);
  --oc-info:var(--dsw-alias-button-info-fill,#4176e6);
  --oc-info-hover:var(--dsw-alias-button-info-hover,#7aaaff);
  --oc-code-bg:var(--dsw-alias-markdown-code-block,#f9fafb);
  --oc-code-banner:var(--dsw-alias-markdown-code-block-banner,#f9fafb);
  --oc-mono:var(--ds-font-family-code,"SF Mono","JetBrains Mono","Fira Code",Consolas,"Liberation Mono",Menlo,Courier,"PingFang SC","Microsoft YaHei");
  --oc-font:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif);
  --oc-radius-xs:var(--dsw-radius-xs,4px);
  --oc-radius-sm:var(--dsw-radius-sm,8px);
  --oc-radius:var(--dsw-radius-md,12px);
  --oc-radius-lg:var(--dsw-radius-lg,16px);
  --oc-radius-xl:var(--dsw-radius-xl,20px);
  --oc-radius-panel:var(--dsw-radius-panel,28px);
  --oc-elev-soft:var(--dsw-elevation-soft,0 0 0 .5px rgba(0,0,0,.10),0 4px 16px rgba(0,0,0,.03));
  --oc-elev-panel:var(--dsw-elevation-panel,0 0 0 .5px rgba(0,0,0,.06),0 3px 8px rgba(0,0,0,.03),0 0 16px rgba(0,0,0,.02));
  --oc-elev-prominent:var(--dsw-elevation-prominent,0 0 0 .5px rgba(0,0,0,.08),0 3px 8px rgba(0,0,0,.04),0 0 20px rgba(0,0,0,.05));
  --oc-focus:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4176e6));
  font-family:var(--oc-font);font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));
  -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;
}
.oc-root button,.oc-root input,.oc-root textarea{font-family:var(--oc-font)}
.oc-root button:focus-visible{outline:2px solid var(--oc-focus);outline-offset:2px}
.oc-root input:focus-visible,.oc-root textarea:focus-visible{outline:none}
.oc-root button:focus:not(:focus-visible){outline:none}

/* Header */
.oc-header{height:48px;padding:0 16px 0 12px;gap:8px;border-bottom:.5px solid var(--oc-border-3);background:var(--oc-bg)}
.oc-header-left{gap:2px}
.oc-header-right{gap:2px}
.oc-brand{gap:8px;padding:0 6px 0 2px}
.oc-brand-mark{width:24px;height:24px;border-radius:var(--oc-radius-sm);color:var(--oc-text-2);background:var(--oc-bg-2);border:.5px solid var(--oc-border-1);box-shadow:none}
.oc-brand-name{font-size:14px;line-height:22px;font-weight:500;letter-spacing:0;color:var(--oc-text)}
.oc-status-pill{height:28px;padding:0 8px;gap:6px;border:0;border-radius:var(--oc-radius-sm);background:transparent;color:var(--oc-text-3);font-size:12px;line-height:18px;font-weight:400}
.oc-status-pill:hover{background:var(--oc-hover);color:var(--oc-text-2)}
.oc-status-pill.is-error{background:transparent;border:0;color:var(--oc-err)}
.oc-status-pill .oc-icon{color:var(--oc-caption)}
.oc-status-dot{width:6px;height:6px;box-shadow:none}
.oc-status-pill.is-ready .oc-status-dot{background:var(--oc-ok);box-shadow:none}
.oc-status-pill.is-error .oc-status-dot{background:var(--oc-err);box-shadow:none}
.oc-dir-chip{height:28px;padding:0 8px;gap:6px;border-radius:var(--oc-radius-sm);font-size:13px;line-height:20px;color:var(--oc-text-2);max-width:240px}
.oc-dir-chip .oc-icon{color:var(--oc-text-3)}
.oc-dir-chip-text{font-family:var(--oc-font);font-size:13px;font-weight:500}
.oc-model-btn{height:28px;padding:0 8px;gap:6px;border:0;border-radius:var(--oc-radius-sm);background:transparent;color:var(--oc-text-2);font-size:13px;line-height:20px;font-weight:500;max-width:300px}
.oc-model-btn:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-model-btn .oc-icon:first-child{color:var(--oc-text-3)}
.oc-model-btn .oc-icon:last-child{color:var(--oc-caption)}
.oc-model-btn-variant{font-size:12px;line-height:18px;color:var(--oc-text-3);background:transparent;padding:0;border-radius:0}
.oc-icon-btn{width:28px;height:28px;border-radius:var(--oc-radius-sm);color:var(--oc-text-3)}
.oc-icon-btn:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-icon-btn-xs{width:24px;height:24px;border-radius:var(--oc-radius-xs)}
.oc-keys-btn{height:28px;padding:0 8px;border-radius:var(--oc-radius-sm);color:var(--oc-text-2);font-size:13px;font-weight:400}
.oc-keys-btn:hover{background:var(--oc-hover);color:var(--oc-text)}

/* Buttons (DSH Button primitive) */
.oc-btn{height:36px;padding:0 14px;gap:6px;border:0;border-radius:var(--oc-radius);font-size:14px;line-height:22px;font-weight:400;color:var(--oc-text);background:transparent}
.oc-btn:hover{background:var(--oc-hover)}
.oc-btn:active{transform:none}
.oc-btn:disabled{opacity:.4}
.oc-btn-sm{height:28px;padding:0 10px;border-radius:var(--oc-radius-sm);font-size:12px;line-height:18px}
.oc-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--oc-text));color:var(--dsw-alias-label-primary-foreground,var(--oc-bg))}
.oc-btn-primary:hover{background:var(--dsw-alias-button-primary-hover,var(--oc-text-2));color:var(--dsw-alias-label-primary-foreground,var(--oc-bg))}
.oc-btn-secondary{background:transparent;border:.5px solid var(--oc-border-2);color:var(--oc-text)}
.oc-btn-secondary:hover{background:var(--oc-hover)}
.oc-btn-ghost{color:var(--oc-text-2)}
.oc-btn-ghost:hover{color:var(--oc-text);background:var(--oc-hover)}
.oc-btn-danger{color:var(--oc-err);border:.5px solid transparent;background:transparent}
.oc-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08))}

/* Main column + tabs */
.oc-main{background:var(--oc-bg)}
.oc-viewtabs{height:40px;padding:0 20px;gap:16px;border-bottom:.5px solid var(--oc-border-3);background:var(--oc-bg)}
.oc-viewtab{height:40px;padding:0 1px;gap:6px;border-bottom:2px solid transparent;font-size:13px;line-height:20px;font-weight:400;color:var(--oc-text-3)}
.oc-viewtab:hover{color:var(--oc-text-2)}
.oc-viewtab.is-active{color:var(--oc-text);border-bottom-color:var(--oc-text);font-weight:500}
.oc-scroll-inner{max-width:var(--dsh-chat-content-width,748px);padding:20px 24px calc(20px + var(--oc-composer-h,96px) * .25)}
.oc-center{padding:12px 0}

/* Messages */
.oc-day{padding:12px 0 4px}
.oc-day span{font-size:12px;line-height:18px;padding:0;border:0;border-radius:0;background:transparent;color:var(--oc-caption)}
.oc-msg{padding:8px 0;gap:0}
.oc-msg-user{gap:0}
.oc-msg-user-inner{max-width:min(calc(var(--dsh-chat-content-width,748px) * .702),82%);gap:4px}
.oc-user-bubble{padding:10px 16px;border:0;border-radius:var(--oc-radius-xl);background:var(--oc-bubble);color:var(--oc-text);font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));white-space:pre-wrap}
.oc-msg-time{font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-msg-assistant{gap:0}
.oc-avatar{display:none}
.oc-msg-assistant-body{width:100%;max-width:100%}
.oc-msg-meta{display:none}
.oc-msg-author{font-size:13px;font-weight:500;color:var(--oc-text-2)}
.oc-msg-content{font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));color:var(--oc-text)}
.oc-md{font-size:inherit;line-height:inherit;color:inherit}
.oc-md-dsh{font-size:inherit;line-height:inherit}
.oc-md-dsh .md-table-wide,.oc-md-dsh [class*="tableScroll"]{display:block;max-width:100%;overflow-x:auto!important;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:thin}
.oc-md-dsh .md-table-wide table,.oc-md-dsh [class*="tableScroll"] table{min-width:max-content}
.oc-msg-foot{margin-top:8px;margin-left:-6px;gap:8px;min-height:28px}
.oc-msg-foot .oc-msg-model,.oc-msg-foot .oc-msg-time{font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-msg-foot .oc-msg-model{flex:none}
.oc-copy-btn{padding:3px 6px;border-radius:var(--oc-radius-xs);font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-copy-btn:hover{background:var(--oc-hover);color:var(--oc-text-2)}
.oc-thinking-row{padding:2px 0;gap:8px;font-size:13px;line-height:20px;color:var(--oc-text-3)}
.oc-idle{padding:2px 0 6px;gap:0;font-size:12px;line-height:18px;color:var(--oc-text-3);justify-content:flex-start}
.oc-idle-line{display:none}
.oc-idle-text{gap:5px}
.oc-idle.is-failed .oc-idle-text{color:var(--oc-err)}
.oc-msg-note{font-size:12px;line-height:18px;color:var(--oc-text-3);margin-top:6px}

/* Reasoning + tool calls (DSH work-details pattern) */
.oc-reasoning{margin:2px 0 6px;border:0;border-radius:0;background:transparent;overflow:visible}
.oc-reasoning-head{padding:2px 0;gap:6px;font-size:13px;line-height:20px;color:var(--oc-text-3);min-height:24px}
.oc-reasoning-head:hover{background:transparent;color:var(--oc-text-2)}
.oc-reasoning-head > .oc-icon:first-child,.oc-reasoning-head > .oc-icon:nth-child(2){color:var(--oc-caption)}
.oc-reasoning-label{font-weight:400}
.oc-reasoning-dur{font-size:12px;line-height:18px;color:var(--oc-caption)}
.oc-reasoning-body{margin:4px 0 4px 20px;padding:10px 12px;border:0;border-radius:var(--oc-radius);background:var(--oc-code-bg);color:var(--oc-text-3);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px);line-height:calc(16px + var(--dsh-code-font-delta,0px));max-height:240px}
.oc-tool{margin:2px 0 4px;border:0;border-radius:var(--oc-radius-sm);background:transparent;overflow:visible}
.oc-tool-head{min-height:28px;padding:2px 4px 2px 0;gap:6px;border-radius:var(--oc-radius-sm);color:var(--oc-text-3);font-size:13px;line-height:20px}
.oc-tool-head:hover{background:transparent;color:var(--oc-text-2)}
.oc-tool-glyph{width:16px;height:16px;color:var(--oc-caption)}
.oc-tool.is-running .oc-tool-glyph,.oc-tool.is-streaming .oc-tool-glyph,.oc-tool.is-completed .oc-tool-glyph{color:var(--oc-caption)}
.oc-tool.is-error .oc-tool-glyph{color:var(--oc-err)}
.oc-tool-name{font-family:var(--oc-font);font-size:13px;line-height:20px;font-weight:400;color:var(--oc-text-2)}
.oc-tool-summary{font-family:var(--oc-font);font-size:13px;line-height:20px;color:var(--oc-text-3)}
.oc-tool-status{font-size:11px;line-height:18px;padding:0 6px;border:0;border-radius:999px;background:var(--oc-hover);color:var(--oc-text-3)}
.oc-tool.is-completed .oc-tool-status{display:none}
.oc-tool.is-error .oc-tool-status{color:var(--oc-err);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.08));border:0}
.oc-tool.is-running .oc-tool-status,.oc-tool.is-streaming .oc-tool-status,.oc-tool.is-pending .oc-tool-status{color:var(--oc-text-3);background:var(--oc-hover);border:0}
.oc-tool-head > .oc-icon:last-child{color:var(--oc-caption)}
.oc-tool-body{padding:6px 0 8px 22px;border-top:0;gap:8px}
.oc-tool-section-label{margin-bottom:4px;font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--oc-text-3)}
.oc-tool-pre{margin:0;padding:10px 12px;border:0;border-radius:var(--oc-radius);background:var(--oc-code-bg);color:var(--oc-text-2);font-family:var(--oc-mono);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px);line-height:18px;max-height:240px}
.oc-tool-error-text{padding:10px 12px;border:0;border-radius:var(--oc-radius);background:var(--dsw-alias-code-diff-deleted,rgba(236,19,19,.08));color:var(--oc-err);font-size:12px;line-height:18px}
.oc-tool-dsh-term .oc-root,.oc-tool-dsh-term{font-size:12px}

/* Composer (DSH composer card) */
.oc-composer-wrap{padding:0 24px 12px}
.oc-composer{width:100%;max-width:var(--dsh-composer-card-max-width,780px);margin:0 auto;padding:8px 8px 6px;border:0;border-radius:var(--oc-radius-panel);background:var(--oc-bg-1);box-shadow:var(--oc-elev-soft);backdrop-filter:none}
.oc-composer:focus-within{border:0;box-shadow:var(--oc-elev-soft)}
.oc-composer.is-disabled{background:var(--oc-bg-2);opacity:1}
.oc-composer-input{display:block;min-height:36px;padding:4px 8px 0 14px;border:0;background:transparent;color:var(--oc-text);font-family:var(--oc-font);font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));caret-color:var(--oc-brand);outline:none}
.oc-composer-input::placeholder{color:var(--oc-caption)}
.oc-composer-bar{align-items:center;justify-content:flex-end;gap:12px;min-height:38px;margin-top:2px;padding:2px 4px 2px 8px}
.oc-composer-hint{display:none}
.oc-send-btn{width:34px;height:34px;padding:0;gap:0;justify-content:center;border:0;border-radius:999px;background:var(--oc-info);color:#fff;font-size:0;transition:background-color .1s}
.oc-send-btn > span:not(.oc-spinner){display:none}
.oc-send-btn:hover{background:var(--oc-info-hover)}
.oc-send-btn:disabled{opacity:.4}
.oc-stop-btn{background:var(--oc-text);color:var(--oc-bg)}
.oc-stop-btn:hover{background:var(--oc-text-2)}
.oc-jump-btn{right:24px;bottom:calc(var(--oc-composer-h,90px) + 10px);height:28px;padding:0 10px;gap:5px;border:.5px solid var(--oc-border-2);border-radius:999px;background:var(--oc-menu-bg);color:var(--oc-text-2);font-size:12px;line-height:18px;box-shadow:var(--oc-elev-panel)}
.oc-jump-btn:hover{background:var(--oc-hover-solid);color:var(--oc-text)}

/* Popovers / menus (DSH menu surface) */
.oc-pop{top:calc(100% + 6px);border:0;border-radius:var(--oc-radius-lg);background:var(--oc-menu-bg);color:var(--oc-text);box-shadow:var(--oc-elev-prominent);backdrop-filter:var(--dsw-menu-backdrop-filter,none);-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,none);padding:6px}
.oc-pop-head{padding:8px 10px 6px}
.oc-pop-title{font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;color:var(--oc-text-3)}
.oc-pop-body{padding:2px 6px 6px}
.oc-pop-sub{padding:2px 10px 6px;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-pop-sep{height:.5px;margin:6px 4px;background:var(--oc-border-2)}
.oc-pop-item{min-height:34px;padding:7px 10px;gap:8px;border-radius:var(--oc-radius-sm);font-size:13px;line-height:20px;color:var(--oc-text)}
.oc-pop-item:hover{background:var(--oc-hover)}
.oc-pop-item.is-selected{background:var(--oc-hover);font-weight:400}
.oc-pop-item .oc-icon{color:var(--oc-text-2)}
.oc-pop-group{padding:8px 10px 4px;font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--oc-text-3)}
.oc-model-pop{width:344px;padding:8px}
.oc-model-current-provider{font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-model-current{margin:0 2px 6px;width:calc(100% - 4px);border:.5px solid var(--oc-border-2);background:var(--oc-bg);border-radius:var(--oc-radius-sm)}
.oc-model-current:hover{background:var(--oc-hover)}
.oc-model-current .oc-icon:last-child{color:var(--oc-caption)}
.oc-model-search{height:32px;margin:0 2px 6px;padding:0 8px;gap:6px;border:.5px solid var(--oc-border-2);border-radius:var(--oc-radius-sm);background:var(--oc-bg);color:var(--oc-text-3)}
.oc-model-search:focus-within{border-color:var(--oc-brand)}
.oc-model-search-input{font-size:13px;line-height:20px;color:var(--oc-text)}
.oc-model-list{max-height:min(320px,48vh);padding:0 2px 4px}
.oc-model-empty{padding:8px 10px}
.oc-model-item{gap:7px}
.oc-chip{height:20px;padding:0 7px;border:0;border-radius:999px;font-size:11px;line-height:18px;font-weight:400;background:var(--oc-hover);color:var(--oc-text-2)}
.oc-chip-variant{background:var(--oc-hover);color:var(--oc-text-3)}
.oc-model-effort{padding:2px 0 0}
.oc-model-effort-empty{padding:4px 10px}
.oc-model-btn-variant{font-size:12px;line-height:18px;color:var(--oc-text-3);background:transparent;padding:0}
.oc-dir-pop{width:344px}
.oc-dir-body{padding:2px 6px 6px;gap:8px}
.oc-dir-label{padding:0 4px;font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--oc-text-3)}
.oc-dir-input,.oc-input{height:34px;padding:0 10px;border:.5px solid var(--oc-border-2);border-radius:var(--oc-radius-sm);background:var(--oc-bg);color:var(--oc-text);font-size:13px;line-height:20px}
.oc-input:focus{outline:none;border-color:var(--oc-brand);box-shadow:none}
.oc-dir-workspace{padding:0 4px;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-dir-recent-head{margin-top:4px;padding:8px 4px 2px;border-top:.5px solid var(--oc-border-2);font-size:12px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--oc-text-3)}
.oc-dir-recent-item{gap:7px;padding:6px 8px;border-radius:var(--oc-radius-sm);font-family:var(--oc-font);font-size:12px;line-height:18px;color:var(--oc-text-2)}
.oc-dir-recent-text{font-family:var(--oc-font)}
.oc-dir-actions{padding:2px 0}
.oc-keys-pop{width:420px}
.oc-keys-pop-body{padding:14px}
.oc-key-provider{padding:10px 12px;border:.5px solid var(--oc-border-1);border-radius:var(--oc-radius);background:var(--oc-bg-2)}
.oc-key-name{font-size:13px;line-height:20px}
.oc-key-badge{font-size:11px;line-height:18px;border-radius:999px;border:0;background:var(--oc-hover)}
.oc-key-badge.is-dsh,.oc-key-badge.is-opencode{background:var(--dsw-alias-state-business-tertiary,rgba(65,118,230,.12));color:var(--oc-brand)}
.oc-key-mask,.oc-key-ref{font-family:var(--oc-mono);font-size:12px}
.oc-keys-title{font-size:14px;font-weight:500;line-height:22px}
.oc-keys-desc{font-size:12px;line-height:18px;color:var(--oc-text-3)}

/* Effort slider — DSH accent colours */
.oc-effort{padding:2px 0 0}
.oc-effort-head{padding:2px 8px 2px}
.oc-effort-name{font-size:12px;line-height:18px;font-weight:400;color:var(--oc-text-3)}
.oc-effort-value{font-size:12px;line-height:18px;font-weight:500;color:var(--oc-text)}
.oc-effort.is-hot .oc-effort-value,.oc-effort.is-max .oc-effort-value{color:var(--oc-brand)}
.oc-effort-track-wrap{padding:8px 12px 24px;margin:0 4px}
.oc-effort-track{height:6px;background:var(--oc-border-2)}
.oc-effort-fill{background:var(--oc-brand);transition:width .1s ease}
.oc-effort.is-max .oc-effort-fill{box-shadow:none}
.oc-effort-knob{width:16px;height:16px;margin-left:-8px;margin-top:-8px;border:2px solid var(--oc-brand);background:var(--oc-bg);box-shadow:0 1px 3px rgba(0,0,0,.16);transition:left .1s ease}
.oc-effort.is-hot .oc-effort-knob{border-color:var(--oc-brand)}
.oc-effort.is-max .oc-effort-knob{border-color:var(--oc-brand);box-shadow:0 1px 3px rgba(0,0,0,.16)}
.oc-effort-tick{gap:4px;font-size:11px;line-height:16px;color:var(--oc-text-3)}
.oc-effort-tick:hover{color:var(--oc-text-2)}
.oc-effort-tick-dot{width:4px;height:4px;background:var(--oc-border-4)}
.oc-effort-tick.is-reached .oc-effort-tick-dot{background:var(--oc-brand)}
.oc-effort-tick.is-active{color:var(--oc-text);font-weight:500}
.oc-effort-tick.is-active .oc-effort-tick-dot{background:var(--oc-brand);box-shadow:none}

/* Context Insights (DSH cards) */
.oc-ctx{max-width:var(--dsh-chat-content-width,748px);gap:16px;padding-bottom:8px}
.oc-ctx-head{padding:4px 0 0;align-items:baseline}
.oc-ctx-title{font-size:20px;line-height:28px;font-weight:500;letter-spacing:0}
.oc-ctx-live{gap:6px;padding:0;border:0;background:transparent;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-ctx-live-dot{width:6px;height:6px;background:var(--oc-brand)}
.oc-ctx-kpis{gap:12px}
.oc-ctx-kpi{padding:14px 16px;border:.5px solid var(--oc-border-1);border-radius:var(--oc-radius-lg);background:var(--oc-bg-1)}
.oc-ctx-kpi-label{font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;color:var(--oc-text-3)}
.oc-ctx-kpi-value{margin:4px 0 2px;font-size:20px;line-height:28px;font-weight:500;letter-spacing:0}
.oc-ctx-kpi-sub{font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-ctx-grid{gap:12px}
.oc-ctx-card{padding:16px;gap:10px;border:.5px solid var(--oc-border-1);border-radius:var(--oc-radius-lg);background:var(--oc-bg-1)}
.oc-ctx-card-title{font-size:14px;line-height:22px;font-weight:500}
.oc-ctx-card-sub{font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-ctx-trend{height:150px;gap:4px;padding:6px 0 0}
.oc-ctx-bar-col{flex:1 0 12px;max-width:32px;gap:4px}
.oc-ctx-bar{min-height:4px;border-radius:4px 4px 2px 2px;background:var(--oc-brand);opacity:1}
.oc-ctx-bar-in{background:var(--oc-brand);min-height:2px}
.oc-ctx-bar-cache{background:var(--dsw-alias-state-business-tertiary,rgba(65,118,230,.32));min-height:2px}
.oc-ctx-bar-label{font-size:11px;line-height:16px;color:var(--oc-caption)}
.oc-ctx-empty{padding:20px 0;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-ctx-comp-bar{height:8px;margin-top:4px;border:0;border-radius:999px;background:var(--oc-hover)}
.oc-ctx-comp-seg.is-input{background:var(--oc-brand)}
.oc-ctx-comp-seg.is-cache{background:var(--dsw-alias-state-business-tertiary,rgba(65,118,230,.32))}
.oc-ctx-comp-seg.is-output{background:var(--oc-ok)}
.oc-ctx-comp-seg.is-reasoning{background:var(--oc-warn)}
.oc-ctx-legend{gap:4px 12px;margin-top:4px;font-size:12px;line-height:18px;color:var(--oc-text-2)}
.oc-ctx-legend i{width:7px;height:7px;border-radius:2px}
.oc-ctx-legend i.is-input{background:var(--oc-brand)}
.oc-ctx-legend i.is-cache{background:var(--dsw-alias-state-business-tertiary,rgba(65,118,230,.32))}
.oc-ctx-legend i.is-output{background:var(--oc-ok)}
.oc-ctx-legend i.is-reasoning{background:var(--oc-warn)}
.oc-ctx-models{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px;padding-top:10px;border-top:.5px solid var(--oc-border-2)}
.oc-ctx-models-title{width:100%;margin-bottom:2px;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-ctx-model-chip{padding:2px 8px;border:0;border-radius:999px;background:var(--oc-hover);font-family:var(--oc-mono);font-size:11px;line-height:18px;color:var(--oc-text-2)}

/* Empty / hero / toast */
.oc-hero{gap:8px;padding:24px 10px}
.oc-hero-mark{width:48px;height:48px;margin-bottom:6px;border:.5px solid var(--oc-border-1);border-radius:var(--oc-radius-lg);background:var(--oc-bg-2);color:var(--oc-text-2);box-shadow:none}
.oc-hero-title{margin:0;font-size:24px;line-height:32px;font-weight:500;letter-spacing:0;color:var(--oc-text)}
.oc-suggestions{gap:8px;margin-top:12px}
.oc-suggestion{height:32px;padding:0 12px;gap:6px;border:.5px solid var(--oc-border-2);border-radius:999px;background:var(--oc-bg-1);color:var(--oc-text-2);font-size:13px;line-height:20px}
.oc-suggestion:hover{border-color:var(--oc-border-4);background:var(--oc-hover);color:var(--oc-text)}
.oc-suggestion .oc-icon{color:var(--oc-text-3)}
.oc-empty{gap:6px;padding:28px 20px;color:var(--oc-text-2)}
.oc-empty-icon{width:44px;height:44px;margin-bottom:4px;border:.5px solid var(--oc-border-1);border-radius:var(--oc-radius);background:var(--oc-bg-2);color:var(--oc-text-3)}
.oc-empty-title{font-size:16px;line-height:24px;font-weight:500;color:var(--oc-text)}
.oc-empty-desc{font-size:13px;line-height:20px;color:var(--oc-text-2)}
.oc-empty-actions{gap:8px;margin-top:8px}
.oc-error-block{margin:6px 0;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2,rgba(236,19,19,.25));border-radius:var(--oc-radius);background:var(--dsw-alias-code-diff-deleted,rgba(236,19,19,.06));font-size:13px;line-height:20px}
.oc-toast{bottom:calc(var(--oc-composer-h,90px) + 30px);gap:8px;padding:9px 10px 9px 14px;border:0;border-radius:var(--oc-radius);background:var(--dsw-alias-toast-bg,#353638);color:var(--dsw-alias-toast-label,#fff);box-shadow:var(--oc-elev-panel);font-size:13px;line-height:20px}
.oc-toast-ok > .oc-icon:first-child,.oc-toast-error > .oc-icon:first-child,.oc-toast-info > .oc-icon:first-child{color:inherit}
.oc-toast-x{color:inherit;opacity:.72}
.oc-toast-x:hover{background:rgba(255,255,255,.14);color:inherit}

/* ---------- responsive layout (panel-width aware) ----------
   The panel is a DSH main slot: its usable width changes with the window
   and with DSH's own side columns, so the layout reacts to the panel's
   inline size (container queries) instead of the viewport width. */
.oc-root{container-type:inline-size;container-name:ocpanel}
.oc-header-left{min-width:0;overflow:hidden}
.oc-header-right{min-width:0;flex:0 1 auto}
.oc-brand{min-width:0}
.oc-brand-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-dir-chip{min-width:0}
.oc-dir-chip-text{min-width:0}
.oc-model-btn{min-width:0}
.oc-scroll-inner{min-width:0}
.oc-body{min-width:0}
@container ocpanel (max-width: 900px){
  .oc-scroll-inner{padding:16px 18px calc(16px + var(--oc-composer-h,96px) * .25)}
  .oc-composer-wrap{padding:0 16px 12px}
  .oc-keys-btn-label{display:none}
  .oc-model-btn{max-width:220px}
  .oc-viewtabs{padding:0 16px;gap:12px}
  .oc-dir-chip{max-width:180px}
}
@container ocpanel (max-width: 680px){
  .oc-scroll-inner{padding:12px 12px calc(14px + var(--oc-composer-h,96px) * .25)}
  .oc-jump-btn{right:12px}
  .oc-composer-wrap{padding:0 10px 10px}
  .oc-dir-chip-text{display:none}
  .oc-brand-name{display:none}
  .oc-status-label{display:none}
  .oc-model-btn{max-width:170px}
  .oc-header{height:46px;padding:0 10px 0 8px;gap:6px}
  .oc-viewtabs{height:36px;padding:0 12px;gap:8px}
  .oc-user-bubble{padding:9px 14px}
}
@container ocpanel (max-width: 520px){
  .oc-model-btn-text{display:none}
  .oc-model-btn{max-width:64px;padding:0 6px}
  .oc-header{height:44px;padding:0 8px 0 6px}
  .oc-scroll-inner{padding:10px 8px calc(12px + var(--oc-composer-h,96px) * .25)}
  .oc-composer-hint{display:none}
  .oc-composer{padding:6px 6px 5px}
  .oc-composer-bar{min-height:32px}
  .oc-viewtabs{gap:6px}
  .oc-viewtab{padding:0 8px}
}
@container ocpanel (max-width: 400px){
  .oc-header{gap:4px;padding:0 6px 0 4px}
  .oc-header-left{gap:2px}
  .oc-header-right{gap:2px}
  .oc-status-pill{padding:0 6px;gap:3px}
  .oc-dir-chip{padding:0 5px}
  .oc-model-btn{max-width:56px;padding:0 4px;gap:4px}
  .oc-viewtabs{padding:0 8px;gap:4px}
  .oc-viewtab{padding:0 6px}
  .oc-scroll-inner{padding-left:6px;padding-right:6px}
}

/* ---------- motion polish (all short, all optional) ---------- */
@keyframes oc-rise{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
.oc-msg{animation:oc-rise .22s cubic-bezier(.22,.8,.24,1) both}
.oc-viewtab{transition:color .16s ease,border-color .16s ease}
.oc-send-btn,.oc-suggestion,.oc-icon-btn{transition:background .15s ease,color .15s ease,border-color .15s ease,transform .12s ease,opacity .15s ease}
.oc-send-btn:not(:disabled):active,.oc-suggestion:active{transform:scale(.97)}

@media (prefers-reduced-motion: reduce){
  .oc-msg{animation:none}
  .oc-drawer,.oc-drawer-backdrop,.oc-drawer-layer{transition:none}
  .oc-viewtab,.oc-send-btn,.oc-suggestion,.oc-icon-btn{transition:none}
  .oc-send-btn:not(:disabled):active,.oc-suggestion:active{transform:none}
}
`);
