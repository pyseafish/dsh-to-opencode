// opencode browser API client (source: src/client/api.js)
// Thin fetch wrappers over /api/opencode/*. Every call resolves to the
// unwrapped success payload ({ok:true,...rest}) or rejects with an Error that
// carries .code and .status; the message is always safe to show.

function ocApiError(code, message, status) {
  var error = new Error(message || "Request failed");
  error.name = "OcApiError";
  error.code = code || "UNKNOWN";
  error.status = status || 0;
  error.ocApi = true;
  return error;
}

function ocApiRequest(method, path, body) {
  var verb = method || "GET";
  var url = OC_API_BASE + path;
  var init = {
    method: verb,
    credentials: "same-origin",
    headers: { "accept": "application/json" }
  };
  if (verb !== "GET" && body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body === undefined ? {} : body);
  }
  return fetch(url, init).then(function (response) {
    return response.text().then(function (text) {
      var data = null;
      if (text) {
        try { data = JSON.parse(text); } catch (error) { data = null; }
      }
      if (!data || typeof data !== "object") {
        if (!response.ok) throw ocApiError("HTTP_" + response.status, "Request failed (" + response.status + ")", response.status);
        throw ocApiError("BAD_RESPONSE", "Unexpected response from the OpenCode plugin", response.status);
      }
      if (!response.ok || data.ok === false) {
        var err = data && typeof data.error === "object" && data.error ? data.error : {};
        throw ocApiError(err.code || ("HTTP_" + response.status), err.message || ("Request failed (" + response.status + ")"), response.status);
      }
      return data;
    });
  }, function (error) {
    if (error && error.ocApi) throw error;
    throw ocApiError("NETWORK_ERROR", (error && error.message) || "Network request failed", 0);
  });
}

function ocApiStatus() {
  return ocApiRequest("GET", "/status");
}

function ocApiBootstrap(directory) {
  var query = directory ? ("?directory=" + encodeURIComponent(directory)) : "";
  return ocApiRequest("GET", "/bootstrap" + query);
}

function ocApiSaveSettings(payload) {
  return ocApiRequest("POST", "/settings", payload || {});
}

function ocApiRestartServer() {
  return ocApiRequest("POST", "/server/restart", {});
}

function ocApiListSessions(directory, options) {
  var opts = options || {};
  var payload = { directory: directory || undefined };
  if (opts.all !== false) payload.all = true;
  if (typeof opts.search === "string" && opts.search) payload.search = opts.search;
  return ocApiRequest("POST", "/sessions/list", payload);
}

// Long-poll live events from the host's OpenCode SSE bridge. Resolves to
// { cursor, events, reset, live } or rejects with an AbortError when signal fires.
function ocApiEvents(since, waitMs, signal) {
  var query = "?since=" + encodeURIComponent(String(since || 0)) + "&wait=" + encodeURIComponent(String(waitMs || 15000));
  return fetch(OC_API_BASE + "/events" + query, {
    method: "GET",
    credentials: "same-origin",
    headers: { "accept": "application/json" },
    signal: signal
  }).then(function (response) {
    return response.text().then(function (text) {
      var data = null;
      if (text) { try { data = JSON.parse(text); } catch (error) { data = null; } }
      if (!response.ok || !data || data.ok === false) {
        var err = data && typeof data.error === "object" && data.error ? data.error : {};
        throw ocApiError(err.code || ("HTTP_" + response.status), err.message || ("Request failed (" + response.status + ")"), response.status);
      }
      return data;
    });
  });
}

function ocApiCreateSession(payload) {
  return ocApiRequest("POST", "/sessions/create", payload || {});
}

function ocApiMessages(sessionId) {
  return ocApiRequest("POST", "/sessions/messages", { sessionId: sessionId });
}

function ocApiPrompt(sessionId, text) {
  return ocApiRequest("POST", "/sessions/prompt", { sessionId: sessionId, text: text });
}

function ocApiInterrupt(sessionId) {
  return ocApiRequest("POST", "/sessions/interrupt", { sessionId: sessionId });
}

function ocApiSetModel(sessionId, model) {
  return ocApiRequest("POST", "/sessions/model", { sessionId: sessionId, model: model });
}

function ocApiRenameSession(sessionId, title) {
  return ocApiRequest("POST", "/sessions/rename", { sessionId: sessionId, title: title });
}

function ocApiDeleteSession(sessionId) {
  return ocApiRequest("POST", "/sessions/delete", { sessionId: sessionId });
}

function ocApiKeysRefresh() {
  return ocApiRequest("POST", "/keys/refresh", {});
}

function ocApiKeysSync(provider) {
  return ocApiRequest("POST", "/keys/sync", { provider: provider });
}

function ocApiKeysUse(provider, source) {
  return ocApiRequest("POST", "/keys/use", { provider: provider, source: source });
}

// DSH <-> OpenCode shared conversation interop (Host side routes).
// ocApiInteropLinks() -> { ok, links: { [dshSessionId]: { dshSessionId, sessionId, title, directory, updated, importedAt, sourceUpdatedAt, sourceSeq, messageCount, sourceFileFound, sourceChanged } } }
function ocApiInteropLinks() {
  return ocApiRequest("GET", "/interop/links");
}

// Importing is idempotent: a linked session is returned unless options.force === true.
// Resolves to { ok, linked:true, alreadyLinked, sourceChanged, refreshed, link, session, stats?, backup? }.
function ocApiInteropImport(sessionId, options) {
  var opts = options || {};
  var payload = { sessionId: sessionId };
  if (typeof opts.directory === "string" && opts.directory) payload.directory = opts.directory;
  if (opts.force === true) payload.force = true;
  return ocApiRequest("POST", "/interop/import", payload);
}
