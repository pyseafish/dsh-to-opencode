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
  var defaultModelState = React.useState(null); var defaultModel = defaultModelState[0]; var setDefaultModel = defaultModelState[1];
  var preferredModelState = React.useState(null); var preferredModel = preferredModelState[0]; var setPreferredModel = preferredModelState[1];
  var sessionsState = React.useState([]); var sessions = sessionsState[0]; var setSessions = sessionsState[1];
  var scopeState = React.useState("all"); var scope = scopeState[0]; var setScope = scopeState[1];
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
  var chosenModelState = React.useState(function () {
    var stored = ocReadStore(OC_STORE_MODEL, null);
    if (!stored || typeof stored !== "object" || !stored.id || !stored.providerID) return null;
    // Ignore a stale v1 choice that points at minimax-cn's identically named
    // "DeepSeek-Flash"; new chats should use deepseek/deepseek-flash instead.
    if (stored.providerID === "minimax-cn" && (stored.id === "DeepSeek-Flash" || stored.modelID === "DeepSeek-Flash")) return null;
    return { id: stored.id, providerID: stored.providerID, variant: stored.variant };
  });
  var chosenModel = chosenModelState[0]; var setChosenModel = chosenModelState[1];
  var draftState = React.useState(""); var draft = draftState[0]; var setDraft = draftState[1];
  var sendingState = React.useState(false); var sending = sendingState[0]; var setSending = sendingState[1];
  var stoppingState = React.useState(false); var stopping = stoppingState[0]; var setStopping = stoppingState[1];
  var searchState = React.useState(""); var search = searchState[0]; var setSearch = searchState[1];
  var sideState = React.useState(function () {
    var stored = ocReadStore(OC_STORE_SIDE, true);
    return stored !== false && !ocIsNarrow();
  });
  var sideOpen = sideState[0]; var setSideOpen = sideState[1];
  var popoverState = React.useState(null); var popover = popoverState[0]; var setPopover = popoverState[1];
  var toastState = React.useState(null); var toast = toastState[0]; var setToast = toastState[1];
  var restartingState = React.useState(false); var restarting = restartingState[0]; var setRestarting = restartingState[1];
  var refreshingState = React.useState(false); var refreshing = refreshingState[0]; var setRefreshing = refreshingState[1];
  var newTitleOpenState = React.useState(false); var newTitleOpen = newTitleOpenState[0]; var setNewTitleOpen = newTitleOpenState[1];
  var newTitleState = React.useState(""); var newTitle = newTitleState[0]; var setNewTitle = newTitleState[1];
  var renamingIdState = React.useState(null); var renamingId = renamingIdState[0]; var setRenamingId = renamingIdState[1];
  var renameDraftState = React.useState(""); var renameDraft = renameDraftState[0]; var setRenameDraft = renameDraftState[1];
  var deletingIdState = React.useState(null); var deletingId = deletingIdState[0]; var setDeletingId = deletingIdState[1];
  var dirDraftState = React.useState(""); var dirDraft = dirDraftState[0]; var setDirDraft = dirDraftState[1];
  var dirErrorState = React.useState(""); var dirError = dirErrorState[0]; var setDirError = dirErrorState[1];
  var jumpState = React.useState(false); var jump = jumpState[0]; var setJump = jumpState[1];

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
  var chosenModelRef = React.useRef(null);
  var defaultModelRef = React.useRef(null);
  var preferredModelRef = React.useRef(null);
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
  var newTitleRef = React.useRef(null);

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
  var pendingModel = chosenModel || preferredModel || defaultModel || null;
  var selectedModel = activeRow && activeRow.model ? activeRow.model : pendingModel;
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
  chosenModelRef.current = chosenModel;
  defaultModelRef.current = defaultModel;
  preferredModelRef.current = preferredModel;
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

  function toggleSide() {
    var next = !sideOpen;
    setSideOpen(next);
    ocWriteStore(OC_STORE_SIDE, next);
  }

  function applyBootData(data) {
    if (!data || typeof data !== "object") return;
    if (data.server && typeof data.server === "object") setServer(data.server);
    if (data.settings && typeof data.settings === "object") setSettings(data.settings);
    if (Array.isArray(data.models)) setModels(data.models);
    if (data.defaultModel !== undefined) setDefaultModel(data.defaultModel || null);
    if (data.preferredModel !== undefined) setPreferredModel(data.preferredModel || null);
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
    setDeletingId(null);
    setRenamingId(null);
    setRenameDraft("");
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
    if (ocIsNarrow()) setSideOpen(false);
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
    setDeletingId(null);
    setRenamingId(null);
    setRenameDraft("");
    followRef.current = true;
    setJump(false);
    if (ocIsNarrow()) setSideOpen(false);
    focusComposer();
  }

  async function createSession(options) {
    var opts = options || {};
    var dir = computeDir();
    var payload = {};
    if (dir) payload.directory = dir;
    if (opts.title) payload.title = opts.title;
    var modelRef = chosenModelRef.current || preferredModelRef.current || defaultModelRef.current || null;
    if (modelRef) payload.model = modelRef;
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

  async function createWithTitle() {
    var title = String(newTitle || "").trim();
    setNewTitleOpen(false);
    setNewTitle("");
    if (!title) { startNewChat(); return; }
    if (creatingRef.current) return;
    creatingRef.current = true;
    try {
      var row = await createSession({ title: title });
      if (row && row.id && mountedRef.current) {
        if (ocIsNarrow()) setSideOpen(false);
        refreshMessages(row.id, { silent: false });
        focusComposer();
      }
    } catch (error) {
      if (mountedRef.current) showToast("error", t("composer.createFailed", { message: ocStringifyError(error) }));
    } finally {
      creatingRef.current = false;
    }
  }

  async function saveRename(row) {
    if (!row || !row.id) return;
    var title = String(renameDraft || "").trim();
    if (!title || title === (row.title || "")) {
      setRenamingId(null);
      setRenameDraft("");
      return;
    }
    try {
      await ocApiRenameSession(row.id, title);
      if (!mountedRef.current) return;
      setSessions(function (prev) {
        return prev.map(function (r) { return r && r.id === row.id ? Object.assign({}, r, { title: title }) : r; });
      });
      setActiveRow(function (prev) { return prev && prev.id === row.id ? Object.assign({}, prev, { title: title }) : prev; });
      setRenamingId(null);
      setRenameDraft("");
      showToast("ok", t("side.renamed"));
    } catch (error) {
      if (mountedRef.current) showToast("error", t("side.renameFailed", { message: ocStringifyError(error) }));
    }
  }

  async function deleteRow(row) {
    if (!row || !row.id) return;
    try {
      await ocApiDeleteSession(row.id);
      if (!mountedRef.current) return;
      setSessions(function (prev) {
        return prev.filter(function (r) { return !r || r.id !== row.id; });
      });
      setDeletingId(null);
      if (activeIdRef.current === row.id) {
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
      }
      showToast("ok", t("side.deleted"));
    } catch (error) {
      if (mountedRef.current) showToast("error", t("side.deleteFailed", { message: ocStringifyError(error) }));
    }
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

  // ----- model -----
  async function applyModelRef(ref, errorKey) {
    if (!ref) return;
    var prevRef = chosenModelRef.current || null;
    chosenModelRef.current = ref;
    setChosenModel(ref);
    ocWriteStore(OC_STORE_MODEL, ref);
    var sid = activeIdRef.current;
    if (!sid) {
      focusComposer();
      return;
    }
    try {
      await ocApiSetModel(sid, ref);
      if (!mountedRef.current) return;
      setActiveRow(function (prev) { return prev && prev.id === sid ? Object.assign({}, prev, { model: ref }) : prev; });
      setSessions(function (prev) {
        return prev.map(function (row) { return row && row.id === sid ? Object.assign({}, row, { model: ref }) : row; });
      });
    } catch (error) {
      if (mountedRef.current) {
        // Roll back the pending selection so the UI still reflects the model in use.
        chosenModelRef.current = prevRef;
        setChosenModel(prevRef);
        ocWriteStore(OC_STORE_MODEL, prevRef);
        showToast("error", t(errorKey || "model.switchFailed", { message: ocStringifyError(error) }));
      }
    }
  }

  async function chooseModel(option, variantOverride) {
    if (!option) return;
    var levels = ocEffortLevels(option);
    var current = selectedModel;
    var sameBase = !!(current && String(current.providerID || "") === String(option.providerID || "")
      && String(current.id || current.modelID || "") === String(option.id || option.modelID || ""));
    var keepVariant = sameBase && current && current.variant && (levels.indexOf(current.variant) >= 0 || levels.length === 0);
    var variant = variantOverride || (keepVariant ? current.variant : ocDefaultVariantForOption(option));
    var ref = ocModelRefFromOption(option, variant);
    if (!ref) return;
    // Choosing a model closes the popover; changing only the effort keeps it open so
    // the slider stays visible for further adjustments.
    if (!variantOverride) setPopover(null);
    else if (sameBase) {
      // Optimistic local update keeps the slider responsive while the host call settles.
      chosenModelRef.current = ref;
      setChosenModel(ref);
      setActiveRow(function (prev) { return prev && prev.id === activeIdRef.current ? Object.assign({}, prev, { model: ref }) : prev; });
      setSessions(function (prev) {
        return prev.map(function (row) { return row && row.id === activeIdRef.current ? Object.assign({}, row, { model: ref }) : row; });
      });
    }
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

  function dismissNewTitle() {
    setNewTitleOpen(false);
    setNewTitle("");
  }
  ocUseDismiss(statusAnchorRef, popover === "status", closePopover);
  ocUseDismiss(dirAnchorRef, popover === "dir", closePopover);
  ocUseDismiss(modelAnchorRef, popover === "model", closePopover);
  ocUseDismiss(keysAnchorRef, popover === "keys", closePopover);
  ocUseDismiss(newTitleRef, newTitleOpen, dismissNewTitle);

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
  // Put the preferred DeepSeek provider group first; keep catalog order otherwise.
  modelGroups.sort(function (a, b) {
    var ap = a.providerID === OC_PREFERRED_MODEL.providerID ? 0 : 1;
    var bp = b.providerID === OC_PREFERRED_MODEL.providerID ? 0 : 1;
    return ap - bp;
  });
  var selectedOption = ocFindModelOption(selectedModel, optionList);
  var selectedLevels = ocEffortLevels(selectedOption);
  var selectedVariant = selectedModel && selectedModel.variant ? String(selectedModel.variant) : (selectedOption ? (ocDefaultVariantForOption(selectedOption) || "") : "");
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
                          var isDefault = defaultModel && ocSameModelRef(defaultModel, option);
                          var isPreferred = ocIsPreferredOption(option);
                          return h("button", {
                            key: (option.providerID || "") + "/" + (option.id || option.modelID || ""),
                            type: "button",
                            role: "menuitemradio",
                            "aria-checked": selected ? "true" : "false",
                            className: ocCls("oc-pop-item oc-model-item", selected && "is-selected", isPreferred && "is-preferred"),
                            "data-oc-model-option": (option.providerID || "") + "/" + (option.modelID || option.id || ""),
                            "data-oc-provider-id": option.providerID || "",
                            "data-oc-model-id": option.modelID || option.id || "",
                            onClick: function () { chooseModel(option); }
                          },
                            h("span", { className: "oc-pop-item-main" }, option.name || option.modelID || option.id || ""),
                            isPreferred ? h("span", { className: "oc-chip oc-chip-preferred" }, t("model.picker.recommended")) : null,
                            isDefault && !isPreferred ? h("span", { className: "oc-chip" }, t("model.picker.default")) : null,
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
          selectedOption && selectedLevels.length
            ? h(OcEffortSlider, {
                levels: selectedLevels,
                value: selectedVariant,
                fallbackValue: OC_PREFERRED_MODEL.defaultVariant,
                providerID: selectedOption.providerID || "",
                modelID: selectedOption.modelID || selectedOption.id || "",
                t: t,
                lang: lang,
                onChange: function (nextVariant) { chooseModel(selectedOption, nextVariant); }
              })
            : h("div", { className: "oc-key-hint oc-model-effort-empty" }, t("model.picker.variantMissing"))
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
        className: ocCls("oc-icon-btn", sideOpen && "is-active"),
        onClick: toggleSide,
        title: t("header.sidebar"),
        "aria-label": t("header.sidebar"),
        "aria-pressed": sideOpen ? "true" : "false"
      }, ocIcon("panel", 16)),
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
      h("div", { className: "oc-anchor", ref: modelAnchorRef },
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
      ),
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

  // ----- sidebar -----
  var query = String(search || "").trim();
  var q = query.toLowerCase();
  var scopeDir = currentDir || displayDir || "";
  var filtered = [];
  for (var si = 0; si < sessions.length; si++) {
    var srow = sessions[si];
    if (!srow) continue;
    if (scope === "dir" && scopeDir && !ocSameDir(srow.directory || "", scopeDir)) continue;
    if (q) {
      var hay = ((srow.title || "") + " " + (srow.directory || "") + " " + (srow.id || "")).toLowerCase();
      if (hay.indexOf(q) < 0) continue;
    }
    filtered.push(srow);
  }
  var dirSessionCount = 0;
  for (var sci = 0; sci < sessions.length; sci++) {
    if (sessions[sci] && scopeDir && ocSameDir(sessions[sci].directory || "", scopeDir)) dirSessionCount++;
  }

  function renderSessionRow(row) {
    var isActive = activeId === row.id;
    var isRenaming = renamingId === row.id;
    var isDeleting = deletingId === row.id;
    var title = row.title || t("side.untitled");
    var dirShort = row.directory ? (ocBasename(row.directory) || row.directory) : "";
    var stamp = ocRelativeTime(row.updated || row.created, lang, t);
    var body;
    if (isRenaming) {
      body = h("div", { className: "oc-session-rename" },
        h("input", {
          className: "oc-input oc-session-rename-input",
          value: renameDraft,
          autoFocus: true,
          placeholder: t("side.renamePlaceholder"),
          "aria-label": t("side.renamePlaceholder"),
          onChange: function (event) { setRenameDraft(event.target.value); },
          onKeyDown: function (event) {
            if (event.key === "Enter") { event.preventDefault(); saveRename(row); }
            else if (event.key === "Escape") { event.stopPropagation(); setRenamingId(null); setRenameDraft(""); }
          }
        }),
        h("div", { className: "oc-session-rename-actions" },
          h("button", { type: "button", className: "oc-btn oc-btn-primary oc-btn-sm", onClick: function () { saveRename(row); } }, h("span", null, t("side.renameSave"))),
          h("button", { type: "button", className: "oc-btn oc-btn-ghost oc-btn-sm", onClick: function () { setRenamingId(null); setRenameDraft(""); } }, h("span", null, t("side.renameCancel")))
        )
      );
    } else {
      body = h(React.Fragment, null,
        h("button", { type: "button", className: "oc-session-main", onClick: function () { selectSession(row); }, title: title },
          h("span", { className: "oc-session-title-row" },
            h("span", { className: "oc-session-title" }, title),
            row.busy ? h("span", { className: "oc-session-busy", title: t("side.busy"), "aria-label": t("side.busy") }) : null
          ),
          h("span", { className: "oc-session-meta" },
            dirShort ? h("span", { className: "oc-session-dir", title: row.directory || "" }, dirShort) : null,
            dirShort && stamp ? h("span", { className: "oc-session-dot" }, "·") : null,
            stamp ? h("span", null, stamp) : null
          )
        ),
        isDeleting
          ? h("div", { className: "oc-session-confirm" },
              h("span", { className: "oc-session-confirm-text" }, t("side.deleteConfirm")),
              h("button", { type: "button", className: "oc-btn oc-btn-danger oc-btn-sm", onClick: function () { deleteRow(row); } }, h("span", null, t("side.deleteYes"))),
              h("button", { type: "button", className: "oc-btn oc-btn-ghost oc-btn-sm", onClick: function () { setDeletingId(null); } }, h("span", null, t("side.deleteNo")))
            )
          : h("div", { className: "oc-session-actions" },
              h("button", {
                type: "button", className: "oc-icon-btn oc-icon-btn-xs", title: t("side.rename"), "aria-label": t("side.rename"),
                onClick: function (event) { if (event) event.stopPropagation(); setDeletingId(null); setRenamingId(row.id); setRenameDraft(row.title || ""); }
              }, ocIcon("edit", 13)),
              h("button", {
                type: "button", className: "oc-icon-btn oc-icon-btn-xs", title: t("side.delete"), "aria-label": t("side.delete"),
                onClick: function (event) { if (event) event.stopPropagation(); setRenamingId(null); setDeletingId(row.id); }
              }, ocIcon("trash", 13))
            )
      );
    }
    return h("div", {
      key: row.id,
      className: ocCls("oc-session", isActive && "is-active", row.busy && "is-busy"),
      role: "listitem"
    }, body);
  }

  var sideSkeleton = [];
  for (var sk = 0; sk < 4; sk++) {
    sideSkeleton.push(h("div", { key: "sk" + sk, className: "oc-side-skeleton" },
      h("div", { className: "oc-side-skel-line", style: { width: (70 - sk * 8) + "%" } }),
      h("div", { className: "oc-side-skel-line", style: { width: (44 + sk * 5) + "%", opacity: 0.6 } })
    ));
  }

  var newTitlePopover = newTitleOpen
    ? h("div", { className: "oc-pop oc-newtitle-pop", role: "dialog", "aria-label": t("side.newTitle") },
        h("div", { className: "oc-newtitle-title" }, t("side.newTitle")),
        h("input", {
          className: "oc-input oc-newtitle-input",
          value: newTitle,
          placeholder: t("side.newTitlePlaceholder"),
          autoFocus: true,
          "aria-label": t("side.newTitlePlaceholder"),
          onChange: function (event) { setNewTitle(event.target.value); },
          onKeyDown: function (event) {
            if (event.key === "Enter") { event.preventDefault(); createWithTitle(); }
            else if (event.key === "Escape") { event.stopPropagation(); dismissNewTitle(); }
          }
        }),
        h("div", { className: "oc-newtitle-actions" },
          h("button", { type: "button", className: "oc-btn oc-btn-primary oc-btn-sm", onClick: createWithTitle }, h("span", null, t("side.newCreate"))),
          h("button", { type: "button", className: "oc-btn oc-btn-ghost oc-btn-sm", onClick: dismissNewTitle }, h("span", null, t("side.newCancel")))
        )
      )
    : null;

  var sidebar = h("aside", { className: ocCls("oc-sidebar", sideOpen && "is-open"), "aria-label": t("side.sessions") },
    h("div", { className: "oc-side-new-wrap", ref: newTitleRef },
      h("div", { className: "oc-side-new-row" },
        h("button", {
          type: "button",
          className: "oc-btn oc-btn-primary oc-side-new-main",
          onClick: function () { startNewChat(); }
        }, ocIcon("plus", 15), h("span", null, t("side.new"))),
        h("button", {
          type: "button",
          className: "oc-btn oc-btn-primary oc-btn-icon oc-side-new-more",
          title: t("side.newTitle"),
          "aria-label": t("side.newTitle"),
          "aria-expanded": newTitleOpen ? "true" : "false",
          onClick: function () { if (newTitleOpen) dismissNewTitle(); else { setNewTitleOpen(true); setNewTitle(""); } }
        }, ocIcon("chevronDown", 13))
      ),
      newTitlePopover
    ),
    h("div", { className: "oc-side-search" },
      ocIcon("search", 14),
      h("input", {
        className: "oc-side-search-input",
        value: search,
        placeholder: t("side.search"),
        "aria-label": t("side.search"),
        spellCheck: false,
        onChange: function (event) { setSearch(event.target.value); },
        onKeyDown: function (event) { if (event.key === "Escape") { event.stopPropagation(); if (search) setSearch(""); } }
      }),
      search
        ? h("button", { type: "button", className: "oc-icon-btn oc-icon-btn-xs", title: t("side.searchClear"), "aria-label": t("side.searchClear"), onClick: function () { setSearch(""); } }, ocIcon("x", 12))
        : null
    ),
    h("div", { className: "oc-side-scope", role: "tablist", "aria-label": t("side.sessions") },
      h("button", {
        type: "button", role: "tab", "aria-selected": scope === "all" ? "true" : "false",
        className: ocCls("oc-scope-btn", scope === "all" && "is-active"),
        "data-oc-scope": "all", title: t("side.scope.allTitle"),
        onClick: function () { setScope("all"); }
      }, h("span", null, t("side.scope.all")), h("span", { className: "oc-scope-count" }, String(sessions.length))),
      h("button", {
        type: "button", role: "tab", "aria-selected": scope === "dir" ? "true" : "false",
        className: ocCls("oc-scope-btn", scope === "dir" && "is-active"),
        "data-oc-scope": "dir", title: t("side.scope.dirTitle", { dir: scopeDir || "" }),
        onClick: function () { setScope("dir"); }
      }, h("span", null, t("side.scope.dir")), h("span", { className: "oc-scope-count" }, String(dirSessionCount)))
    ),
    h("div", { className: "oc-side-head" },
      h("span", { className: "oc-side-title" }, t("side.sessions")),
      filtered.length !== sessions.length || scope !== "all"
        ? h("span", { className: "oc-side-count" }, String(filtered.length) + " / " + String(sessions.length))
        : (sessions.length ? h("span", { className: "oc-side-count" }, String(sessions.length)) : null)
    ),
    h("div", { className: "oc-side-list", role: "list" },
      phase === "loading" || (phase === "ready" && sessionsLoading && !sessions.length) ? sideSkeleton : null,
      sessionsError && !sessions.length && phase === "ready"
        ? h("div", { className: "oc-side-pad" }, h(OcErrorBlock, {
            text: t("chat.refreshFailed", { message: sessionsError }),
            onRetry: refreshSessions,
            retryLabel: t("chat.retry"),
            t: t
          }))
        : null,
      phase === "ready" && !sessions.length && !sessionsLoading && !sessionsError
        ? h("div", { className: "oc-side-empty" }, t("side.empty"))
        : null,
      phase === "ready" && sessions.length > 0 && !filtered.length
        ? h("div", { className: "oc-side-empty" }, q
            ? t("side.noMatch", { query: query })
            : (scope === "dir" ? t("side.scope.emptyDir", { dir: scopeDir || "" }) : t("side.empty")))
        : null,
      filtered.map(renderSessionRow)
    ),
    h("div", { className: "oc-side-foot" },
      serverReady
        ? h("span", { className: "oc-side-foot-item" },
            ocIcon("server", 12),
            h("span", null, "v" + (server && server.version ? server.version : "?") + (server && server.port ? " · :" + server.port : ""))
          )
        : h("span", { className: "oc-side-foot-item" }, ocIcon("server", 12), h("span", null, t("status." + serverStateKey))),
      h("span", {
        className: ocCls("oc-live-pill", live && serverReady && "is-live"),
        "data-oc-live": live && serverReady ? "1" : "0",
        title: live && serverReady ? t("chat.live.titleConnected") : t("chat.live.titlePolling")
      },
        h("span", { className: "oc-live-dot" }),
        h("span", null, live && serverReady ? t("chat.live.connected") : t("chat.live.polling"))
      )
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
  var composer = showContext ? null : h("div", { className: "oc-composer-wrap" },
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

  return h("div", { className: ocCls("oc-root", sideOpen && "is-side-open") },
    header,
    h("div", { className: "oc-body" }, sidebar, h("main", { className: "oc-main" }, chatPane)),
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
.oc-model-item.is-preferred .oc-pop-item-main{font-weight:600}
.oc-chip-preferred{background:rgba(122,92,255,.1);color:#6d4fe0;border-color:rgba(122,92,255,.28)}
.oc-chip-variant{background:var(--oc-bg-3);color:var(--oc-text-2);border-color:transparent}
.oc-model-btn-variant{font-size:10.5px;color:var(--oc-text-3);background:var(--oc-bg-3);border-radius:999px;padding:1px 6px;flex:none;white-space:nowrap}
.oc-model-note{font-size:11px;color:var(--oc-text-3);padding:7px 10px 3px;border-top:0.5px solid var(--oc-border);margin-top:3px;line-height:1.45}
.oc-model-effort{padding:2px 0 0;outline:none}
.oc-model-effort-hint{padding:2px 12px 4px}
.oc-model-effort-empty{padding:2px 10px 4px}
.oc-side-scope{display:flex;gap:4px;margin:0 10px 6px;padding:2px;border-radius:9px;background:var(--oc-bg-3);flex:none}
.oc-scope-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;padding:0 6px;border:0;border-radius:7px;background:transparent;color:var(--oc-text-2);font-family:inherit;font-size:11.5px;font-weight:500;cursor:pointer;white-space:nowrap;min-width:0}
.oc-scope-btn:hover{color:var(--oc-text)}
.oc-scope-btn.is-active{background:var(--oc-bg-1);color:var(--oc-text);box-shadow:0 1px 2px rgba(15,23,42,.1)}
.oc-scope-count{font-size:10px;color:var(--oc-text-3);font-variant-numeric:tabular-nums}
.oc-side-hint{padding:2px 8px 6px;font-size:10.5px;line-height:1.45;color:var(--oc-text-3)}
.oc-live-pill{display:inline-flex;align-items:center;gap:4px;font-family:var(--oc-mono);font-size:10.5px;color:var(--oc-text-3);flex:none}
.oc-live-dot{width:6px;height:6px;border-radius:50%;background:var(--oc-text-3)}
.oc-live-pill.is-live{color:var(--oc-ok)}
.oc-live-pill.is-live .oc-live-dot{background:var(--oc-ok);box-shadow:0 0 0 3px rgba(46,158,91,.16)}
.oc-viewtabs{display:flex;align-items:center;gap:4px;padding:6px 14px 0;flex:none;border-bottom:0.5px solid var(--oc-border);background:var(--oc-bg)}
.oc-viewtab{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--oc-text-2);font-family:inherit;font-size:12.5px;font-weight:500;cursor:pointer}
.oc-viewtab:hover{color:var(--oc-text)}
.oc-viewtab.is-active{color:var(--oc-text);border-bottom-color:var(--oc-brand);font-weight:600}
.oc-viewtab .oc-icon{color:currentColor}
.oc-keys-pop{width:404px;max-width:calc(100vw - 28px);padding:0}
.oc-keys-pop-body{padding:12px;max-height:min(540px,68vh);overflow:auto}
.oc-body{flex:1;min-height:0;display:flex;position:relative}
.oc-sidebar{display:none;width:264px;flex:none;flex-direction:column;border-right:0.5px solid var(--oc-border);background:var(--oc-bg-2);min-height:0;min-width:0}
.oc-root.is-side-open .oc-sidebar{display:flex}
.oc-side-new-wrap{position:relative;padding:10px 10px 6px}
.oc-side-new-row{display:flex;gap:0}
.oc-side-new-main{flex:1;height:34px;border-radius:9px 0 0 9px;font-size:13px;min-width:0}
.oc-side-new-more{width:30px;height:34px;border-radius:0 9px 9px 0;border-left:0.5px solid rgba(255,255,255,.28);padding:0}
.oc-newtitle-pop{left:10px;right:10px;top:calc(100% - 2px);min-width:0;padding:10px;display:flex;flex-direction:column;gap:8px;z-index:70}
.oc-newtitle-title{font-size:12px;font-weight:600;color:var(--oc-text-2)}
.oc-newtitle-input{width:100%}
.oc-newtitle-actions{display:flex;gap:6px;justify-content:flex-end}
.oc-side-search{display:flex;align-items:center;gap:6px;margin:2px 10px 6px;padding:0 6px 0 9px;height:30px;border-radius:8px;border:0.5px solid var(--oc-border);background:var(--oc-bg-1);color:var(--oc-text-3);flex:none}
.oc-side-search:focus-within{border-color:var(--oc-brand);box-shadow:0 0 0 2px rgba(65,118,230,.14)}
.oc-side-search-input{flex:1;min-width:0;border:0;background:transparent;color:var(--oc-text);font-family:inherit;font-size:12.5px;outline:none;padding:0}
.oc-side-search-input::placeholder{color:var(--oc-text-3)}
.oc-side-head{display:flex;align-items:center;gap:6px;padding:6px 14px 4px;flex:none}
.oc-side-title{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--oc-text-3)}
.oc-side-count{font-size:10.5px;color:var(--oc-text-3);background:var(--oc-bg-3);border-radius:999px;padding:1px 6px;font-variant-numeric:tabular-nums}
.oc-side-list{flex:1;min-height:0;overflow-y:auto;padding:2px 6px 8px;display:flex;flex-direction:column;gap:1px}
.oc-session{position:relative;border-radius:9px;display:flex;flex-direction:column;transition:background .12s ease}
.oc-session:hover{background:var(--oc-hover)}
.oc-session.is-active{background:var(--oc-bg-1);box-shadow:0 0 0 0.5px var(--oc-border-2),0 1px 3px rgba(15,23,42,.06)}
.oc-session-main{display:flex;flex-direction:column;gap:3px;width:100%;padding:8px 10px;border:0;background:transparent;text-align:left;cursor:pointer;font-family:inherit;color:var(--oc-text);border-radius:9px;min-width:0}
.oc-session-title-row{display:flex;align-items:center;gap:6px;min-width:0;padding-right:40px}
.oc-session-title{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto}
.oc-session.is-active .oc-session-title{font-weight:600}
.oc-session-busy{width:7px;height:7px;border-radius:50%;background:var(--oc-brand);flex:none;box-shadow:0 0 0 3px rgba(65,118,230,.16);animation:oc-pulse 1.2s ease-in-out infinite}
.oc-session-meta{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--oc-text-3);min-width:0;padding-right:40px;white-space:nowrap}
.oc-session-dir{overflow:hidden;text-overflow:ellipsis;font-family:var(--oc-mono);font-size:10.5px;min-width:0;flex:0 1 auto}
.oc-session-dot{opacity:.6}
.oc-session-actions{position:absolute;top:50%;right:5px;transform:translateY(-50%);display:flex;gap:1px;opacity:0;transition:opacity .12s ease;background:var(--oc-bg-1);border:0.5px solid var(--oc-border);box-shadow:0 1px 4px rgba(15,23,42,.08);padding:1px;border-radius:8px}
.oc-session:hover .oc-session-actions,.oc-session:focus-within .oc-session-actions{opacity:1}
.oc-icon-btn-xs{width:24px;height:24px;border-radius:6px}
.oc-session-rename{padding:7px 8px;display:flex;flex-direction:column;gap:6px}
.oc-session-rename-input{height:28px;font-size:12.5px;width:100%}
.oc-session-rename-actions{display:flex;gap:5px;justify-content:flex-end}
.oc-session-confirm{padding:4px 10px 8px;display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.oc-session-confirm-text{font-size:11.5px;color:var(--oc-text-2);margin-right:auto}
.oc-side-empty{padding:26px 16px;text-align:center;color:var(--oc-text-3);font-size:12px;line-height:1.55}
.oc-side-empty-title{font-size:13px;font-weight:600;color:var(--oc-text-2);margin-bottom:3px}
.oc-side-pad{padding:6px 4px}
.oc-side-foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 14px;border-top:0.5px solid var(--oc-border);font-size:11px;color:var(--oc-text-3);font-family:var(--oc-mono);white-space:nowrap;min-height:31px}
.oc-side-foot-item{display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis}
.oc-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--oc-bg);position:relative}
.oc-chat{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.oc-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-scrollbar-bg-l2,rgba(15,23,42,.18)) transparent}
.oc-scroll::-webkit-scrollbar,.oc-side-list::-webkit-scrollbar,.oc-model-list::-webkit-scrollbar,.oc-keys-pop-body::-webkit-scrollbar,.oc-reasoning-body::-webkit-scrollbar,.oc-tool-pre::-webkit-scrollbar,.oc-dir-recent::-webkit-scrollbar,.oc-server-error::-webkit-scrollbar{width:8px;height:8px}
.oc-scroll::-webkit-scrollbar-thumb,.oc-side-list::-webkit-scrollbar-thumb,.oc-model-list::-webkit-scrollbar-thumb,.oc-keys-pop-body::-webkit-scrollbar-thumb,.oc-reasoning-body::-webkit-scrollbar-thumb,.oc-tool-pre::-webkit-scrollbar-thumb,.oc-dir-recent::-webkit-scrollbar-thumb,.oc-server-error::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(15,23,42,.18));border-radius:8px}
.oc-scroll::-webkit-scrollbar-thumb:hover,.oc-side-list::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2,rgba(15,23,42,.28))}
.oc-scroll-inner{max-width:860px;margin:0 auto;padding:18px 24px 26px;min-height:100%;display:flex;flex-direction:column}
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
.oc-side-skeleton{padding:10px 12px;display:flex;flex-direction:column;gap:5px}
.oc-side-skel-line{height:10px;border-radius:6px;background:var(--oc-bg-1);animation:oc-skel-pulse 1.4s ease-in-out infinite}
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
.oc-jump-btn{position:absolute;right:24px;bottom:96px;z-index:12;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:999px;border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text-2);font-family:inherit;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(15,23,42,.12)}
.oc-jump-btn:hover{color:var(--oc-text);background:var(--oc-hover-solid)}
.oc-keys-btn-label{white-space:nowrap}
@media (max-width: 900px){.oc-keys-btn-label{display:none}}
@media (max-width: 760px){
  .oc-sidebar{position:absolute;left:0;top:0;bottom:0;z-index:45;width:min(84%,280px);box-shadow:10px 0 28px rgba(15,23,42,.2)}
  .oc-scroll-inner{padding:14px 14px 20px}
  .oc-composer-wrap{padding:0 10px 10px}
  .oc-jump-btn{right:12px}
  .oc-header{padding:0 8px 0 6px;gap:6px}
  .oc-brand-name{display:none}
  .oc-dir-chip{max-width:150px}
  .oc-model-btn{max-width:140px}
}
@media (max-width: 560px){
  .oc-composer-hint{display:none}
  .oc-status-label{display:none}
  .oc-dir-chip-text{display:none}
}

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
  --oc-sidebar-bg:var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-module-platform,#f9fafb));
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
.oc-root button:focus-visible,.oc-root input:focus-visible,.oc-root textarea:focus-visible{outline:2px solid var(--oc-focus);outline-offset:2px}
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

/* Sidebar (DSH sidebar shell) */
.oc-sidebar{width:260px;background:var(--oc-sidebar-bg);border-right:.5px solid var(--oc-border-3)}
.oc-side-new-wrap{padding:12px 12px 8px}
.oc-side-new-main{height:36px;border-radius:var(--oc-radius) 0 0 var(--oc-radius);font-size:14px;font-weight:500}
.oc-side-new-more{width:34px;height:36px;border-radius:0 var(--oc-radius) var(--oc-radius) 0;border-left:.5px solid rgba(255,255,255,.22)}
.oc-side-search{height:32px;margin:0 12px 8px;padding:0 8px;gap:6px;border:.5px solid transparent;border-radius:var(--oc-radius-sm);background:var(--oc-bg-2);color:var(--oc-text-3)}
.oc-side-search:focus-within{border-color:var(--oc-border-2);box-shadow:none;background:var(--oc-bg-1)}
.oc-side-search-input{font-size:13px;line-height:20px}
.oc-side-scope{margin:0 12px 8px;padding:2px;gap:2px;border-radius:var(--oc-radius-sm);background:var(--oc-bg-2)}
.oc-scope-btn{height:26px;padding:0 6px;gap:5px;border-radius:6px;font-size:12px;line-height:18px;font-weight:400;color:var(--oc-text-3)}
.oc-scope-btn:hover{color:var(--oc-text-2)}
.oc-scope-btn.is-active{background:var(--oc-bg-1);color:var(--oc-text);box-shadow:0 0 0 .5px var(--oc-border-2)}
.oc-scope-count{font-size:11px;color:var(--oc-caption)}
.oc-side-head{padding:6px 16px 4px}
.oc-side-title{font-size:12px;line-height:18px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--oc-text-3)}
.oc-side-count{font-size:12px;line-height:18px;background:transparent;padding:0;border-radius:0;color:var(--oc-caption)}
.oc-side-list{padding:2px 8px 8px;gap:1px}
.oc-session{border-radius:var(--oc-radius-sm)}
.oc-session:hover{background:var(--oc-hover)}
.oc-session.is-active{background:var(--dsw-specific-sidebar-nav-item-active,var(--dsw-alias-button-ghost-active-fill,var(--oc-bg-2)));box-shadow:none}
.oc-session-main{padding:8px 10px;gap:2px;border-radius:var(--oc-radius-sm)}
.oc-session-title-row{padding-right:34px}
.oc-session-title{font-size:13px;line-height:20px;font-weight:400;color:var(--oc-text)}
.oc-session.is-active .oc-session-title{font-weight:500}
.oc-session-meta{font-size:12px;line-height:18px;gap:5px;padding-right:34px;color:var(--oc-text-3)}
.oc-session-dir{font-family:var(--oc-font);font-size:12px;color:var(--oc-text-3)}
.oc-session-busy{width:6px;height:6px;background:var(--oc-brand);box-shadow:none;animation:oc-pulse 1.4s ease-in-out infinite}
.oc-session-actions{right:6px;border:.5px solid var(--oc-border-2);border-radius:var(--oc-radius-sm);background:var(--oc-bg-1);box-shadow:none}
.oc-session-rename{padding:6px 8px}
.oc-session-rename-input{height:28px;font-size:13px}
.oc-side-empty{padding:24px 12px;font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-side-foot{padding:8px 14px;gap:8px;min-height:34px;border-top:.5px solid var(--oc-border-2);font-family:var(--oc-font);font-size:12px;line-height:18px;color:var(--oc-text-3)}
.oc-live-pill{font-family:var(--oc-font);font-size:12px;line-height:18px;color:var(--oc-text-3);gap:5px}
.oc-live-dot{width:6px;height:6px;background:var(--oc-caption)}
.oc-live-pill.is-live{color:var(--oc-text-3)}
.oc-live-pill.is-live .oc-live-dot{background:var(--oc-ok);box-shadow:none}

/* Main column + tabs */
.oc-main{background:var(--oc-bg)}
.oc-viewtabs{height:40px;padding:0 20px;gap:16px;border-bottom:.5px solid var(--oc-border-3);background:var(--oc-bg)}
.oc-viewtab{height:40px;padding:0 1px;gap:6px;border-bottom:2px solid transparent;font-size:13px;line-height:20px;font-weight:400;color:var(--oc-text-3)}
.oc-viewtab:hover{color:var(--oc-text-2)}
.oc-viewtab.is-active{color:var(--oc-text);border-bottom-color:var(--oc-text);font-weight:500}
.oc-scroll-inner{max-width:var(--dsh-chat-content-width,748px);padding:20px 24px 28px}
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
.oc-jump-btn{right:24px;bottom:92px;height:28px;padding:0 10px;gap:5px;border:.5px solid var(--oc-border-2);border-radius:999px;background:var(--oc-menu-bg);color:var(--oc-text-2);font-size:12px;line-height:18px;box-shadow:var(--oc-elev-panel)}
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
.oc-chip-preferred{background:var(--dsw-alias-state-business-tertiary,rgba(65,118,230,.12));color:var(--oc-brand)}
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
.oc-toast{bottom:104px;gap:8px;padding:9px 10px 9px 14px;border:0;border-radius:var(--oc-radius);background:var(--dsw-alias-toast-bg,#353638);color:var(--dsw-alias-toast-label,#fff);box-shadow:var(--oc-elev-panel);font-size:13px;line-height:20px}
.oc-toast-ok > .oc-icon:first-child,.oc-toast-error > .oc-icon:first-child,.oc-toast-info > .oc-icon:first-child{color:inherit}
.oc-toast-x{color:inherit;opacity:.72}
.oc-toast-x:hover{background:rgba(255,255,255,.14);color:inherit}

@media (max-width: 760px){
  .oc-sidebar{width:min(84%,280px);box-shadow:var(--oc-elev-prominent)}
  .oc-scroll-inner{padding:14px 14px 20px}
  .oc-composer-wrap{padding:0 10px 10px}
  .oc-header{height:48px;padding:0 8px 0 6px;gap:6px}
  .oc-model-btn{max-width:160px}
  .oc-dir-chip{max-width:140px}
}
`);
