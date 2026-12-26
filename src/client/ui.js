// opencode shared UI (source: src/client/ui.js)
// Presentational pieces shared by the main panel and the settings section:
// markdown rendering, reasoning/tool cards, credential panel, toasts, etc.

// ---------- generic helpers ----------

function ocStringifyError(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    if (typeof value.message === "string" && value.message) return value.message;
    if (value.data && typeof value.data.message === "string" && value.data.message) return value.data.message;
    if (value.error && typeof value.error.message === "string" && value.error.message) return value.error.message;
    if (value.error && typeof value.error === "string") return value.error;
    if (typeof value.name === "string" && value.name && !value.message) return value.name;
    try {
      var json = JSON.stringify(value);
      if (json && json !== "{}") return json;
    } catch (error) { /* ignore */ }
    return String(value);
  }
  return String(value);
}

function ocTrimText(value, max) {
  var text = String(value === null || value === undefined ? "" : value).replace(/\s+/g, " ").trim();
  if (max && text.length > max) return text.slice(0, max - 1) + "…";
  return text;
}

function ocAssistantErrorText(err) {
  if (!err) return "";
  if (typeof err === "string") return err;
  var base = (typeof err.message === "string" && err.message) || err.type || "Error";
  if (err.status && String(base).indexOf(String(err.status)) < 0) base = String(base) + " (" + err.status + ")";
  var detail = "";
  try {
    if (err.response && err.response.body !== undefined && err.response.body !== null && err.response.body !== "") {
      detail = typeof err.response.body === "string" ? err.response.body : ocStringifyError(err.response.body);
    }
  } catch (error) { /* ignore */ }
  detail = ocTrimText(detail, 320);
  if (detail && detail !== base && String(base).indexOf(detail) < 0) return String(base) + ": " + detail;
  return String(base);
}

function ocSafeUrl(value) {
  var url = String(value === null || value === undefined ? "" : value).trim();
  if (/^https?:\/\//i.test(url)) return url;
  if (/^mailto:/i.test(url)) return url;
  return "";
}

function ocTrimBareUrl(value) {
  var url = String(value || "");
  var trailing = /[.,;:!?]+$/.exec(url);
  if (trailing) url = url.slice(0, url.length - trailing[0].length);
  while (/[)\]]$/.test(url)) {
    var opens = (url.match(/\(/g) || []).length;
    var closes = (url.match(/\)/g) || []).length;
    if (closes > opens) url = url.slice(0, -1);
    else break;
  }
  return url;
}

// ---------- clipboard ----------

function ocLegacyCopy(text) {
  try {
    if (typeof document === "undefined" || !document.body) return false;
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (error) { ok = false; }
    document.body.removeChild(area);
    return ok;
  } catch (error) {
    return false;
  }
}

function ocCopyText(text) {
  var value = String(text === null || text === undefined ? "" : text);
  return new Promise(function (resolve) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(value).then(function () { resolve(true); }, function () { resolve(ocLegacyCopy(value)); });
        return;
      }
    } catch (error) { /* fall through */ }
    resolve(ocLegacyCopy(value));
  });
}

function OcCopyButton(props) {
  var t = props.t || ocI18nFallback;
  var copiedState = React.useState(false);
  var copied = copiedState[0];
  var setCopied = copiedState[1];
  var timerRef = React.useRef(null);
  React.useEffect(function () {
    return function () { if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);
  function onClick(event) {
    if (event) { event.preventDefault(); event.stopPropagation(); }
    ocCopyText(props.text || "").then(function (ok) {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(function () { setCopied(false); }, 1400);
    });
  }
  var label = props.label === false ? "" : (copied ? t("common.copied") : (props.label || t("common.copy")));
  return h("button", {
    type: "button",
    className: ocCls("oc-copy-btn", props.className, copied && "is-copied"),
    title: copied ? t("common.copied") : (props.title || t("common.copy")),
    "aria-label": copied ? t("common.copied") : (props.title || t("common.copy")),
    onClick: onClick
  }, ocIcon(copied ? "check" : "copy", 13), label ? h("span", null, label) : null);
}

// ---------- markdown ----------

var OC_INLINE_RE = /(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>"')]+)/g;

function ocRenderInline(text, keyPrefix, t) {
  var src = String(text === null || text === undefined ? "" : text);
  if (!src) return [];
  var out = [];
  var last = 0;
  var count = 0;
  var match;
  var safe;
  // One regex instance per call: the inline parser recurses for **bold** / *italic*,
  // so a shared global regex would have its lastIndex reset by the recursive call
  // and re-match the same token forever (until the 600-token safety cap).
  var re = new RegExp(OC_INLINE_RE.source, "g");
  while ((match = re.exec(src))) {
    var token = match[0];
    if (match.index > last) out.push(src.slice(last, match.index));
    var key = keyPrefix + "-t" + (count++);
    var first = token.charAt(0);
    var lastCh = token.charAt(token.length - 1);
    if (first === "\x60" && lastCh === "\x60" && token.length >= 2) {
      out.push(h("code", { key: key, className: "oc-inline-code" }, token.slice(1, -1)));
    } else if (token.length >= 4 && token.slice(0, 2) === "**" && token.slice(-2) === "**") {
      out.push(h("strong", { key: key }, ocRenderInline(token.slice(2, -2), key, t)));
    } else if (first === "*" && lastCh === "*" && token.length >= 3) {
      out.push(h("em", { key: key }, ocRenderInline(token.slice(1, -1), key, t)));
    } else if (first === "[") {
      var link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (link) {
        safe = ocSafeUrl(link[2]);
        if (safe) out.push(h("a", { key: key, href: safe, target: "_blank", rel: "noopener noreferrer" }, link[1]));
        else out.push(link[1]);
      } else out.push(token);
    } else {
      var url = ocTrimBareUrl(token);
      var tail = token.slice(url.length);
      safe = ocSafeUrl(url);
      if (safe) {
        out.push(h("a", { key: key, href: safe, target: "_blank", rel: "noopener noreferrer" }, url));
        if (tail) out.push(tail);
      } else out.push(token);
    }
    last = match.index + token.length;
    if (count > 600) { out.push(src.slice(last)); last = src.length; break; }
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

function ocWithCaret(nodes) {
  var caret = h("span", { key: "oc-caret", className: "oc-caret" });
  if (!nodes.length) return [h("p", { key: "oc-caret-p", className: "oc-md-p" }, caret)];
  var lastNode = nodes[nodes.length - 1];
  if (lastNode && lastNode.type === "p" && lastNode.props && Array.isArray(lastNode.props.children)) {
    var kids = lastNode.props.children.slice();
    kids.push(caret);
    var copy = nodes.slice();
    copy[copy.length - 1] = h("p", { key: lastNode.key, className: "oc-md-p" }, kids);
    return copy;
  }
  var out = nodes.slice();
  out.push(h("p", { key: "oc-caret-p", className: "oc-md-p" }, caret));
  return out;
}

function ocParseBlocks(text, keyPrefix, t) {
  var lines = String(text === null || text === undefined ? "" : text).replace(/\r\n?/g, "\n").split("\n");
  var nodes = [];
  var i = 0;
  var n = 0;
  function kp() { return keyPrefix + "-b" + (n++); }
  function isListLine(line) { return /^\s{0,3}([-*+]|\d+[.)])\s+/.test(line); }
  function isFence(line) { return /^\s*\x60{3}/.test(line); }
  function isHeading(line) { return /^(#{1,6})\s+/.test(line); }
  function isQuote(line) { return /^\s{0,3}>\s?/.test(line); }
  function isRule(line) { return /^\s*([-*_])(\s*\1){2,}\s*$/.test(line); }
  while (i < lines.length) {
    var line = lines[i];
    if (!line.trim()) { i++; continue; }
    var fence = /^\s*\x60{3}\s*([\w.+#-]*)\s*$/.exec(line);
    if (fence) {
      var lang = fence[1] || "";
      var buffer = [];
      i++;
      var closed = false;
      while (i < lines.length) {
        if (/^\s*\x60{3}\s*$/.test(lines[i])) { closed = true; i++; break; }
        buffer.push(lines[i]);
        i++;
      }
      nodes.push(h(OcCodeBlock, { key: kp(), code: buffer.join("\n"), lang: lang, streaming: !closed, t: t }));
      continue;
    }
    var heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      var level = Math.min(6, heading[1].length);
      nodes.push(h("h" + level, { key: kp(), className: "oc-md-h oc-md-h" + level }, ocRenderInline(heading[2], kp(), t)));
      i++;
      continue;
    }
    if (isRule(line)) {
      nodes.push(h("hr", { key: kp(), className: "oc-md-hr" }));
      i++;
      continue;
    }
    if (isQuote(line)) {
      var quoteLines = [];
      while (i < lines.length && isQuote(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i++;
      }
      nodes.push(h("blockquote", { key: kp(), className: "oc-md-quote" }, ocParseBlocks(quoteLines.join("\n"), kp(), t)));
      continue;
    }
    if (isListLine(line)) {
      var ordered = /^\s{0,3}\d/.test(line);
      var itemRe = ordered ? /^\s{0,3}\d+[.)]\s+(.*)$/ : /^\s{0,3}[-*+]\s+(.*)$/;
      var items = [];
      while (i < lines.length) {
        var itemMatch = itemRe.exec(lines[i]);
        if (itemMatch) {
          var itemLines = [itemMatch[1]];
          i++;
          while (i < lines.length && lines[i].trim() && !isListLine(lines[i]) && !isFence(lines[i]) && !isHeading(lines[i]) && !isQuote(lines[i])) {
            itemLines.push(lines[i].replace(/^\s{1,4}/, ""));
            i++;
          }
          items.push(itemLines);
        } else if (!lines[i].trim()) {
          var peek = i + 1;
          while (peek < lines.length && !lines[peek].trim()) peek++;
          if (peek < lines.length && itemRe.test(lines[peek])) i = peek;
          else break;
        } else break;
      }
      var listChildren = [];
      for (var li = 0; li < items.length; li++) {
        var itemKids = [];
        for (var ci = 0; ci < items[li].length; ci++) {
          if (ci > 0) itemKids.push(h("br", { key: "br" + ci }));
          itemKids = itemKids.concat(ocRenderInline(items[li][ci], kp() + "-li" + li + "-" + ci, t));
        }
        listChildren.push(h("li", { key: kp() }, itemKids));
      }
      nodes.push(h(ordered ? "ol" : "ul", { key: kp(), className: "oc-md-list" }, listChildren));
      continue;
    }
    var para = [];
    while (i < lines.length && lines[i].trim() && !isFence(lines[i]) && !isHeading(lines[i]) && !isListLine(lines[i]) && !isQuote(lines[i]) && !isRule(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    if (!para.length) { para.push(lines[i]); i++; }
    var paraKids = [];
    for (var pi = 0; pi < para.length; pi++) {
      if (pi > 0) paraKids.push(h("br", { key: "pbr" + pi }));
      paraKids = paraKids.concat(ocRenderInline(para[pi], kp() + "-p" + pi, t));
    }
    nodes.push(h("p", { key: kp(), className: "oc-md-p" }, paraKids));
  }
  return nodes;
}

// DSH's MarkdownText has two prop contracts depending on the host build:
// - the runtime platform module takes `labels` and dereferences
//   labels.code.copyLabel / copiedLabel / toolbarLabels and labels.footnotes;
//   if labels is missing any fenced code block throws "reading 'code'".
// - the newer ui-primitives package takes `codeLabels` = { copyLabel, copiedLabel }.
// Pass both shapes so either host renders without crashing.
function ocMarkdownLabels(lang) {
  var copyLabel = ocI18nT("chat.copyCode", null, lang);
  var copiedLabel = ocI18nT("chat.copied", null, lang);
  return {
    footnotes: ocI18nT("chat.footnotes", null, lang),
    code: {
      copyLabel: copyLabel,
      copiedLabel: copiedLabel,
      toolbarLabels: {
        codeLabel: ocI18nT("chat.codeLabel", null, lang),
        wrapLabel: ocI18nT("chat.wrapLabel", null, lang),
        unwrapLabel: ocI18nT("chat.unwrapLabel", null, lang)
      }
    }
  };
}

function OcMarkdown(props) {
  var t = props.t || ocI18nFallback;
  var text = props.text || "";
  var lang = props.lang === "zh" ? "zh" : (props.lang === "en" ? "en" : ocI18nLang());
  // Reuse DSH's native markdown renderer (GFM + code highlighting + math)
  // when the host provides ui-primitives; fall back to the bundled renderer.
  var DshMarkdown = ocDshComponent("MarkdownText");
  var labels = React.useMemo(function () {
    return ocMarkdownLabels(lang);
  }, [lang]);
  var codeLabels = React.useMemo(function () {
    return { copyLabel: labels.code.copyLabel, copiedLabel: labels.code.copiedLabel };
  }, [labels]);
  var fallbackNodes = React.useMemo(function () {
    if (DshMarkdown) return null;
    return ocParseBlocks(text, "md", t);
  }, [text, t, DshMarkdown]);
  if (DshMarkdown) {
    return h("div", { className: ocCls("oc-md", "oc-md-dsh", props.className), "data-oc-dsh-markdown": "1" },
      h(DshMarkdown, {
        text: text,
        streaming: !!props.streaming,
        labels: labels,
        codeLabels: codeLabels
      })
    );
  }
  var nodes = fallbackNodes || [];
  if (props.caret) nodes = ocWithCaret(nodes);
  return h("div", { className: ocCls("oc-md", props.className) }, nodes);
}

function OcCodeBlock(props) {
  var t = props.t || ocI18nFallback;
  var code = props.code || "";
  var lang = props.lang || "";
  return h("div", { className: ocCls("oc-codeblock", props.streaming && "is-streaming") },
    h("div", { className: "oc-codeblock-head" },
      h("span", { className: "oc-codeblock-lang" }, lang || "code"),
      h(OcCopyButton, { text: code, label: false, t: t })
    ),
    h("pre", null, h("code", null, code))
  );
}

// ---------- reasoning ----------

function OcReasoning(props) {
  var t = props.t || ocI18nFallback;
  var part = props.part || {};
  var time = part.time || {};
  var completedAt = ocToMs(time.completed || time.completedAt || 0);
  var createdAt = ocToMs(time.created || time.createdAt || 0);
  var completed = !!completedAt;
  var openState = React.useState(!completed);
  var open = openState[0];
  var setOpen = openState[1];
  React.useEffect(function () { setOpen(!completed); }, [completed]);
  var text = typeof part.text === "string" ? part.text : "";
  var duration = "";
  if (completedAt && createdAt) {
    var seconds = Math.max(0, Math.round((completedAt - createdAt) / 1000));
    duration = seconds + "s";
  }
  return h("div", { className: ocCls("oc-reasoning", open && "is-open") },
    h("button", {
      type: "button",
      className: "oc-reasoning-head",
      "aria-expanded": open ? "true" : "false",
      onClick: function () { setOpen(!open); }
    },
      ocIcon(open ? "chevronDown" : "chevronRight", 13),
      ocIcon("sparkle", 13),
      h("span", { className: "oc-reasoning-label" }, completed ? t("reason.label") : t("reason.thinking")),
      !completed ? h("span", { className: "oc-dots" }, h("i"), h("i"), h("i")) : null,
      duration ? h("span", { className: "oc-reasoning-dur" }, duration) : null
    ),
    open && text ? h("div", { className: "oc-reasoning-body" }, text) : null
  );
}

// ---------- tool calls ----------

function ocToolState(part) {
  var state = part && part.state && typeof part.state === "object" ? part.state : {};
  var status = state.status || "pending";
  if (["streaming", "running", "completed", "error"].indexOf(status) < 0) status = "pending";
  return { status: status, state: state };
}

function ocToolInputText(state) {
  if (!state) return "";
  var input = state.input;
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input;
  try { return JSON.stringify(input, null, 2); } catch (error) { return String(input); }
}

function ocToolOutputText(state, t) {
  if (!state) return "";
  var parts = [];
  var content = state.content;
  if (Array.isArray(content)) {
    for (var i = 0; i < content.length; i++) {
      var item = content[i];
      if (item === null || item === undefined) continue;
      if (typeof item === "string") { parts.push(item); continue; }
      if (typeof item !== "object") { parts.push(String(item)); continue; }
      if (item.type === "text" && typeof item.text === "string") { parts.push(item.text); continue; }
      if (item.type === "file") {
        parts.push(t("tool.file", { name: item.name || item.path || item.uri || "?" }));
        continue;
      }
      if (typeof item.text === "string") { parts.push(item.text); continue; }
      try { parts.push(JSON.stringify(item, null, 2)); } catch (error) { /* ignore */ }
    }
  } else if (typeof content === "string") {
    parts.push(content);
  }
  if (!parts.length && state.output !== undefined && state.output !== null) {
    if (typeof state.output === "string") parts.push(state.output);
    else {
      try { parts.push(JSON.stringify(state.output, null, 2)); } catch (error) { /* ignore */ }
    }
  }
  return parts.join("\n").trim();
}

function ocToolSummary(state) {
  if (!state) return "";
  var input = state.input;
  if (typeof input === "string") return ocTrimText(input, 76);
  if (input && typeof input === "object") {
    var fields = ["command", "cmd", "filePath", "file_path", "path", "file", "description", "query", "pattern", "url", "target", "prompt", "title"];
    for (var i = 0; i < fields.length; i++) {
      var value = input[fields[i]];
      if (typeof value === "string" && value.trim()) return ocTrimText(value, 76);
      if (Array.isArray(value) && value.length) {
        var joined = value.slice(0, 4).join(" ");
        if (joined.trim()) return ocTrimText(joined, 76);
      }
    }
  }
  return "";
}

var OC_TOOL_STATUS_KEYS = {
  pending: "tool.status.pending",
  streaming: "tool.status.streaming",
  running: "tool.status.running",
  completed: "tool.status.completed",
  error: "tool.status.error"
};

// DSH's TerminalBlock requires a complete labels object (the host bundle has
// no built-in default): every key the card formats must be present.
function ocTerminalLabels(t) {
  return {
    signal: function (signal) { return t("tool.signal", { signal: String(signal) }); },
    exitCode: function (code) { return t("tool.exitCode", { code: String(code) }); },
    commandLine: function (line) { return t("tool.commandLine", { line: String(line) }); },
    noExitCode: t("tool.noExitCode"),
    running: t("tool.status.running"),
    failed: t("tool.status.error"),
    done: t("tool.status.completed"),
    copy: t("chat.copyCode"),
    copied: t("chat.copied"),
    noOutput: t("tool.empty"),
    collapseAria: t("tool.collapse"),
    collapse: t("tool.collapse"),
    expandAria: function (hidden) { return t("tool.expandAria", { count: String(hidden) }); },
    expand: function (hidden) { return t("tool.expand", { count: String(hidden) }); }
  };
}

function OcToolCard(props) {
  var t = props.t || ocI18nFallback;
  var part = props.part || {};
  var info = ocToolState(part);
  var status = info.status;
  var state = info.state;
  var openState = React.useState(status === "error");
  var open = openState[0];
  var setOpen = openState[1];
  React.useEffect(function () {
    if (status === "error") setOpen(true);
  }, [status]);
  var name = part.name || "tool";
  var summary = ocToolSummary(state);
  var inputText = ocToolInputText(state);
  var outputText = ocToolOutputText(state, t);
  var errorText = state.error ? ocStringifyError(state.error) : "";
  var glyph = status === "streaming" || status === "running"
    ? h("span", { className: "oc-spinner oc-spinner-sm" })
    : ocIcon(status === "completed" ? "check" : status === "error" ? "alert" : "clock", 14);
  var body = null;
  if (open) {
    var sections = [];
    var Terminal = ocDshComponent("TerminalBlock");
    var Code = ocDshComponent("CodeBlock");
    var Json = ocDshComponent("JsonBlock");
    var inputObj = state.input && typeof state.input === "object" ? state.input : null;
    var isShell = /^(shell|bash|pwsh|powershell|terminal|exec|run_command|execute)$/i.test(name) || !!(inputObj && typeof inputObj.command === "string");
    var exitCode = state.metadata && typeof state.metadata.exit === "number" ? state.metadata.exit : (typeof state.exit === "number" ? state.exit : undefined);
    var toolRunning = status === "streaming" || status === "running" || status === "pending";
    if (isShell && Terminal) {
      // DSH's native terminal card (ANSI colours, exit-code pill, copy button).
      sections.push(h("div", { key: "term", className: "oc-tool-dsh-term", "data-oc-dsh-terminal": "1" },
        h(Terminal, {
          command: (inputObj && typeof inputObj.command === "string" && inputObj.command) || summary || name,
          cwd: inputObj && (inputObj.workdir || inputObj.cwd) ? String(inputObj.workdir || inputObj.cwd) : undefined,
          output: outputText || errorText,
          exitCode: typeof exitCode === "number" ? exitCode : (status === "error" ? 1 : undefined),
          running: toolRunning,
          maxLines: 12,
          labels: ocTerminalLabels(t)
        })
      ));
    } else {
      if (inputObj && Json) {
        sections.push(h("div", { key: "in", className: "oc-tool-dsh-json", "data-oc-dsh-json": "1" },
          h(Json, {
            label: t("tool.input"),
            payload: inputObj,
            defaultOpen: isShell ? false : status === "error",
            // The runtime JsonBlock dereferences truncatedLabel for payloads over 20k chars.
            truncatedLabel: function (total) { return t("tool.truncated", { count: String(total) }); }
          })
        ));
      } else if (inputText) {
        sections.push(h("div", { key: "in" },
          h("div", { className: "oc-tool-section-label" }, t("tool.input")),
          h("pre", { className: "oc-tool-pre" }, inputText)
        ));
      }
    }
    if (errorText && !(isShell && Terminal)) {
      sections.push(h("div", { key: "err" },
        h("div", { className: "oc-tool-section-label" }, t("tool.error")),
        h("div", { className: "oc-tool-error-text" }, errorText)
      ));
    }
    if (outputText) {
      if (Code && !isShell && /^(read|write|edit|patch|apply_patch|view)$/i.test(name) && outputText.length < 60000) {
        var outLang = /\.(html?|xml)$/i.test(inputObj && (inputObj.filePath || inputObj.file_path || inputObj.path) || "") ? "html"
          : /\.(json)$/i.test(inputObj && (inputObj.filePath || inputObj.file_path || inputObj.path) || "") ? "json"
          : /\.(js|mjs|cjs|jsx)$/i.test(inputObj && (inputObj.filePath || inputObj.file_path || inputObj.path) || "") ? "javascript"
          : /\.(ts|tsx)$/i.test(inputObj && (inputObj.filePath || inputObj.file_path || inputObj.path) || "") ? "typescript"
          : /\.(css)$/i.test(inputObj && (inputObj.filePath || inputObj.file_path || inputObj.path) || "") ? "css" : "text";
        sections.push(h("div", { key: "out", className: "oc-tool-dsh-code", "data-oc-dsh-code": "1" },
          h("div", { className: "oc-tool-section-label" }, t("tool.output")),
          h(Code, { code: outputText, lang: outLang, copyLabel: t("chat.copyCode"), copiedLabel: t("chat.copied") })
        ));
      } else if (!(isShell && Terminal)) {
        sections.push(h("div", { key: "out" },
          h("div", { className: "oc-tool-section-label" }, t("tool.output")),
          h("pre", { className: "oc-tool-pre" }, outputText)
        ));
      }
    }
    if (!sections.length) sections.push(h("div", { key: "none", className: "oc-key-hint" }, t("tool.empty")));
    body = h("div", { className: "oc-tool-body" }, sections);
  }
  return h("div", { className: ocCls("oc-tool", "is-" + status), "data-oc-tool": name },
    h("button", {
      type: "button",
      className: "oc-tool-head",
      "aria-expanded": open ? "true" : "false",
      onClick: function () { setOpen(!open); }
    },
      h("span", { className: "oc-tool-glyph" }, glyph),
      h("span", { className: "oc-tool-name" }, name),
      summary ? h("span", { className: "oc-tool-summary" }, summary) : h("span", { className: "oc-tool-summary" }),
      h("span", { className: "oc-tool-status" }, t(OC_TOOL_STATUS_KEYS[status] || "tool.status.pending")),
      ocIcon(open ? "chevronDown" : "chevronRight", 13)
    ),
    body
  );
}

// ---------- credential panel ----------

function ocApplyKeysResult(prev, data) {
  var list = prev && Array.isArray(prev.providers) ? prev.providers.slice() : [];
  if (data && data.keys && Array.isArray(data.keys.providers)) {
    return { providers: data.keys.providers.slice() };
  }
  if (data && data.key && data.key.providerID) {
    var replaced = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].providerID === data.key.providerID) { list[i] = data.key; replaced = true; }
    }
    if (!replaced) list.push(data.key);
  }
  return { providers: list };
}

function ocKeyReasonText(provider, t) {
  var dsh = provider && provider.dsh && typeof provider.dsh === "object" ? provider.dsh : {};
  var code = dsh.reasonCode || "";
  if (code === "grant-token") return t("keys.reason.grantToken");
  if (code === "no-dsh-key") return t("keys.reason.noDshKey");
  if (code === "missing") return t("keys.reason.missing");
  if (dsh.reason) return String(dsh.reason);
  return t("keys.reason.unknown");
}

function OcKeyProvider(props) {
  var t = props.t || ocI18nFallback;
  var provider = props.provider || {};
  var pid = provider.providerID || "";
  var pname = provider.providerName || pid || "?";
  var dsh = provider.dsh && typeof provider.dsh === "object" ? provider.dsh : {};
  var oc = provider.opencode && typeof provider.opencode === "object" ? provider.opencode : {};
  var current = provider.current || "none";
  var busyKey = props.busyKey || "";
  function busy(suffix) {
    if (!busyKey) return false;
    return busyKey === pid || busyKey === (pid + ":" + suffix);
  }
  var dshAvailable = !!dsh.available;
  var badgeLabel = current === "dsh" ? t("keys.current.dsh") : current === "opencode" ? t("keys.current.opencode") : t("keys.current.none");
  var activeLabel = oc.activeLabel || oc.activeMask || "";
  var activeLine = activeLabel || oc.activeMask
    ? h("div", { className: "oc-key-sub" },
        h("span", null, t("keys.active", { label: activeLabel + (oc.activeMask && activeLabel && activeLabel.indexOf(oc.activeMask) < 0 ? " · " + oc.activeMask : "") })),
        oc.isDsh ? h("span", { className: "oc-chip" }, t("keys.syncedFromDsh")) : null
      )
    : null;
  var dshSuffix = "use:dsh";
  var ocSuffix = "use:opencode";
  var dshInUse = current === "dsh";
  var ocInUse = current === "opencode";
  var dshActions = dshAvailable
    ? h("div", { className: "oc-key-actions" },
        h("button", {
          type: "button",
          className: "oc-btn oc-btn-secondary oc-btn-sm",
          disabled: busy(dshSuffix) || dshInUse || !provider.canUseDsh || typeof props.onUse !== "function",
          onClick: function () { if (typeof props.onUse === "function") props.onUse(pid, "dsh", pname); }
        },
          busy(dshSuffix) ? h("span", { className: "oc-spinner oc-spinner-sm" }) : null,
          h("span", null, busy(dshSuffix) ? t("keys.switching") : dshInUse ? t("keys.inUse") : t("keys.useDsh"))
        ),
        h("button", {
          type: "button",
          className: "oc-btn oc-btn-secondary oc-btn-sm",
          disabled: busy("sync") || !provider.canUseDsh || typeof props.onSync !== "function",
          title: t("keys.sync"),
          onClick: function () { if (typeof props.onSync === "function") props.onSync(pid, pname); }
        },
          busy("sync") ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("copy", 13),
          h("span", null, busy("sync") ? t("keys.syncing") : t("keys.sync"))
        )
      )
    : null;
  var dshBlock = h("div", { className: "oc-key-block" },
    h("div", { className: "oc-key-block-title" }, t("keys.dshHeading")),
    dshAvailable
      ? h(React.Fragment, null,
          h("div", { className: "oc-key-line" },
            h("span", { className: "oc-key-mask" }, t("keys.dshAvailable", { mask: dsh.mask || "••••" })),
            dsh.ref ? h("span", { className: "oc-key-ref" }, t("keys.dshRef", { ref: dsh.ref })) : null
          ),
          h("div", { className: "oc-key-hint" }, t("keys.dshHint")),
          dshActions
        )
      : h("div", { className: "oc-key-reason" }, ocIcon("alert", 13), h("span", null, ocKeyReasonText(provider, t)))
  );
  var entries = [];
  var ownList = Array.isArray(oc.own) ? oc.own : [];
  var dshList = Array.isArray(oc.dsh) ? oc.dsh : [];
  var i;
  for (i = 0; i < ownList.length; i++) {
    var own = ownList[i];
    if (!own) continue;
    entries.push(h("div", { key: "own-" + i, className: "oc-key-entry" },
      h("span", { className: "oc-key-entry-label" }, own.label || own.id || "key"),
      own.mask ? h("span", { className: "oc-key-mask" }, own.mask) : null,
      own.active ? h("span", { className: "oc-chip is-inuse" }, t("keys.inUse")) : null
    ));
  }
  for (i = 0; i < dshList.length; i++) {
    var synced = dshList[i];
    if (!synced) continue;
    entries.push(h("div", { key: "dsh-" + i, className: "oc-key-entry" },
      h("span", { className: "oc-key-entry-label" }, synced.label || synced.id || "key"),
      synced.mask ? h("span", { className: "oc-key-mask" }, synced.mask) : null,
      h("span", { className: "oc-chip" }, t("keys.syncedFromDsh")),
      synced.active ? h("span", { className: "oc-chip is-inuse" }, t("keys.inUse")) : null
    ));
  }
  if (!entries.length) entries.push(h("div", { key: "none", className: "oc-key-hint" }, t("keys.ownEmpty")));
  var ocBlock = h("div", { className: "oc-key-block" },
    h("div", { className: "oc-key-block-title" }, t("keys.opencodeHeading")),
    h("div", { className: "oc-key-hint" }, t("keys.opencodeHint")),
    entries,
    h("div", { className: "oc-key-actions" },
      h("button", {
        type: "button",
        className: "oc-btn oc-btn-secondary oc-btn-sm",
        disabled: busy(ocSuffix) || ocInUse || !provider.canUseOpencode || typeof props.onUse !== "function",
        onClick: function () { if (typeof props.onUse === "function") props.onUse(pid, "opencode", pname); }
      },
        busy(ocSuffix) ? h("span", { className: "oc-spinner oc-spinner-sm" }) : null,
        h("span", null, busy(ocSuffix) ? t("keys.switching") : ocInUse ? t("keys.inUse") : t("keys.useOpencode"))
      )
    )
  );
  return h("div", { className: ocCls("oc-key-provider", props.compact && "is-compact") },
    h("div", { className: "oc-key-head" },
      h("div", { className: "oc-key-name" }, pname),
      h("span", { className: "oc-key-badge " + (current === "dsh" ? "is-dsh" : current === "opencode" ? "is-oc" : "is-none") }, badgeLabel)
    ),
    activeLine,
    dshBlock,
    ocBlock
  );
}

function OcKeysPanel(props) {
  var t = props.t || ocI18nFallback;
  var keys = props.keys || null;
  var providers = keys && Array.isArray(keys.providers) ? keys.providers : [];
  var busyKey = props.busyKey || "";
  var loading = !!props.loading;
  var errorText = props.error || "";
  var refreshBusy = busyKey === "refresh" || loading;
  var head = h("div", { className: "oc-keys-head" },
    h("div", null,
      h("div", { className: "oc-keys-title" }, t("keys.title")),
      h("div", { className: "oc-keys-desc" }, t("keys.desc"))
    ),
    h("button", {
      type: "button",
      className: "oc-btn oc-btn-ghost oc-btn-sm",
      disabled: refreshBusy || props.needServer || typeof props.onRefresh !== "function",
      title: t("keys.refresh"),
      onClick: function () { if (typeof props.onRefresh === "function") props.onRefresh(); }
    },
      refreshBusy ? h("span", { className: "oc-spinner oc-spinner-sm" }) : ocIcon("refresh", 13),
      h("span", null, t("keys.refresh"))
    )
  );
  var body;
  if (props.needServer) {
    body = h("div", { className: "oc-keys-note" }, ocIcon("server", 14), h("span", null, t("keys.needServer")));
  } else if (errorText) {
    body = h(OcErrorBlock, {
      text: t("keys.error", { message: errorText }),
      onRetry: typeof props.onRefresh === "function" ? props.onRefresh : null,
      retryLabel: t("keys.refresh"),
      t: t
    });
  } else if (!keys && loading) {
    body = h("div", { className: "oc-keys-loading" }, h("span", { className: "oc-spinner oc-spinner-sm" }), h("span", null, t("keys.loading")));
  } else if (!providers.length) {
    body = h(OcEmpty, { icon: "key", title: t("keys.empty"), desc: t("keys.emptyHint") });
  } else {
    body = h(React.Fragment, null, providers.map(function (provider) {
      return h(OcKeyProvider, {
        key: provider.providerID || provider.providerName,
        provider: provider,
        busyKey: busyKey,
        compact: !!props.compact,
        onSync: props.onSync,
        onUse: props.onUse,
        t: t
      });
    }));
  }
  return h("div", { className: ocCls("oc-keys-panel", props.compact && "is-compact") }, head, body);
}

// ---------- popover dismiss ----------

function ocUseDismiss(ref, open, onClose) {
  React.useEffect(function () {
    if (!open || typeof document === "undefined") return undefined;
    function onDown(event) {
      var el = ref && ref.current;
      if (el && event && event.target && (el === event.target || (typeof el.contains === "function" && el.contains(event.target)))) return;
      if (typeof onClose === "function") onClose();
    }
    function onKey(event) {
      if (event && event.key === "Escape") {
        if (typeof onClose === "function") onClose();
      }
    }
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return function () {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, ref, onClose]);
}

// ---------- small shared components ----------

function OcToast(props) {
  var t = props.t || ocI18nFallback;
  var toast = props.toast;
  if (!toast) return null;
  var kind = toast.kind || "info";
  return h("div", { className: ocCls("oc-toast", "oc-toast-" + kind), role: "status", "aria-live": "polite" },
    ocIcon(kind === "ok" ? "check" : kind === "error" ? "alert" : "info", 15),
    h("span", { className: "oc-toast-text" }, toast.text || ""),
    h("button", { type: "button", className: "oc-toast-x", "aria-label": t("status.dismiss"), onClick: props.onDismiss }, ocIcon("x", 13))
  );
}

function OcSwitch(props) {
  var t = props.t || ocI18nFallback;
  return h("button", {
    type: "button",
    role: "switch",
    className: ocCls("oc-switch", props.className),
    "aria-checked": props.checked ? "true" : "false",
    "aria-label": props.label || "",
    title: props.label || "",
    disabled: !!props.disabled,
    onClick: function () { if (!props.disabled && typeof props.onChange === "function") props.onChange(!props.checked); }
  });
}

function OcEmpty(props) {
  var t = props.t || ocI18nFallback;
  return h("div", { className: ocCls("oc-empty", props.className) },
    props.icon ? h("div", { className: "oc-empty-icon" }, ocIcon(props.icon, 22)) : null,
    props.title ? h("div", { className: "oc-empty-title" }, props.title) : null,
    props.desc ? h("div", { className: "oc-empty-desc" }, props.desc) : null,
    props.children ? h("div", { className: "oc-empty-actions" }, props.children) : null
  );
}

function OcErrorBlock(props) {
  var t = props.t || ocI18nFallback;
  var text = props.text || t("error.unknown");
  return h("div", { className: ocCls("oc-error-block", props.className), role: "alert" },
    ocIcon("alert", 15),
    h("div", { className: "oc-error-body" },
      props.title ? h("div", { className: "oc-error-title" }, props.title) : null,
      h("div", { className: "oc-error-text" }, text),
      typeof props.onRetry === "function"
        ? h("button", { type: "button", className: "oc-btn oc-btn-secondary oc-btn-sm oc-error-retry", onClick: props.onRetry }, ocIcon("refresh", 13), h("span", null, props.retryLabel || t("chat.retry")))
        : null
    )
  );
}

// ---------- message helpers ----------

function ocNormalizeMessage(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type) return raw;
  var info = raw.info && typeof raw.info === "object" ? raw.info : {};
  var role = info.role || raw.role || "";
  var parts = Array.isArray(raw.parts) ? raw.parts : [];
  if (role === "user") {
    var text = typeof raw.text === "string" ? raw.text : "";
    if (!text) {
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (p && p.type === "text" && typeof p.text === "string") text += (text ? "\n" : "") + p.text;
      }
    }
    return { id: info.id || raw.id || "", type: "user", time: info.time || raw.time || {}, text: text };
  }
  if (role === "assistant") {
    var content = [];
    for (var j = 0; j < parts.length; j++) {
      var part = parts[j];
      if (!part || typeof part !== "object") continue;
      if (part.type === "text" || part.type === "reasoning" || part.type === "tool") content.push(part);
      else if (part.type === "file") content.push(part);
    }
    return {
      id: info.id || raw.id || "",
      type: "assistant",
      time: info.time || raw.time || {},
      model: info.model || raw.model || null,
      content: content,
      finish: info.finish || raw.finish || "",
      error: info.error || raw.error || null
    };
  }
  return null;
}

function ocAssistantText(msg) {
  if (!msg || typeof msg !== "object") return "";
  if (typeof msg.text === "string" && msg.text) return msg.text;
  var content = Array.isArray(msg.content) ? msg.content : [];
  var out = [];
  for (var i = 0; i < content.length; i++) {
    var part = content[i];
    if (part && part.type === "text" && typeof part.text === "string" && part.text) out.push(part.text);
  }
  return out.join("\n\n");
}

function ocFindModelOption(ref, options) {
  if (!ref || typeof ref !== "object" || !Array.isArray(options)) return null;
  var providerID = String(ref.providerID || "");
  var id = String(ref.id || ref.modelID || "");
  if (!id && !providerID) return null;
  var i;
  for (i = 0; i < options.length; i++) {
    var option = options[i];
    if (!option) continue;
    if (providerID && String(option.providerID || "") !== providerID) continue;
    if (String(option.modelID || "") === id || String(option.id || "") === id || (providerID && String(option.id || "") === providerID + "/" + id)) return option;
  }
  for (i = 0; i < options.length; i++) {
    var loose = options[i];
    if (loose && (String(loose.id || "") === id || String(loose.modelID || "") === id)) return loose;
  }
  return null;
}

function ocModelRefFromOption(option, variant) {
  if (!option || typeof option !== "object") return null;
  var ref = { id: option.id || option.modelID, providerID: option.providerID };
  // Only carry a variant when one was explicitly chosen (or the option itself
  // names one); switching models otherwise lets OpenCode use its own default.
  var nextVariant = variant || option.variant;
  if (nextVariant) ref.variant = nextVariant;
  return ref.id && ref.providerID ? ref : null;
}

function ocModelLabel(ref, options) {
  if (!ref || typeof ref !== "object") return "";
  var option = ocFindModelOption(ref, options);
  if (option) return option.name || option.modelID || option.id || "";
  return ref.id || ref.modelID || "";
}

function ocModelFullLabel(ref, options) {
  if (!ref || typeof ref !== "object") return "";
  var option = ocFindModelOption(ref, options);
  if (option) {
    var provider = option.providerName || option.providerID || "";
    var name = option.name || option.modelID || option.id || "";
    return provider ? provider + " · " + name : name;
  }
  return ref.id || ref.modelID || "";
}

// ---------- chat message components ----------

function OcIdleMarker(props) {
  var t = props.t || ocI18nFallback;
  var msg = props.msg || {};
  var outcome = msg.outcome || "succeeded";
  // Successful completion is quiet (DSH shows no separator per turn); only
  // interrupted/failed outcomes get a compact notice.
  if (outcome === "succeeded") return null;
  if (outcome === "failed") {
    return h("div", { className: "oc-idle is-failed" },
      h("span", { className: "oc-idle-text" },
        ocIcon("alert", 12),
        h("span", null, t("chat.idle.failed") + (msg.error ? ": " + ocAssistantErrorText(msg.error) : ""))
      )
    );
  }
  return h("div", { className: "oc-idle" },
    h("span", { className: "oc-idle-text" },
      ocIcon("stop", 11),
      h("span", null, t("chat.idle.interrupted"))
    )
  );
}

function OcUserMessage(props) {
  var t = props.t || ocI18nFallback;
  var lang = props.lang || ocI18nLang();
  var msg = props.msg || {};
  var text = typeof msg.text === "string" && msg.text ? msg.text : ocAssistantText(msg);
  var time = ocFormatTime(msg.time && msg.time.created, lang);
  return h("div", { className: ocCls("oc-msg oc-msg-user", msg.__optimistic && "is-optimistic") },
    h("div", { className: "oc-msg-user-inner" },
      h("div", { className: "oc-user-bubble" }, text),
      time ? h("div", { className: "oc-msg-time" }, time) : null
    )
  );
}

function OcAssistantMessage(props) {
  var t = props.t || ocI18nFallback;
  var lang = props.lang || ocI18nLang();
  var msg = props.msg || {};
  var content = Array.isArray(msg.content) ? msg.content : [];
  var time = msg.time || {};
  var completed = !!(time.completed || time.completedAt || time.completed === 0 && false);
  var created = ocToMs(time.created);
  var text = ocAssistantText(msg);
  var lastTextIndex = -1;
  for (var i = 0; i < content.length; i++) {
    if (content[i] && content[i].type === "text" && content[i].text) lastTextIndex = i;
  }
  var nodes = [];
  for (var j = 0; j < content.length; j++) {
    var part = content[j];
    if (!part || typeof part !== "object") continue;
    if (part.type === "text") {
      var value = typeof part.text === "string" ? part.text : "";
      if (value) nodes.push(h(OcMarkdown, { key: "p" + j, text: value, t: t, lang: lang, streaming: !completed && j === lastTextIndex, caret: !completed && j === lastTextIndex }));
    } else if (part.type === "reasoning") {
      var reasoningText = typeof part.text === "string" ? part.text : "";
      if (reasoningText) nodes.push(h(OcReasoning, { key: "p" + j, part: part, t: t }));
    } else if (part.type === "tool") {
      nodes.push(h(OcToolCard, { key: "p" + j, part: part, t: t }));
    } else if (part.type === "file") {
      nodes.push(h("div", { key: "p" + j, className: "oc-key-hint" }, t("tool.file", { name: part.name || part.path || part.filename || part.mime || "?" })));
    }
  }
  var showTyping = !completed && content.length === 0;
  var errorBlock = msg.error ? h(OcErrorBlock, { title: t("chat.errorLabel"), text: ocAssistantErrorText(msg.error), t: t }) : null;
  var notes = [];
  if (msg.finish === "length") notes.push(h("div", { key: "len", className: "oc-msg-note" }, ocIcon("info", 13), h("span", null, t("chat.finish.length"))));
  if (msg.finish === "content-filter") notes.push(h("div", { key: "cf", className: "oc-msg-note" }, ocIcon("info", 13), h("span", null, t("chat.finish.contentFilter"))));
  if (msg.retry && msg.retry.attempt) notes.push(h("div", { key: "retry", className: "oc-msg-note" }, h("span", { className: "oc-spinner oc-spinner-sm" }), h("span", null, t("chat.retrying", { attempt: msg.retry.attempt }))));
  var footTime = created ? ocFormatTime(created, lang) : "";
  var showFoot = (completed && text) || props.modelLabel || footTime;
  return h("div", { className: "oc-msg oc-msg-assistant" },
    h("div", { className: "oc-msg-assistant-body" },
      h("div", { className: "oc-msg-content" },
        nodes,
        showTyping ? h("div", { className: "oc-thinking-row" }, h("span", { className: "oc-dots" }, h("i"), h("i"), h("i")), h("span", null, t("chat.thinking"))) : null,
        errorBlock,
        notes
      ),
      showFoot
        ? h("div", { className: "oc-msg-foot" },
            completed && text ? h(OcCopyButton, { text: text, label: t("chat.copy"), t: t }) : null,
            props.modelLabel ? h("span", { className: "oc-msg-model" }, props.modelLabel) : null,
            footTime ? h("span", { className: "oc-msg-time" }, footTime) : null
          )
        : null
    )
  );
}

// ---------- model / effort / context helpers ----------

function ocFormatTokens(value) {
  var n = Number(value || 0);
  if (!isFinite(n)) n = 0;
  if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 0 : 1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(n >= 100000 ? 0 : 1) + "k";
  return String(Math.round(n));
}

function ocFormatCost(value) {
  var n = Number(value || 0);
  if (!isFinite(n) || n === 0) return "$0";
  if (n < 0.01) return "$" + n.toFixed(5);
  if (n < 1) return "$" + n.toFixed(4);
  return "$" + n.toFixed(2);
}

function ocVariantLabel(variant, t) {
  var id = String(variant === undefined || variant === null || variant === "" ? "none" : variant);
  if (id === "default") return t("effort.auto");
  var key = "effort." + id;
  var text = t(key);
  return text && text !== key ? text : id;
}

function ocEffortLevels(option) {
  if (!option || !Array.isArray(option.variants)) return [];
  var ids = [];
  for (var i = 0; i < option.variants.length; i++) {
    var v = option.variants[i];
    var id = typeof v === "string" ? v : (v && v.id);
    if (id && ids.indexOf(id) < 0) ids.push(String(id));
  }
  // Keep the canonical order none/low/high/max when those are advertised.
  var canonical = ["none", "low", "high", "max"];
  if (ids.length && ids.every(function (id) { return canonical.indexOf(id) >= 0; })) {
    return canonical.filter(function (id) { return ids.indexOf(id) >= 0; });
  }
  return ids;
}

/** Aggregate OpenCode message token/cost metadata into DSH-style context stats. */
function ocComputeContextStats(messages) {
  var list = Array.isArray(messages) ? messages : [];
  var stats = {
    userMessages: 0,
    assistantMessages: 0,
    requests: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    totalTokens: 0,
    peakContext: 0,
    latestContext: 0,
    steps: [],
    models: []
  };
  var modelSeen = {};
  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg || typeof msg !== "object") continue;
    if (msg.type === "user") { stats.userMessages++; continue; }
    if (msg.type !== "assistant") continue;
    stats.assistantMessages++;
    var tokens = msg.tokens && typeof msg.tokens === "object" ? msg.tokens : {};
    var cache = tokens.cache && typeof tokens.cache === "object" ? tokens.cache : {};
    var input = Number(tokens.input || 0) || 0;
    var output = Number(tokens.output || 0) || 0;
    var reasoning = Number(tokens.reasoning || 0) || 0;
    var cacheRead = Number(cache.read || 0) || 0;
    var cacheWrite = Number(cache.write || 0) || 0;
    var cost = Number(msg.cost || 0) || 0;
    var context = input + cacheRead + cacheWrite;
    var hasUsage = input || output || reasoning || cacheRead || cacheWrite || cost;
    if (hasUsage) {
      stats.requests++;
      stats.input += input;
      stats.output += output;
      stats.reasoning += reasoning;
      stats.cacheRead += cacheRead;
      stats.cacheWrite += cacheWrite;
      stats.cost += cost;
      stats.totalTokens += input + output + cacheRead + cacheWrite;
      if (context > stats.peakContext) stats.peakContext = context;
      stats.latestContext = context;
      stats.steps.push({
        index: stats.steps.length,
        created: ocToMs(msg.time && msg.time.created),
        context: context,
        input: input,
        output: output,
        reasoning: reasoning,
        cacheRead: cacheRead,
        cacheWrite: cacheWrite,
        cost: cost,
        model: msg.model || null,
        finish: msg.finish || ""
      });
    }
    if (msg.model && typeof msg.model === "object") {
      var key = String(msg.model.providerID || "") + "/" + String(msg.model.id || msg.model.modelID || "");
      if (key !== "/" && !modelSeen[key]) {
        modelSeen[key] = true;
        stats.models.push({ key: key, providerID: msg.model.providerID || "", id: msg.model.id || msg.model.modelID || "", variant: msg.model.variant || "" });
      }
    }
  }
  stats.promptTokens = stats.input + stats.cacheRead + stats.cacheWrite;
  stats.cacheHitRate = stats.promptTokens > 0 ? stats.cacheRead / stats.promptTokens : 0;
  return stats;
}

/**
 * Codex-style reasoning-effort slider (DSH appearance-plugin aligned):
 * drag / click / arrow keys pick one of the model's advertised variants.
 */
function OcEffortSlider(props) {
  var t = props.t || ocI18nFallback;
  var levels = Array.isArray(props.levels) ? props.levels : [];
  var value = props.value === undefined || props.value === null ? "" : String(props.value);
  var disabled = !!props.disabled;
  var trackRef = React.useRef(null);
  var draggingRef = React.useRef(false);
  var valueIndex = levels.indexOf(value);
  var currentIndex = valueIndex;
  if (currentIndex < 0) {
    var fallback = props.fallbackValue || "";
    currentIndex = fallback ? levels.indexOf(fallback) : -1;
    if (currentIndex < 0) currentIndex = 0;
  }
  var pct = levels.length > 1 ? Math.round((currentIndex / (levels.length - 1)) * 100) : 0;
  var label = ocVariantLabel(value || (levels[0] || "none"), t);
  var energy = levels.length > 1 ? currentIndex / (levels.length - 1) : 0;

  function indexFromClientX(clientX) {
    var el = trackRef.current;
    if (!el || levels.length < 2) return currentIndex;
    var rect = el.getBoundingClientRect();
    if (!rect || !rect.width) return currentIndex;
    var ratio = (clientX - rect.left) / rect.width;
    if (ratio < 0) ratio = 0;
    if (ratio > 1) ratio = 1;
    return Math.round(ratio * (levels.length - 1));
  }

  function commit(index) {
    if (disabled || index < 0 || index >= levels.length) return;
    if (levels[index] === value) return;
    if (props.onChange) props.onChange(levels[index]);
  }

  function onPointerDown(event) {
    if (disabled || levels.length < 2) return;
    try { event.preventDefault(); } catch (error) { /* ignore */ }
    draggingRef.current = true;
    if (trackRef.current && typeof trackRef.current.focus === "function") { try { trackRef.current.focus(); } catch (error) { /* ignore */ } }
    commit(indexFromClientX(event.clientX));
  }

  function onPointerMove(event) {
    if (!draggingRef.current || disabled) return;
    commit(indexFromClientX(event.clientX));
  }

  function stopDrag() { draggingRef.current = false; }

  function onKeyDown(event) {
    if (disabled || !levels.length) return;
    var next = currentIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(levels.length - 1, currentIndex + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, currentIndex - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = levels.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    commit(next);
  }

  React.useEffect(function () {
    if (typeof window === "undefined") return undefined;
    window.addEventListener("pointerup", stopDrag, true);
    window.addEventListener("pointercancel", stopDrag, true);
    return function () {
      window.removeEventListener("pointerup", stopDrag, true);
      window.removeEventListener("pointercancel", stopDrag, true);
    };
  }, []);

  var ticks = levels.map(function (level, index) {
    var active = valueIndex >= 0 ? index === valueIndex : index === currentIndex;
    var reached = index <= currentIndex;
    var tPct = levels.length > 1 ? (index / (levels.length - 1)) * 100 : 0;
    return h("button", {
      key: level,
      type: "button",
      role: "menuitemradio",
      "aria-checked": active ? "true" : "false",
      tabIndex: -1,
      disabled: disabled,
      className: ocCls("oc-effort-tick", reached && "is-reached", active && "is-active"),
      style: { left: tPct + "%" },
      "data-oc-variant": level,
      title: ocVariantLabel(level, t),
      onClick: function (event) { event.stopPropagation(); commit(index); }
    },
      h("span", { className: "oc-effort-tick-dot" }),
      h("span", { className: "oc-effort-tick-label" }, ocVariantLabel(level, t))
    );
  });

  return h("div", {
    className: ocCls("oc-effort", disabled && "is-disabled", energy >= 1 && "is-max", energy >= 0.6 && "is-hot"),
    "data-oc-effort-slider": "1",
    "data-oc-variant-current": value || (levels[0] || ""),
    "data-oc-provider": props.providerID || "",
    "data-oc-model": props.modelID || ""
  },
    h("div", { className: "oc-effort-head" },
      h("span", { className: "oc-effort-name" }, t("effort.label")),
      h("span", { className: "oc-effort-value" }, label)
    ),
    levels.length
      ? h("div", {
          className: "oc-effort-track-wrap",
          ref: trackRef,
          role: "slider",
          tabIndex: disabled ? -1 : 0,
          "aria-label": t("effort.label"),
          "aria-valuemin": 0,
          "aria-valuemax": Math.max(0, levels.length - 1),
          "aria-valuenow": currentIndex,
          "aria-valuetext": label,
          "aria-disabled": disabled ? "true" : "false",
          onPointerDown: onPointerDown,
          onPointerMove: onPointerMove,
          onPointerUp: stopDrag,
          onKeyDown: onKeyDown,
          onDoubleClick: function (event) { event.stopPropagation(); }
        },
          h("div", { className: "oc-effort-track" },
            h("div", { className: "oc-effort-fill", style: { width: pct + "%" } }),
            h("div", { className: "oc-effort-knob", style: { left: pct + "%" } })
          ),
          h("div", { className: "oc-effort-ticks" }, ticks)
        )
      : h("div", { className: "oc-effort-empty" }, t("effort.noneAvailable"))
  );
}

/** DSH Context Insights–style statistics for an OpenCode session. */
function OcContextInsights(props) {
  var t = props.t || ocI18nFallback;
  var stats = React.useMemo(function () { return ocComputeContextStats(props.messages || []); }, [props.messages]);
  var ctxScope = props.maxContextHint ? Math.max(props.maxContextHint, stats.peakContext, 1) : Math.max(stats.peakContext, 1);
  var bars = stats.steps.map(function (step) {
    var height = Math.max(4, Math.round((step.context / ctxScope) * 100));
    var title = t("context.stepTitle", {
      index: step.index + 1,
      tokens: ocFormatTokens(step.context),
      input: ocFormatTokens(step.input),
      output: ocFormatTokens(step.output),
      cache: ocFormatTokens(step.cacheRead)
    });
    return h("div", { key: "s" + step.index, className: "oc-ctx-bar-col", title: title },
      h("div", { className: "oc-ctx-bar-stack", style: { height: "100%" } },
        h("div", { className: "oc-ctx-bar", style: { height: height + "%" } },
          h("span", { className: "oc-ctx-bar-in", style: { flexGrow: Math.max(1, step.input) } }),
          h("span", { className: "oc-ctx-bar-cache", style: { flexGrow: Math.max(1, step.cacheRead) } })
        )
      ),
      h("span", { className: "oc-ctx-bar-label" }, String(step.index + 1))
    );
  });
  var cards = [
    { key: "turns", label: t("context.kpi.turns"), value: String(stats.assistantMessages), sub: t("context.kpi.turnsSub", { count: stats.requests }) },
    { key: "tokens", label: t("context.kpi.tokens"), value: ocFormatTokens(stats.totalTokens), sub: t("context.kpi.tokensSub", { input: ocFormatTokens(stats.promptTokens), output: ocFormatTokens(stats.output) }) },
    { key: "cache", label: t("context.kpi.cache"), value: (stats.cacheHitRate * 100).toFixed(1) + "%", sub: t("context.kpi.cacheSub", { read: ocFormatTokens(stats.cacheRead), write: ocFormatTokens(stats.cacheWrite) }) },
    { key: "cost", label: t("context.kpi.cost"), value: ocFormatCost(stats.cost), sub: t("context.kpi.costSub", { count: stats.requests }) }
  ];
  return h("div", { className: "oc-ctx", "data-oc-context-insights": "1" },
    h("div", { className: "oc-ctx-head" },
      h("div", { className: "oc-ctx-title" }, t("context.title")),
      h("div", { className: "oc-ctx-live" },
        h("span", { className: "oc-ctx-live-dot" }),
        h("span", null, t("context.live", { tokens: ocFormatTokens(stats.latestContext) }))
      )
    ),
    h("div", { className: "oc-ctx-kpis" }, cards.map(function (card) {
      return h("div", { key: card.key, className: "oc-ctx-kpi", "data-oc-ctx-kpi": card.key },
        h("div", { className: "oc-ctx-kpi-label" }, card.label),
        h("div", { className: "oc-ctx-kpi-value" }, card.value),
        h("div", { className: "oc-ctx-kpi-sub" }, card.sub)
      );
    })),
    h("div", { className: "oc-ctx-grid" },
      h("section", { className: "oc-ctx-card" },
        h("div", { className: "oc-ctx-card-title" }, t("context.trend.title")),
        stats.steps.length
          ? h("div", { className: "oc-ctx-trend" }, bars)
          : h("div", { className: "oc-ctx-empty" }, t("context.trend.empty"))
      ),
      h("section", { className: "oc-ctx-card" },
        h("div", { className: "oc-ctx-card-title" }, t("context.composition.title")),
        h("div", { className: "oc-ctx-comp-bar", role: "img", "aria-label": t("context.composition.title") },
          stats.totalTokens > 0 ? h(React.Fragment, null,
            h("span", { className: "oc-ctx-comp-seg is-input", style: { flexGrow: Math.max(1, stats.input) }, title: t("context.legend.input") + ": " + ocFormatTokens(stats.input) }),
            h("span", { className: "oc-ctx-comp-seg is-cache", style: { flexGrow: Math.max(1, stats.cacheRead) }, title: t("context.legend.cache") + ": " + ocFormatTokens(stats.cacheRead) }),
            h("span", { className: "oc-ctx-comp-seg is-output", style: { flexGrow: Math.max(1, stats.output) }, title: t("context.legend.output") + ": " + ocFormatTokens(stats.output) }),
            h("span", { className: "oc-ctx-comp-seg is-reasoning", style: { flexGrow: Math.max(1, stats.reasoning) }, title: t("context.legend.reasoning") + ": " + ocFormatTokens(stats.reasoning) })
          ) : null
        ),
        h("div", { className: "oc-ctx-legend" },
          h("span", null, h("i", { className: "is-input" }), t("context.legend.input") + " " + ocFormatTokens(stats.input)),
          h("span", null, h("i", { className: "is-cache" }), t("context.legend.cache") + " " + ocFormatTokens(stats.cacheRead)),
          h("span", null, h("i", { className: "is-output" }), t("context.legend.output") + " " + ocFormatTokens(stats.output)),
          h("span", null, h("i", { className: "is-reasoning" }), t("context.legend.reasoning") + " " + ocFormatTokens(stats.reasoning))
        ),
        stats.models.length
          ? h("div", { className: "oc-ctx-models" },
              h("div", { className: "oc-ctx-models-title" }, t("context.models")),
              stats.models.map(function (m) {
                return h("span", { key: m.key, className: "oc-ctx-model-chip" }, (m.providerID || "?") + " · " + (m.id || "?") + (m.variant ? " · " + ocVariantLabel(m.variant, t) : ""));
              })
            )
          : null
      )
    )
  );
}

// ---------- shared CSS ----------

ocAddStyles(`
.oc-icon{flex:none;display:inline-block;vertical-align:middle}
.oc-spin{animation:oc-spin .9s linear infinite}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-spinner{display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:oc-spin .8s linear infinite;opacity:.8;flex:none;box-sizing:border-box}
.oc-spinner-sm{width:12px;height:12px;border-width:1.6px}
.oc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;border:0.5px solid transparent;background:transparent;color:var(--oc-text);font-family:inherit;font-size:13px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease,opacity .15s ease;box-sizing:border-box}
.oc-btn:hover{background:var(--oc-hover)}
.oc-btn:active{transform:translateY(0.5px)}
.oc-btn:disabled{opacity:.45;cursor:not-allowed}
.oc-btn:focus-visible{outline:2px solid var(--oc-brand);outline-offset:1px}
.oc-btn-primary{background:var(--oc-brand);color:#fff}
.oc-btn-primary:hover{background:var(--oc-brand-strong)}
.oc-btn-secondary{background:var(--oc-bg-1);border-color:var(--oc-border-2)}
.oc-btn-secondary:hover{background:var(--oc-hover-solid)}
.oc-btn-ghost{color:var(--oc-text-2)}
.oc-btn-ghost:hover{color:var(--oc-text);background:var(--oc-hover)}
.oc-btn-sm{height:28px;padding:0 9px;font-size:12px;border-radius:7px}
.oc-btn-icon{width:32px;padding:0}
.oc-btn-sm.oc-btn-icon{width:28px}
.oc-btn-danger{color:var(--oc-err);border-color:rgba(229,72,77,.4);background:transparent}
.oc-btn-danger:hover{background:rgba(229,72,77,.08)}
.oc-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:7px;border:0;background:transparent;color:var(--oc-text-2);cursor:pointer;transition:background .15s ease,color .15s ease;flex:none;padding:0}
.oc-icon-btn:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-icon-btn:disabled{opacity:.4;cursor:not-allowed}
.oc-icon-btn:focus-visible{outline:2px solid var(--oc-brand);outline-offset:1px}
.oc-pop{position:absolute;z-index:60;top:calc(100% + 8px);min-width:220px;background:var(--oc-bg-1);border:0.5px solid var(--oc-border-2);border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.08);padding:6px;color:var(--oc-text);animation:oc-pop-in .12s ease;box-sizing:border-box}
.oc-pop.align-right{right:0}
.oc-pop.align-left{left:0}
@keyframes oc-pop-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.oc-pop-head{padding:8px 10px 6px;display:flex;align-items:center;justify-content:space-between;gap:8px}
.oc-pop-title{font-size:12px;font-weight:600;color:var(--oc-text-2);letter-spacing:.02em}
.oc-pop-body{padding:4px 6px 6px}
.oc-pop-sub{font-size:11.5px;color:var(--oc-text-3);padding:2px 10px 6px;line-height:1.45}
.oc-pop-sep{height:0.5px;background:var(--oc-border);margin:5px 4px}
.oc-pop-item{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:0;background:transparent;border-radius:8px;cursor:pointer;color:var(--oc-text);font-family:inherit;font-size:13px;text-align:left;box-sizing:border-box}
.oc-pop-item:hover{background:var(--oc-hover)}
.oc-pop-item.is-selected{background:var(--oc-hover);font-weight:500}
.oc-pop-item:disabled{opacity:.5;cursor:default}
.oc-pop-item-main{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-pop-item-sub{font-size:11px;color:var(--oc-text-3);flex:none}
.oc-pop-group{font-size:11px;font-weight:600;color:var(--oc-text-3);letter-spacing:.04em;text-transform:uppercase;padding:8px 10px 4px}
.oc-input{height:32px;padding:0 10px;border-radius:8px;border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text);font-family:inherit;font-size:13px;min-width:0;box-sizing:border-box;transition:border-color .15s ease,box-shadow .15s ease}
.oc-input::placeholder{color:var(--oc-text-3)}
.oc-input:focus{outline:none;border-color:var(--oc-brand);box-shadow:0 0 0 2px rgba(65,118,230,.18)}
.oc-input:disabled{opacity:.6}
.oc-input.is-invalid{border-color:var(--oc-err)}
.oc-textarea{width:100%;resize:none;border:0;background:transparent;color:var(--oc-text);font-family:inherit;font-size:14px;line-height:1.55;padding:0;outline:none;max-height:220px;box-sizing:border-box}
.oc-textarea::placeholder{color:var(--oc-text-3)}
.oc-switch{position:relative;width:36px;height:20px;border-radius:999px;border:0;background:var(--oc-border-2);cursor:pointer;padding:0;flex:none;transition:background .15s ease}
.oc-switch:after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease}
.oc-switch[aria-checked="true"]{background:var(--oc-brand)}
.oc-switch[aria-checked="true"]:after{transform:translateX(16px)}
.oc-switch:disabled{opacity:.5;cursor:not-allowed}
.oc-switch:focus-visible{outline:2px solid var(--oc-brand);outline-offset:2px}
.oc-toast{position:absolute;left:50%;bottom:104px;transform:translateX(-50%);z-index:80;display:flex;align-items:center;gap:8px;max-width:min(560px,calc(100% - 32px));padding:8px 10px 8px 12px;border-radius:10px;background:var(--oc-bg-1);border:0.5px solid var(--oc-border-2);box-shadow:0 8px 24px rgba(15,23,42,.16);font-size:13px;color:var(--oc-text);animation:oc-toast-in .18s ease;box-sizing:border-box}
@keyframes oc-toast-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}
.oc-toast-ok > .oc-icon:first-child{color:var(--oc-ok)}
.oc-toast-error > .oc-icon:first-child{color:var(--oc-err)}
.oc-toast-info > .oc-icon:first-child{color:var(--oc-brand)}
.oc-toast-text{min-width:0;overflow-wrap:anywhere;line-height:1.4}
.oc-toast-x{margin-left:auto;border:0;background:transparent;color:var(--oc-text-3);cursor:pointer;padding:3px;border-radius:5px;display:inline-flex;flex:none}
.oc-toast-x:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-copy-btn{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--oc-text-3);font-family:inherit;font-size:11px;padding:3px 6px;border-radius:6px;cursor:pointer;line-height:1.2}
.oc-copy-btn:hover{background:var(--oc-hover);color:var(--oc-text)}
.oc-copy-btn.is-copied{color:var(--oc-ok)}
.oc-md{font-size:14px;line-height:1.65;color:var(--oc-text);word-break:break-word;overflow-wrap:anywhere}
.oc-md > :first-child{margin-top:0}
.oc-md > :last-child{margin-bottom:0}
.oc-md-p{margin:0 0 .7em}
.oc-md-h{margin:.9em 0 .45em;font-weight:600;line-height:1.35}
.oc-md-h1{font-size:1.3em}
.oc-md-h2{font-size:1.18em}
.oc-md-h3{font-size:1.06em}
.oc-md-h4,.oc-md-h5,.oc-md-h6{font-size:1em}
.oc-md-list{margin:0 0 .7em;padding-left:1.4em}
.oc-md-list li{margin:.18em 0}
.oc-md-quote{margin:0 0 .7em;padding:.1em 0 .1em .9em;border-left:2px solid var(--oc-border-2);color:var(--oc-text-2)}
.oc-md-hr{border:0;border-top:1px solid var(--oc-border);margin:1em 0}
.oc-md a{color:var(--oc-brand);text-decoration:none}
.oc-md a:hover{text-decoration:underline}
.oc-inline-code{font-family:var(--oc-mono);font-size:.88em;padding:.12em .38em;border-radius:5px;background:var(--oc-code-bg);border:0.5px solid var(--oc-border);word-break:break-word}
.oc-codeblock{margin:0 0 .7em;border-radius:10px;border:0.5px solid var(--oc-border);background:var(--oc-code-bg);overflow:hidden}
.oc-codeblock-head{display:flex;align-items:center;justify-content:space-between;padding:5px 8px 5px 12px;border-bottom:0.5px solid var(--oc-border);font-size:11px;color:var(--oc-text-3);font-family:var(--oc-mono);letter-spacing:.03em;text-transform:uppercase;min-height:26px;box-sizing:border-box}
.oc-codeblock pre{margin:0;padding:11px 13px;overflow-x:auto;font-family:var(--oc-mono);font-size:12.5px;line-height:1.55;color:var(--oc-text);background:transparent;white-space:pre;tab-size:2}
.oc-codeblock code{font-family:inherit}
.oc-codeblock.is-streaming pre{opacity:.92}
.oc-reasoning{margin:0 0 8px;border:0.5px solid var(--oc-border);border-radius:10px;background:var(--oc-bg-2);overflow:hidden}
.oc-reasoning-head{display:flex;align-items:center;gap:7px;width:100%;padding:7px 10px;border:0;background:transparent;color:var(--oc-text-2);font-family:inherit;font-size:12.5px;cursor:pointer;text-align:left;box-sizing:border-box}
.oc-reasoning-head:hover{background:var(--oc-hover)}
.oc-reasoning-head > .oc-icon:first-child{color:var(--oc-text-3)}
.oc-reasoning-head > .oc-icon:nth-child(2){color:var(--oc-text-3)}
.oc-reasoning-label{font-weight:500}
.oc-reasoning-dur{color:var(--oc-text-3);font-size:11.5px;margin-left:auto;font-variant-numeric:tabular-nums}
.oc-reasoning-body{padding:8px 12px 10px;border-top:0.5px solid var(--oc-border);color:var(--oc-text-2);font-size:12.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-height:320px;overflow:auto}
.oc-dots{display:inline-flex;gap:3px;align-items:center}
.oc-dots i{width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.35;animation:oc-blink 1.2s infinite ease-in-out}
.oc-dots i:nth-child(2){animation-delay:.18s}
.oc-dots i:nth-child(3){animation-delay:.36s}
@keyframes oc-blink{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:.9;transform:translateY(-2px)}}
.oc-tool{margin:0 0 8px;border:0.5px solid var(--oc-border);border-radius:10px;background:var(--oc-bg-1);overflow:hidden}
.oc-tool-head{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:0;background:transparent;color:var(--oc-text);font-family:inherit;font-size:12.5px;cursor:pointer;text-align:left;min-width:0;box-sizing:border-box}
.oc-tool-head:hover{background:var(--oc-hover)}
.oc-tool-glyph{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;color:var(--oc-text-3)}
.oc-tool.is-running .oc-tool-glyph,.oc-tool.is-streaming .oc-tool-glyph{color:var(--oc-brand)}
.oc-tool.is-completed .oc-tool-glyph{color:var(--oc-ok)}
.oc-tool.is-error .oc-tool-glyph{color:var(--oc-err)}
.oc-tool-name{font-family:var(--oc-mono);font-size:12px;font-weight:600;flex:none}
.oc-tool-summary{color:var(--oc-text-2);font-family:var(--oc-mono);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.oc-tool-status{font-size:11px;color:var(--oc-text-3);flex:none;padding:1px 7px;border-radius:999px;background:var(--oc-bg-2);border:0.5px solid var(--oc-border);line-height:1.5}
.oc-tool.is-error .oc-tool-status{color:var(--oc-err);border-color:rgba(229,72,77,.35);background:rgba(229,72,77,.08)}
.oc-tool.is-running .oc-tool-status,.oc-tool.is-streaming .oc-tool-status{color:var(--oc-brand);border-color:rgba(65,118,230,.3);background:rgba(65,118,230,.08)}
.oc-tool-head > .oc-icon:last-child{color:var(--oc-text-3);flex:none}
.oc-tool-body{padding:6px 12px 10px;border-top:0.5px solid var(--oc-border);display:flex;flex-direction:column;gap:8px}
.oc-tool-section-label{font-size:11px;font-weight:600;color:var(--oc-text-3);text-transform:uppercase;letter-spacing:.04em;margin-bottom:3px}
.oc-tool-pre{margin:0;padding:8px 10px;border-radius:7px;background:var(--oc-bg-2);font-family:var(--oc-mono);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-height:260px;overflow:auto;color:var(--oc-text)}
.oc-tool-error-text{color:var(--oc-err);font-family:var(--oc-mono);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;padding:8px 10px;border-radius:7px;background:rgba(229,72,77,.07);border:0.5px solid rgba(229,72,77,.25)}
.oc-keys-panel{display:flex;flex-direction:column;gap:10px;min-width:0}
.oc-keys-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.oc-keys-title{font-size:13px;font-weight:600;color:var(--oc-text)}
.oc-keys-desc{font-size:12px;color:var(--oc-text-2);line-height:1.5;margin-top:2px}
.oc-key-provider{border:0.5px solid var(--oc-border);border-radius:10px;padding:10px 12px;background:var(--oc-bg-2);display:flex;flex-direction:column;gap:7px;min-width:0}
.oc-key-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.oc-key-name{font-size:13px;font-weight:600;color:var(--oc-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-key-badge{font-size:11px;padding:2px 8px;border-radius:999px;border:0.5px solid var(--oc-border-2);background:var(--oc-bg-1);color:var(--oc-text-2);white-space:nowrap;flex:none}
.oc-key-badge.is-dsh{color:var(--oc-brand);border-color:rgba(65,118,230,.35);background:rgba(65,118,230,.08)}
.oc-key-badge.is-none{color:var(--oc-text-3)}
.oc-key-sub{font-size:11.5px;color:var(--oc-text-3);display:flex;align-items:center;gap:6px;flex-wrap:wrap;line-height:1.4}
.oc-key-block{border-top:0.5px dashed var(--oc-border);padding-top:8px;display:flex;flex-direction:column;gap:5px;min-width:0}
.oc-key-block-title{font-size:11px;font-weight:600;letter-spacing:.03em;color:var(--oc-text-3);text-transform:uppercase}
.oc-key-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px}
.oc-key-mask{font-family:var(--oc-mono);font-size:12px;padding:1px 6px;border-radius:5px;background:var(--oc-bg-1);border:0.5px solid var(--oc-border);white-space:nowrap}
.oc-key-ref{font-family:var(--oc-mono);font-size:11px;color:var(--oc-text-3)}
.oc-key-hint{font-size:11.5px;color:var(--oc-text-3);line-height:1.45}
.oc-key-reason{display:flex;gap:6px;align-items:flex-start;font-size:12px;line-height:1.5;color:var(--oc-warn);background:rgba(199,138,31,.08);border:0.5px solid rgba(199,138,31,.28);border-radius:7px;padding:6px 8px}
.oc-key-reason .oc-icon{flex:none;margin-top:1px}
.oc-key-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
.oc-key-entry{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--oc-text-2);min-width:0}
.oc-key-entry-label{color:var(--oc-text);min-width:0;overflow:hidden;text-overflow:ellipsis}
.oc-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;font-size:10.5px;background:rgba(65,118,230,.1);color:var(--oc-brand);border:0.5px solid rgba(65,118,230,.25);white-space:nowrap;flex:none}
.oc-chip.is-inuse{background:rgba(46,158,91,.1);color:var(--oc-ok);border-color:rgba(46,158,91,.3)}
.oc-keys-note{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;color:var(--oc-text-2);padding:10px;border:0.5px dashed var(--oc-border-2);border-radius:9px;line-height:1.5}
.oc-keys-note .oc-icon{flex:none;margin-top:1px}
.oc-keys-loading{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--oc-text-2);padding:8px 0}
.oc-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:6px;padding:32px 20px;color:var(--oc-text-2)}
.oc-empty-icon{width:44px;height:44px;border-radius:12px;display:flex;align-items:center;justify-content:center;background:var(--oc-bg-2);border:0.5px solid var(--oc-border);color:var(--oc-text-2);margin-bottom:4px}
.oc-empty-title{font-size:15px;font-weight:600;color:var(--oc-text)}
.oc-empty-desc{font-size:13px;line-height:1.55;max-width:400px;color:var(--oc-text-2)}
.oc-empty-actions{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;justify-content:center}
.oc-error-block{display:flex;gap:10px;padding:10px 12px;border-radius:10px;background:rgba(229,72,77,.07);border:0.5px solid rgba(229,72,77,.3);color:var(--oc-err);font-size:12.5px;line-height:1.5;margin:6px 0;box-sizing:border-box}
.oc-error-block > .oc-icon{flex:none;margin-top:2px}
.oc-error-body{flex:1;min-width:0}
.oc-error-title{font-weight:600;margin-bottom:2px}
.oc-error-text{white-space:pre-wrap;overflow-wrap:anywhere}
.oc-error-retry{margin-top:6px}
.oc-msg{display:flex;gap:12px;padding:10px 0;min-width:0}
.oc-msg-user{justify-content:flex-end}
.oc-msg-user-inner{max-width:min(80%,620px);display:flex;flex-direction:column;align-items:flex-end;gap:4px;min-width:0}
.oc-user-bubble{padding:9px 13px;border-radius:14px 14px 4px 14px;background:rgba(65,118,230,.11);border:0.5px solid rgba(65,118,230,.2);color:var(--oc-text);font-size:14px;line-height:1.6;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere}
.oc-msg.is-optimistic .oc-msg-time{opacity:.55}
.oc-msg-time{font-size:11px;color:var(--oc-text-3);font-variant-numeric:tabular-nums;flex:none;white-space:nowrap}
.oc-msg-assistant{align-items:flex-start}
.oc-avatar{width:26px;height:26px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,#4176e6,#7a5cff);margin-top:1px;box-shadow:0 2px 6px rgba(65,118,230,.25)}
.oc-msg-assistant-body{flex:1;min-width:0;max-width:100%}
.oc-msg-meta{display:flex;align-items:baseline;gap:8px;margin-bottom:4px;font-size:12px;color:var(--oc-text-3);min-height:18px;min-width:0}
.oc-msg-author{font-weight:600;color:var(--oc-text-2);font-size:12.5px;flex:none}
.oc-msg-model{font-size:11.5px;color:var(--oc-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.oc-msg-content{min-width:0}
.oc-msg-foot{display:flex;align-items:center;gap:6px;margin-top:6px;min-height:22px}
.oc-msg-note{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--oc-text-3);margin-top:6px;line-height:1.45}
.oc-thinking-row{display:flex;align-items:center;gap:8px;color:var(--oc-text-2);font-size:13px;padding:4px 0}
.oc-caret{display:inline-block;width:2px;height:1.05em;background:var(--oc-brand);vertical-align:-0.15em;margin-left:2px;animation:oc-caret-blink 1s steps(2,start) infinite;border-radius:1px}
@keyframes oc-caret-blink{to{visibility:hidden}}
.oc-idle{display:flex;align-items:center;gap:10px;justify-content:center;padding:10px 0 6px;font-size:11.5px;color:var(--oc-text-3)}
.oc-idle-line{flex:1;height:1px;background:var(--oc-border);max-width:120px}
.oc-idle-text{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.oc-idle-text .oc-icon{color:var(--oc-text-3)}
.oc-idle.is-failed .oc-idle-text{color:var(--oc-err);white-space:normal;text-align:center}
.oc-idle.is-failed .oc-idle-text .oc-icon{color:var(--oc-err)}
.oc-idle-time{color:var(--oc-text-3);margin-left:2px;font-variant-numeric:tabular-nums}

/* DSH primitives (markdown / terminal / json / code) inside our cards */
.oc-md-dsh{font-size:14px;line-height:1.65;color:var(--oc-text)}
.oc-tool-dsh-term{margin:0}
.oc-tool-dsh-json{min-width:0}
.oc-tool-dsh-code .oc-codeblock{margin:0}

/* Reasoning-effort slider (DSH codex-effort-slider aligned) */
.oc-effort{--oc-effort-pct:0%;padding:2px 2px 0;user-select:none;-webkit-user-select:none}
.oc-effort.is-disabled{opacity:.55}
.oc-effort-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:0 8px 4px}
.oc-effort-name{font-size:12px;font-weight:600;color:var(--oc-text-2)}
.oc-effort-value{font-size:12px;font-weight:600;color:var(--oc-brand);font-variant-numeric:tabular-nums}
.oc-effort.is-hot .oc-effort-value{color:#7a5cff}
.oc-effort.is-max .oc-effort-value{color:#9d5cff}
.oc-effort-track-wrap{position:relative;padding:6px 14px 26px;margin:0 4px;cursor:pointer;outline:none;touch-action:none}
.oc-effort-track-wrap:focus-visible .oc-effort-track{box-shadow:0 0 0 2px rgba(65,118,230,.35)}
.oc-effort-track{position:relative;height:8px;border-radius:999px;background:var(--oc-border-2);overflow:visible}
.oc-effort-fill{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:linear-gradient(90deg,#4176e6,#7a5cff 70%,#c05cff);transition:width .12s ease}
.oc-effort.is-max .oc-effort-fill{box-shadow:0 0 12px rgba(157,92,255,.55)}
.oc-effort-knob{position:absolute;top:50%;width:18px;height:18px;margin-left:-9px;margin-top:-9px;border-radius:50%;background:#fff;border:2px solid #4176e6;box-shadow:0 2px 6px rgba(15,23,42,.22);transition:left .12s ease,border-color .12s ease,box-shadow .12s ease}
.oc-effort.is-hot .oc-effort-knob{border-color:#7a5cff}
.oc-effort.is-max .oc-effort-knob{border-color:#9d5cff;box-shadow:0 0 0 5px rgba(157,92,255,.18),0 2px 8px rgba(122,92,255,.4)}
.oc-effort-ticks{position:relative;height:22px;margin-top:4px}
.oc-effort-tick{position:absolute;top:0;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:3px;padding:0 3px;border:0;background:transparent;color:var(--oc-text-3);font-family:inherit;font-size:10px;cursor:pointer;white-space:nowrap}
.oc-effort-tick-dot{width:5px;height:5px;border-radius:50%;background:var(--oc-border-2)}
.oc-effort-tick.is-reached .oc-effort-tick-dot{background:var(--oc-brand)}
.oc-effort-tick.is-active{color:var(--oc-text);font-weight:600}
.oc-effort-tick.is-active .oc-effort-tick-dot{background:var(--oc-brand);box-shadow:0 0 0 2px rgba(65,118,230,.25)}
.oc-effort-empty{font-size:12px;color:var(--oc-text-3);padding:4px 8px}

/* Context Insights view */
.oc-ctx{width:100%;max-width:880px;margin:0 auto;display:flex;flex-direction:column;gap:12px;padding-bottom:14px;color:var(--oc-text)}
.oc-ctx-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:2px 2px 0}
.oc-ctx-title{font-size:17px;font-weight:650;letter-spacing:-.01em}
.oc-ctx-desc{font-size:12.5px;line-height:1.55;color:var(--oc-text-2);margin-top:3px;max-width:620px}
.oc-ctx-live{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--oc-text-2);border:0.5px solid var(--oc-border);background:var(--oc-bg-1);border-radius:999px;padding:4px 10px;white-space:nowrap;flex:none}
.oc-ctx-live-dot{width:7px;height:7px;border-radius:50%;background:var(--oc-ok)}
.oc-ctx-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.oc-ctx-kpi{border:0.5px solid var(--oc-border);background:var(--oc-bg-1);border-radius:12px;padding:10px 12px;min-width:0}
.oc-ctx-kpi-label{font-size:11.5px;color:var(--oc-text-3);font-weight:600;letter-spacing:.02em}
.oc-ctx-kpi-value{font-size:21px;font-weight:650;letter-spacing:-.01em;margin:2px 0 1px;font-variant-numeric:tabular-nums}
.oc-ctx-kpi-sub{font-size:11px;color:var(--oc-text-3);line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oc-ctx-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:10px}
.oc-ctx-card{border:0.5px solid var(--oc-border);background:var(--oc-bg-1);border-radius:12px;padding:12px 14px;min-width:0;display:flex;flex-direction:column;gap:6px}
.oc-ctx-card-title{font-size:13.5px;font-weight:600}
.oc-ctx-card-sub{font-size:11.5px;color:var(--oc-text-3);line-height:1.45}
.oc-ctx-trend{display:flex;align-items:flex-end;gap:4px;height:150px;padding:8px 2px 0;overflow-x:auto;overflow-y:hidden}
.oc-ctx-bar-col{display:flex;flex-direction:column;align-items:center;gap:4px;flex:1 0 14px;max-width:36px;height:100%;min-width:10px}
.oc-ctx-bar-stack{flex:1;width:100%;display:flex;align-items:flex-end;min-height:0}
.oc-ctx-bar{width:100%;min-height:4px;border-radius:5px 5px 2px 2px;background:var(--oc-brand);display:flex;flex-direction:column;overflow:hidden;opacity:.85}
.oc-ctx-bar-in{display:block;background:var(--oc-brand);min-height:2px}
.oc-ctx-bar-cache{display:block;background:rgba(65,118,230,.42);min-height:2px}
.oc-ctx-bar-label{font-size:10px;color:var(--oc-text-3);font-variant-numeric:tabular-nums}
.oc-ctx-empty{font-size:12px;color:var(--oc-text-3);padding:18px 0;text-align:center}
.oc-ctx-comp-bar{display:flex;height:12px;border-radius:999px;overflow:hidden;background:var(--oc-bg-2);border:0.5px solid var(--oc-border);margin-top:4px}
.oc-ctx-comp-seg{display:block;min-width:3px}
.oc-ctx-comp-seg.is-input,.oc-ctx-legend i.is-input{background:var(--oc-brand)}
.oc-ctx-comp-seg.is-cache,.oc-ctx-legend i.is-cache{background:rgba(65,118,230,.42)}
.oc-ctx-comp-seg.is-output,.oc-ctx-legend i.is-output{background:#2e9e5b}
.oc-ctx-comp-seg.is-reasoning,.oc-ctx-legend i.is-reasoning{background:#c78a1f}
.oc-ctx-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--oc-text-2);margin-top:4px}
.oc-ctx-legend span{display:inline-flex;align-items:center;gap:5px}
.oc-ctx-legend i{display:inline-block;width:8px;height:8px;border-radius:2px}
.oc-ctx-models{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:6px;padding-top:8px;border-top:0.5px solid var(--oc-border)}
.oc-ctx-models .oc-ctx-card-sub{width:100%;margin-bottom:2px}
.oc-ctx-model-chip{font-family:var(--oc-mono);font-size:10.5px;padding:2px 7px;border-radius:999px;background:var(--oc-bg-2);border:0.5px solid var(--oc-border);color:var(--oc-text-2)}
@container ocpanel (max-width: 780px){.oc-ctx-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.oc-ctx-grid{grid-template-columns:minmax(0,1fr)}}
`);
