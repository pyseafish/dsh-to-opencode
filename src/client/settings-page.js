// opencode settings section (source: src/client/settings-page.js)
// Rendered into the DSH "settings.section" slot (id "opencode", order 90).

function SettingsSection(props) {
  var lang = props && (props.lang === "zh" || props.lang === "en") ? props.lang : ocI18nLang();
  var t = ocMakeT(props, lang);

  var phaseState = React.useState("loading"); var phase = phaseState[0]; var setPhase = phaseState[1];
  var errorState = React.useState(""); var error = errorState[0]; var setError = errorState[1];
  var serverState = React.useState(null); var server = serverState[0]; var setServer = serverState[1];
  var settingsState = React.useState(null); var settings = settingsState[0]; var setSettings = settingsState[1];
  var formState = React.useState({ cliPath: "", port: "", autoStart: true, defaultDirectory: "", serverHost: "127.0.0.1" });
  var form = formState[0]; var setForm = formState[1];
  var keysState = React.useState(null); var keys = keysState[0]; var setKeys = keysState[1];
  var keysLoadingState = React.useState(false); var keysLoading = keysLoadingState[0]; var setKeysLoading = keysLoadingState[1];
  var keysErrorState = React.useState(""); var keysError = keysErrorState[0]; var setKeysError = keysErrorState[1];
  var keysBusyState = React.useState(""); var keysBusy = keysBusyState[0]; var setKeysBusy = keysBusyState[1];
  var dshCwdState = React.useState(function () { return ocCwdGet() || ""; }); var dshCwd = dshCwdState[0]; var setDshCwd = dshCwdState[1];
  var noticeState = React.useState(null); var notice = noticeState[0]; var setNotice = noticeState[1];
  var savingState = React.useState(false); var saving = savingState[0]; var setSaving = savingState[1];
  var restartingState = React.useState(false); var restarting = restartingState[0]; var setRestarting = restartingState[1];
  var refreshingState = React.useState(false); var refreshing = refreshingState[0]; var setRefreshing = refreshingState[1];

  var mountedRef = React.useRef(true);
  var latestRef = React.useRef({});
  var serverRef = React.useRef(null);
  var dirtyRef = React.useRef(false);
  var keysOpRef = React.useRef("");
  var pollingRef = React.useRef(false);
  var savingRef = React.useRef(false);
  var restartingRef = React.useRef(false);
  var refreshingRef = React.useRef(false);

  serverRef.current = server;

  function formFromSettings(source) {
    var s = source || {};
    return {
      cliPath: s.cliPath ? String(s.cliPath) : "",
      port: s.port !== undefined && s.port !== null && s.port !== "" ? String(s.port) : "",
      autoStart: s.autoStart !== false,
      defaultDirectory: s.defaultDirectory ? String(s.defaultDirectory) : "",
      serverHost: s.serverHost ? String(s.serverHost) : "127.0.0.1"
    };
  }

  var dirty = false;
  if (phase === "ready" && settings) {
    var base = formFromSettings(settings);
    dirty = form.cliPath !== base.cliPath || form.port !== base.port || form.autoStart !== base.autoStart || form.defaultDirectory !== base.defaultDirectory || form.serverHost !== base.serverHost;
  }
  dirtyRef.current = dirty;

  var serverStateKey = server && server.state ? String(server.state) : "stopped";
  if (["starting", "ready", "error", "stopped"].indexOf(serverStateKey) < 0) serverStateKey = "stopped";
  var serverReady = serverStateKey === "ready";

  function patchForm(patch) {
    setForm(function (prev) { return Object.assign({}, prev, patch); });
  }

  async function loadKeys() {
    if (keysOpRef.current) return;
    keysOpRef.current = "refresh";
    if (mountedRef.current) { setKeysBusy("refresh"); setKeysError(""); setKeysLoading(true); }
    try {
      var data = await ocApiKeysRefresh();
      if (mountedRef.current && data && data.keys) setKeys(data.keys);
    } catch (keysErr) {
      if (mountedRef.current) setKeysError(ocStringifyError(keysErr));
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) { setKeysBusy(""); setKeysLoading(false); }
    }
  }

  async function load(opts) {
    var options = opts || {};
    if (!options.silent) setPhase("loading");
    try {
      var status = await ocApiStatus();
      if (!mountedRef.current) return;
      var srv = status && status.server ? status.server : null;
      var stg = status && status.settings ? status.settings : null;
      setServer(srv);
      setSettings(stg);
      if (!options.keepForm && stg) setForm(formFromSettings(stg));
      setError("");
      setPhase("ready");
      if (srv && srv.state === "ready") {
        loadKeys();
      } else {
        setKeys(null);
        setKeysError("");
      }
    } catch (loadErr) {
      if (!mountedRef.current) return;
      if (options.silent) {
        setNotice({ kind: "error", text: t("settings.loadErrorDetail", { message: ocStringifyError(loadErr) }) });
      } else {
        setError(ocStringifyError(loadErr));
        setPhase("error");
      }
    }
  }

  async function reload() {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await load({ silent: true });
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function pollServer() {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      var status = await ocApiStatus();
      if (!mountedRef.current || !status) return;
      var prev = serverRef.current;
      var next = status.server || null;
      if (next) setServer(next);
      if (status.settings) setSettings(status.settings);
      if (next && next.state === "ready" && (!prev || prev.state !== "ready")) {
        if (!dirtyRef.current && status.settings) setForm(formFromSettings(status.settings));
        loadKeys();
      }
    } catch (pollErr) {
      /* keep polling while the server starts */
    } finally {
      pollingRef.current = false;
    }
  }

  async function save() {
    if (savingRef.current) return;
    var portText = String(form.port === undefined || form.port === null ? "" : form.port).trim();
    var portNum = Number(portText);
    if (!/^[0-9]+$/.test(portText) || !isFinite(portNum) || portNum < 1 || portNum > 65535) {
      setNotice({ kind: "error", text: t("settings.portInvalid") });
      return;
    }
    var defaultDir = String(form.defaultDirectory || "").trim();
    if (defaultDir && !ocIsAbsolutePath(defaultDir)) {
      setNotice({ kind: "error", text: t("settings.dirInvalid") });
      return;
    }
    var host = String(form.serverHost || "").trim() || "127.0.0.1";
    savingRef.current = true;
    setSaving(true);
    try {
      var result = await ocApiSaveSettings({
        cliPath: String(form.cliPath || "").trim(),
        port: portNum,
        autoStart: !!form.autoStart,
        defaultDirectory: defaultDir,
        serverHost: host
      });
      if (!mountedRef.current) return;
      if (result && result.settings) {
        setSettings(result.settings);
        setForm(formFromSettings(result.settings));
      }
      if (result && result.server) setServer(result.server);
      var warnings = result && Array.isArray(result.warnings) ? result.warnings : [];
      var restartNeeded = !!(result && result.restartRequired);
      setNotice({
        kind: restartNeeded || warnings.length ? "info" : "ok",
        text: restartNeeded ? t("settings.savedRestart") : t("settings.saved"),
        warnings: warnings
      });
      if (result && result.server && result.server.state === "ready") loadKeys();
    } catch (saveErr) {
      if (mountedRef.current) setNotice({ kind: "error", text: t("settings.saveFailed", { message: ocStringifyError(saveErr) }) });
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  async function restart() {
    if (restartingRef.current) return;
    restartingRef.current = true;
    setRestarting(true);
    try {
      await ocApiRestartServer();
      var attempts = 0;
      var last = null;
      while (mountedRef.current && attempts < 25) {
        await ocDelay(700);
        if (!mountedRef.current) break;
        try {
          var status = await ocApiStatus();
          if (status) {
            last = status;
            if (status.server && status.server.state && status.server.state !== "starting") break;
          }
        } catch (pollErr) { /* keep polling */ }
        attempts++;
      }
      if (!mountedRef.current) return;
      if (last) {
        if (last.server) setServer(last.server);
        if (last.settings) {
          setSettings(last.settings);
          if (!dirtyRef.current) setForm(formFromSettings(last.settings));
        }
        var st = last.server && last.server.state;
        if (st === "ready") {
          setNotice({ kind: "ok", text: t("settings.restarted") });
          loadKeys();
        } else if (st === "error") {
          setNotice({ kind: "error", text: t("settings.restartFailed", { message: (last.server && last.server.error) || t("error.unknown") }) });
        } else {
          setNotice({ kind: "info", text: t("settings.restartNotReady", { message: st || "starting" }) });
        }
      } else {
        setNotice({ kind: "error", text: t("settings.restartFailed", { message: t("error.unknown") }) });
      }
    } catch (restartErr) {
      if (mountedRef.current) setNotice({ kind: "error", text: t("settings.restartFailed", { message: ocStringifyError(restartErr) }) });
    } finally {
      restartingRef.current = false;
      if (mountedRef.current) setRestarting(false);
    }
  }

  async function syncKey(providerId, providerName) {
    if (!providerId || keysOpRef.current) return;
    keysOpRef.current = providerId + ":sync";
    setKeysBusy(providerId + ":sync");
    try {
      var data = await ocApiKeysSync(providerId);
      if (!mountedRef.current) return;
      setKeys(function (prev) { return ocApplyKeysResult(prev, data); });
      setNotice({ kind: "ok", text: t("keys.synced", { provider: providerName || providerId }) });
    } catch (syncErr) {
      if (mountedRef.current) setNotice({ kind: "error", text: t("keys.syncFailed", { message: ocStringifyError(syncErr) }) });
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) setKeysBusy("");
    }
  }

  async function useKey(providerId, source, providerName) {
    if (!providerId || keysOpRef.current) return;
    keysOpRef.current = providerId + ":" + source;
    setKeysBusy(providerId + ":" + source);
    try {
      var data = await ocApiKeysUse(providerId, source);
      if (!mountedRef.current) return;
      setKeys(function (prev) { return ocApplyKeysResult(prev, data); });
      setNotice({ kind: "ok", text: t(source === "dsh" ? "keys.usedDsh" : "keys.usedOpencode", { provider: providerName || providerId }) });
    } catch (useErr) {
      if (mountedRef.current) setNotice({ kind: "error", text: t("keys.useFailed", { message: ocStringifyError(useErr) }) });
    } finally {
      keysOpRef.current = "";
      if (mountedRef.current) setKeysBusy("");
    }
  }

  React.useEffect(function () {
    mountedRef.current = true;
    latestRef.current.load({});
    var off = ocCwdSubscribe(function (value) {
      if (mountedRef.current) setDshCwd(value || "");
    });
    return function () {
      mountedRef.current = false;
      off();
    };
  }, []);

  React.useEffect(function () {
    if (phase !== "ready" || serverStateKey !== "starting") return undefined;
    var timer = setInterval(function () {
      if (typeof document !== "undefined" && document.hidden) return;
      latestRef.current.pollServer();
    }, 900);
    return function () { clearInterval(timer); };
  }, [phase, serverStateKey]);

  latestRef.current = {
    load: load,
    loadKeys: loadKeys,
    pollServer: pollServer
  };

  // ----- shared pieces -----
  var dismissX = function (onClick) {
    return h("button", { type: "button", className: "oc-icon-btn oc-icon-btn-xs", "aria-label": t("status.dismiss"), onClick: onClick }, ocIcon("x", 13));
  };

  var head = h("div", { className: "oc-s-head" },
    h("div", null,
      h("h2", { className: "oc-s-title" }, t("settings.title")),
      h("p", { className: "oc-s-sub" }, t("settings.subtitle"))
    ),
    phase === "ready"
      ? h("button", { type: "button", className: "oc-btn oc-btn-ghost oc-btn-sm", disabled: refreshing || saving || restarting, onClick: reload },
          ocIcon("refresh", 13, refreshing ? "oc-spin" : ""), h("span", null, t("settings.refresh"))
        )
      : null
  );

  if (phase === "loading") {
    return h("div", { className: "oc-s-root" },
      head,
      h("div", { className: "oc-s-loading" }, h("span", { className: "oc-spinner oc-spinner-sm" }), h("span", null, t("settings.loading")))
    );
  }

  if (phase === "error") {
    return h("div", { className: "oc-s-root" },
      head,
      h("div", { className: "oc-s-error" },
        h(OcErrorBlock, {
          title: t("settings.loadError"),
          text: error || t("error.unknown"),
          onRetry: function () { load({}); },
          retryLabel: t("settings.retry"),
          t: t
        })
      )
    );
  }

  var noticeBlock = notice
    ? h("div", { className: "oc-s-notice is-" + (notice.kind || "info"), role: "status" },
        ocIcon(notice.kind === "ok" ? "check" : notice.kind === "error" ? "alert" : "info", 15),
        h("div", { className: "oc-s-notice-body" },
          h("div", { className: "oc-s-notice-text" }, notice.text),
          notice.warnings && notice.warnings.length
            ? h("div", null,
                h("div", { className: "oc-s-notice-sub" }, t("settings.warnings")),
                h("ul", { className: "oc-s-notice-list" }, notice.warnings.map(function (item, index) {
                  return h("li", { key: "w" + index }, String(item));
                }))
              )
            : null
        ),
        h("button", { type: "button", className: "oc-s-notice-x", "aria-label": t("status.dismiss"), onClick: function () { setNotice(null); } }, ocIcon("x", 12))
      )
    : null;

  function field(control, hintNode) {
    return h("div", { className: "oc-s-field" }, control, hintNode || null);
  }

  var cliHint = settings && settings.cliFound
    ? h("div", { className: "oc-s-hint is-ok" }, ocIcon("check", 12), h("span", null, t("settings.cliFound")))
    : h("div", { className: "oc-s-hint is-warn" }, ocIcon("alert", 12), h("span", null, t("settings.cliMissing")));

  var statusBadge = h("span", { className: "oc-s-badge is-" + serverStateKey },
    h("span", { className: "oc-s-badge-dot" }),
    h("span", null, t("status." + serverStateKey))
  );

  var statusDescNode = server && server.error
    ? h("div", { className: "oc-s-note is-error" }, String(server.error))
    : null;

  var serverCard = h("section", { className: "oc-s-card" },
    h("div", { className: "oc-s-card-head" },
      h("div", { className: "oc-s-card-title" }, t("settings.card.server")),
      h("div", { className: "oc-s-card-desc" }, t("settings.card.serverDesc"))
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.status")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.statusDesc")),
        statusDescNode
      ),
      h("div", { className: "oc-s-row-control" },
        statusBadge,
        h("button", { type: "button", className: "oc-btn oc-btn-secondary oc-btn-sm", disabled: restarting || saving, onClick: restart },
          restarting ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("refresh", 13, ""),
          h("span", null, restarting ? t("settings.restarting") : t("settings.restart"))
        )
      )
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.cliPath")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.cliPathDesc"))
      ),
      h("div", { className: "oc-s-row-control" },
        field(h("input", {
          className: "oc-s-input is-mono",
          value: form.cliPath,
          placeholder: t("settings.cliPlaceholder"),
          spellCheck: false,
          autoComplete: "off",
          "aria-label": t("settings.row.cliPath"),
          onChange: function (event) { patchForm({ cliPath: event.target.value }); }
        }), cliHint)
      )
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.port")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.portDesc"))
      ),
      h("div", { className: "oc-s-row-control" },
        h("input", {
          className: "oc-s-input is-port",
          value: form.port,
          inputMode: "numeric",
          autoComplete: "off",
          "aria-label": t("settings.row.port"),
          onChange: function (event) { patchForm({ port: event.target.value }); }
        })
      )
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.host")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.hostDesc"))
      ),
      h("div", { className: "oc-s-row-control" },
        h("input", {
          className: "oc-s-input is-mono",
          value: form.serverHost,
          placeholder: "127.0.0.1",
          spellCheck: false,
          autoComplete: "off",
          "aria-label": t("settings.row.host"),
          onChange: function (event) { patchForm({ serverHost: event.target.value }); }
        })
      )
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.autoStart")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.autoStartDesc"))
      ),
      h("div", { className: "oc-s-row-control" },
        h(OcSwitch, {
          checked: !!form.autoStart,
          label: t("settings.row.autoStart"),
          t: t,
          onChange: function (next) { patchForm({ autoStart: !!next }); }
        })
      )
    ),
    h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, t("settings.row.defaultDir")),
        h("div", { className: "oc-s-row-desc" }, t("settings.row.defaultDirDesc"))
      ),
      h("div", { className: "oc-s-row-control" },
        field(h("input", {
          className: "oc-s-input is-mono",
          value: form.defaultDirectory,
          placeholder: t("settings.defaultDirPlaceholder"),
          spellCheck: false,
          autoComplete: "off",
          "aria-label": t("settings.row.defaultDir"),
          onChange: function (event) { patchForm({ defaultDirectory: event.target.value }); }
        }),
          h("div", { className: "oc-s-field-actions" },
            h("button", {
              type: "button",
              className: "oc-btn oc-btn-secondary oc-btn-sm",
              disabled: !dshCwd,
              title: dshCwd || t("dir.noCurrent"),
              onClick: function () { if (dshCwd) patchForm({ defaultDirectory: dshCwd }); }
            }, ocIcon("folder", 13), h("span", null, t("settings.useWorkspace")))
          )
        )
      )
    )
  );

  function pathRow(label, value) {
    var text = value || t("settings.notSet");
    return h("div", { className: "oc-s-row" },
      h("div", { className: "oc-s-row-main" },
        h("div", { className: "oc-s-row-label" }, label)
      ),
      h("div", { className: "oc-s-path-row" },
        h("code", { className: "oc-s-code", title: text }, text),
        h(OcCopyButton, { text: text, label: false, t: t })
      )
    );
  }

  var resolved = settings && settings.resolved ? settings.resolved : {};
  var resolvedCli = resolved.cliPath || (settings && settings.cliPath) || t("settings.auto");
  var resolvedStateDir = resolved.stateDir || (settings && settings.stateDir) || t("settings.notSet");
  var patchPath = (settings && settings.profilePatchPath) || t("settings.notSet");
  var resolvedPatch = resolved.patchPath || t("settings.notSet");

  var pathsCard = h("section", { className: "oc-s-card" },
    h("div", { className: "oc-s-card-head" },
      h("div", { className: "oc-s-card-title" }, t("settings.card.paths")),
      h("div", { className: "oc-s-card-desc" }, t("settings.card.pathsDesc"))
    ),
    pathRow(t("settings.row.resolvedCli"), resolvedCli),
    pathRow(t("settings.row.stateDir"), resolvedStateDir),
    pathRow(t("settings.row.patchPath"), patchPath),
    pathRow(t("settings.row.resolvedPatch"), resolvedPatch)
  );

  var keysCard = h("section", { className: "oc-s-card" },
    h("div", { className: "oc-s-card-head" },
      h("div", { className: "oc-s-card-title" }, t("settings.card.keys")),
      h("div", { className: "oc-s-card-desc" }, t("settings.card.keysDesc"))
    ),
    h("div", { className: "oc-s-keys" },
      serverReady
        ? h(OcKeysPanel, {
            keys: keys,
            loading: keysLoading,
            error: keysError,
            busyKey: keysBusy,
            needServer: false,
            onRefresh: loadKeys,
            onSync: syncKey,
            onUse: useKey,
            t: t,
            compact: false
          })
        : h("div", { className: "oc-keys-note" }, ocIcon("server", 14), h("span", null, t("settings.keysUnavailable")))
    )
  );

  var actionsBar = h("div", { className: "oc-s-actions" },
    h("div", { className: "oc-s-actions-left" },
      dirty ? h("span", { className: "oc-s-dirty-dot" }) : null,
      h("span", null, dirty ? t("settings.unsaved") : "")
    ),
    h("button", {
      type: "button",
      className: "oc-btn oc-btn-ghost oc-btn-sm",
      disabled: !dirty || saving || restarting,
      onClick: function () { if (settings) setForm(formFromSettings(settings)); }
    }, ocIcon("refresh", 13), h("span", null, t("settings.discard"))),
    h("button", {
      type: "button",
      className: "oc-btn oc-btn-primary oc-btn-sm",
      disabled: !dirty || saving || restarting,
      onClick: save
    },
      saving ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("check", 13),
      h("span", null, saving ? t("settings.saving") : t("settings.save"))
    )
  );

  return h("div", { className: "oc-s-root" },
    head,
    noticeBlock,
    serverCard,
    pathsCard,
    keysCard,
    actionsBar,
    h("div", { className: "oc-s-footer" }, t("settings.footer"))
  );
}

ocAddStyles(`
.oc-s-root{--oc-brand:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6);--oc-brand-strong:#3565d6;--oc-bg:var(--dsw-alias-bg-base,#ffffff);--oc-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);--oc-bg-2:var(--dsw-alias-bg-layer-2,#f7f8fa);--oc-bg-3:var(--dsw-alias-bg-module-platform,#eef0f4);--oc-border:var(--dsw-alias-border-l1,rgba(15,23,42,.08));--oc-border-2:var(--dsw-alias-border-l2,rgba(15,23,42,.14));--oc-text:var(--dsw-alias-label-primary,#1c1f24);--oc-text-2:var(--dsw-alias-label-secondary,#5f6672);--oc-text-3:var(--dsw-alias-label-tertiary,#8a919c);--oc-hover:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.05));--oc-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,rgba(15,23,42,.06));--oc-ok:var(--dsw-alias-state-success-primary,#2e9e5b);--oc-warn:var(--dsw-alias-state-warn-primary,#c78a1f);--oc-err:var(--dsw-alias-state-error-primary,#e5484d);--oc-code-bg:var(--dsw-alias-markdown-code-block,#f4f5f7);--oc-mono:ui-monospace,SFMono-Regular,"Cascadia Code",Menlo,Consolas,"Liberation Mono",monospace;--oc-radius:var(--dsw-radius-md,12px);--oc-radius-sm:var(--dsw-radius-sm,8px);--oc-radius-panel:var(--dsw-radius-panel,16px);color:var(--oc-text);font-size:13px;line-height:1.45;max-width:720px;width:100%;margin:0 auto;padding:4px 2px 36px;box-sizing:border-box;font-family:inherit}
.oc-s-root *,.oc-s-root *:before,.oc-s-root *:after{box-sizing:border-box}
.oc-s-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:4px 2px 16px}
.oc-s-title{margin:0;font-size:18px;font-weight:650;letter-spacing:-.01em}
.oc-s-sub{margin:4px 0 0;font-size:13px;color:var(--oc-text-2);line-height:1.5}
.oc-s-card{background:var(--oc-bg-2);border:0.5px solid var(--oc-border);border-radius:var(--oc-radius-panel,16px);margin-bottom:14px;overflow:hidden}
.oc-s-card-head{padding:14px 16px 12px}
.oc-s-card-title{font-size:14px;font-weight:600}
.oc-s-card-desc{font-size:12px;color:var(--oc-text-2);margin-top:2px;line-height:1.5}
.oc-s-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 16px;border-top:0.5px solid var(--oc-border);min-height:56px}
.oc-s-row-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.oc-s-row-label{font-size:14px;color:var(--oc-text);line-height:1.35}
.oc-s-row-desc{font-size:12px;color:var(--oc-text-2);line-height:1.45}
.oc-s-row-control{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;max-width:72%;min-width:0}
.oc-s-field{display:flex;flex-direction:column;align-items:flex-end;gap:5px;min-width:0;max-width:100%}
.oc-s-field-actions{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.oc-s-input{height:32px;padding:0 10px;border-radius:var(--oc-radius-sm,8px);border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text);font-family:inherit;font-size:13px;outline:none;min-width:0;width:280px;max-width:100%;transition:border-color .15s ease,box-shadow .15s ease}
.oc-s-input:focus{border-color:var(--oc-brand);box-shadow:0 0 0 2px rgba(65,118,230,.16)}
.oc-s-input.is-mono{font-family:var(--oc-mono);font-size:12px}
.oc-s-input.is-port{width:110px}
.oc-s-input::placeholder{color:var(--oc-text-3)}
.oc-s-hint{display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--oc-text-3);line-height:1.4}
.oc-s-hint.is-ok{color:var(--oc-ok)}
.oc-s-hint.is-warn{color:var(--oc-warn)}
.oc-s-hint .oc-icon{flex:none}
.oc-s-badge{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:500;border:0.5px solid var(--oc-border);background:var(--oc-bg-1);color:var(--oc-text-2);white-space:nowrap}
.oc-s-badge-dot{width:7px;height:7px;border-radius:50%;background:var(--oc-text-3);flex:none}
.oc-s-badge.is-ready{color:var(--oc-ok);border-color:rgba(46,158,91,.32);background:rgba(46,158,91,.08)}
.oc-s-badge.is-ready .oc-s-badge-dot{background:var(--oc-ok)}
.oc-s-badge.is-error{color:var(--oc-err);border-color:rgba(229,72,77,.3);background:rgba(229,72,77,.07)}
.oc-s-badge.is-error .oc-s-badge-dot{background:var(--oc-err)}
.oc-s-badge.is-starting{color:var(--oc-warn);border-color:rgba(199,138,31,.35);background:rgba(199,138,31,.08)}
.oc-s-badge.is-starting .oc-s-badge-dot{background:var(--oc-warn);animation:oc-pulse 1.1s ease-in-out infinite}
.oc-s-note{font-size:11.5px;color:var(--oc-text-3);line-height:1.5;word-break:break-word}
.oc-s-note.is-error{color:var(--oc-err);font-family:var(--oc-mono);font-size:11.5px;margin-top:2px;word-break:break-word}
.oc-s-code{font-family:var(--oc-mono);font-size:11.5px;color:var(--oc-text);background:var(--oc-bg-1);border:0.5px solid var(--oc-border);border-radius:7px;padding:5px 8px;word-break:break-all;max-width:100%;line-height:1.5}
.oc-s-path-row{display:flex;align-items:center;gap:6px;max-width:72%;min-width:0;justify-content:flex-end;flex-wrap:wrap}
.oc-s-notice{display:flex;align-items:flex-start;gap:8px;padding:9px 12px;border-radius:9px;font-size:12.5px;line-height:1.5;margin-bottom:14px;border:0.5px solid transparent}
.oc-s-notice > .oc-icon{flex:none;margin-top:1px}
.oc-s-notice-body{flex:1;min-width:0}
.oc-s-notice.is-ok{background:rgba(46,158,91,.1);border-color:rgba(46,158,91,.28);color:var(--oc-text)}
.oc-s-notice.is-ok > .oc-icon{color:var(--oc-ok)}
.oc-s-notice.is-error{background:rgba(229,72,77,.09);border-color:rgba(229,72,77,.28);color:var(--oc-text)}
.oc-s-notice.is-error > .oc-icon{color:var(--oc-err)}
.oc-s-notice.is-info{background:rgba(65,118,230,.08);border-color:rgba(65,118,230,.25);color:var(--oc-text)}
.oc-s-notice.is-info > .oc-icon{color:var(--oc-brand)}
.oc-s-notice-sub{font-size:11.5px;font-weight:600;color:var(--oc-text-2);margin-top:5px}
.oc-s-notice-list{margin:2px 0 0;padding:0 0 0 16px;font-size:12px;color:var(--oc-text-2)}
.oc-s-notice-list li{margin:1px 0}
.oc-s-notice-x{flex:none;width:22px;height:22px;border-radius:6px;border:0;background:transparent;color:var(--oc-text-3);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.oc-s-notice-x:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-s-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:4px 2px 0}
.oc-s-actions-left{margin-right:auto;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--oc-text-3);min-height:20px}
.oc-s-dirty-dot{width:7px;height:7px;border-radius:50%;background:var(--oc-warn);flex:none}
.oc-s-footer{padding:14px 2px 0;font-size:11.5px;color:var(--oc-text-3);line-height:1.55}
.oc-s-loading{display:flex;align-items:center;gap:8px;padding:28px 4px;font-size:13px;color:var(--oc-text-2)}
.oc-s-error{padding:18px 2px}
.oc-s-keys{padding:2px 16px 16px}
.oc-s-keys .oc-keys-panel{background:var(--oc-bg-1);border:0.5px solid var(--oc-border);border-radius:12px;padding:12px}
@media (max-width: 640px){
  .oc-s-row{flex-direction:column;align-items:stretch;gap:8px}
  .oc-s-row-control,.oc-s-path-row{max-width:100%;justify-content:flex-start}
  .oc-s-field{align-items:flex-start}
  .oc-s-input{width:100%}
  .oc-s-input.is-port{width:140px}
  .oc-s-field-actions{justify-content:flex-start}
}
`);
