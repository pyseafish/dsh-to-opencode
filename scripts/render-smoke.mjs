// Dev-only SSR smoke: loads the real browser bundle (lib/client.js) with the
// real React from the DSH desktop profile and renders the registered slot
// components to static markup. Catches hook misuse / render-time crashes that
// a fake React cannot. Not part of the runtime path.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const profileRequire = createRequire("C:/Users/Admin/.dsh/profiles/desktop/package.json");
const React = profileRequire("react");
const { renderToStaticMarkup } = profileRequire("react-dom/server");

const styles = [];
globalThis.window = {
  __ModuleLoader__: { load(spec) { globalThis.window.__loaded = spec; } },
  addEventListener() {}, removeEventListener() {},
  matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
  location: { href: "http://127.0.0.1:1056/", origin: "http://127.0.0.1:1056" },
};
globalThis.document = {
  getElementById() { return null; },
  createElement() { return { id: "", textContent: "" }; },
  head: { appendChild(node) { styles.push(node); } },
  documentElement: { setAttribute() {}, getAttribute() { return null; }, lang: "en", classList: { add() {}, remove() {} } },
  body: { classList: { add() {}, remove() {} }, setAttribute() {} },
  addEventListener() {}, removeEventListener() {},
};
if (!globalThis.navigator) globalThis.navigator = { language: "en-US", userAgent: "node" };
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };

const source = readFileSync(join(root, "lib", "client.js"), "utf8");
new Function("window", "document", "localStorage", source)(globalThis.window, globalThis.document, globalThis.localStorage);
const spec = globalThis.window.__loaded;
if (!spec || spec.id !== "opencode") throw new Error("bundle did not register with __ModuleLoader__");
const exp = spec.factory(function fakeRequire(id) {
  if (id === "react") return React;
  throw new Error("unexpected require: " + id);
});
if (typeof exp.apply !== "function" || !Array.isArray(exp.inject)) throw new Error("bundle exports missing apply/inject");

const registrations = [];
const disposers = [];
const dicts = {};
const applyErrors = [];
let currentLang = "en";
const fakeCtx = {
  effect(fn) { try { const off = fn(); if (typeof off === "function") disposers.push(off); } catch (error) { applyErrors.push(error); } },
  inject(deps, fn) { try { const off = fn({ get() { return undefined; } }); if (typeof off === "function") disposers.push(off); } catch (error) { applyErrors.push(error); } },
  locale: {
    register(ns, dict) { dicts[ns] = dict; return () => {}; },
    getLocale() { return currentLang; },
    subscribe() { return () => {}; },
    bind(ns) { return (key) => (dicts[ns] && dicts[ns][key]) || key; },
  },
  slots: {
    inject(name, cb) { cb(); },
    register(spec, component) { registrations.push({ spec, component }); return () => {}; },
  },
  configForms: { get() { return null; } },
};
exp.apply(fakeCtx);

const out = [];
let failed = 0;
function check(label, fn) {
  try { const html = fn(); if (!html || html.length < 20) throw new Error("empty render (" + html.length + " chars)"); out.push("ok   " + label + " (" + html.length + " chars)"); return html; }
  catch (error) { failed++; out.push("FAIL " + label + ": " + (error && error.stack ? error.stack.split("\n").slice(0, 4).join(" | ") : String(error))); return ""; }
}

if (applyErrors.length) { failed++; out.push("FAIL apply errors: " + applyErrors.map(String).join("; ")); }
const ids = registrations.map((r) => r.spec.name + "/" + (r.spec.id || r.spec.key)).join(", ");
out.push("registered: " + ids);
out.push("locale dictionaries: " + Object.keys(dicts).map((k) => k + "=" + Object.keys(dicts[k] || {}).length).join(", "));
if (styles.length !== 1) { failed++; out.push("FAIL style injection count " + styles.length); } else { out.push("ok   style injected (" + styles[0].textContent.length + " chars)"); }

for (const lang of ["en", "zh"]) {
  currentLang = lang;
  for (const reg of registrations) {
    const name = reg.spec.name;
    if (name === "main") {
      const html = check("main panel [" + lang + "]", () => renderToStaticMarkup(React.createElement(reg.component, {})));
      if (html && !/data-oc-/.test(html)) { failed++; out.push("FAIL main panel has no data-oc- markers"); }
    } else if (name === "sidebar.panellist") {
      check("sidebar icon [" + lang + "]", () => renderToStaticMarkup(React.createElement(reg.component, { size: 18, active: true })));
      if (reg.spec.label && typeof reg.spec.label() !== "string") { failed++; out.push("FAIL sidebar label not a string"); }
    } else if (name === "settings.section") {
      check("settings section [" + lang + "]", () => renderToStaticMarkup(React.createElement(reg.component, {})));
      if (reg.spec.label && typeof reg.spec.label() !== "string") { failed++; out.push("FAIL settings label not a string"); }
      const injected = reg.spec.inject ? reg.spec.inject() : null;
      if (!injected || typeof injected !== "object") { failed++; out.push("FAIL settings inject() did not return an object"); }
    }
  }
}

for (const off of disposers.splice(0)) { try { off(); } catch (error) { /* ignore */ } }
console.log(out.join("\n"));
if (failed) { console.error("render-smoke FAILED (" + failed + ")"); process.exit(1); }
console.log("render-smoke: all good");
