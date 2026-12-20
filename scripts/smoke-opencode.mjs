#!/usr/bin/env node
// smoke-opencode.mjs — start an isolated OpenCode server for tests and smoke checks.
//
// Importable helper:
//   import { startOpencodeServer } from "../scripts/smoke-opencode.mjs";
//   const server = await startOpencodeServer();
//   // server => { url, password, child, stop(), port, rootDir, cliPath, env, ... }
//   await server.stop();
//
// CLI:
//   node scripts/smoke-opencode.mjs [--cli <path>] [--port <n>] [--root <dir>] [--timeout <ms>]
//   Prints the URL and PIDs, waits for Ctrl+C, then stops the server it spawned.
//   The password is NEVER printed by the CLI; read it from the returned object in code.
//
// Isolation: every server gets its own temp root with XDG_CONFIG_HOME,
// XDG_DATA_HOME, XDG_CACHE_HOME, HOME and USERPROFILE pointed inside it. The
// helper only ever stops the child process it spawned itself (never the manual
// server on port 4096, never a DSH process).
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

/** Replace every occurrence of each secret with "[redacted]". */
export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length === 0) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

export function findFreePort(host = "127.0.0.1") {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function probeOpenPort(port, host = "127.0.0.1") {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return new Promise((resolveOk) => {
    const srv = net.createServer();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { srv.close(); } catch { /* ignore */ }
      resolveOk(ok);
    };
    srv.once("error", () => done(false));
    srv.once("listening", () => done(true));
    srv.listen(port, host);
    setTimeout(() => done(false), 500).unref?.();
  });
}

/**
 * Resolve the opencode CLI.
 * Order: OPENCODE_CLI_PATH env -> lib/util.js helper (when it exports one) ->
 * well-known Windows install locations -> "opencode" on PATH.
 */
export function resolveOpenCodeCli(env = process.env) {
  const explicit = String(env.OPENCODE_CLI_PATH || "").trim();
  if (explicit) {
    if (existsSync(explicit)) return explicit;
    throw new Error("OPENCODE_CLI_PATH does not exist: " + explicit);
  }
  const candidates = [];
  if (process.platform === "win32") {
    const appData = env.APPDATA || (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Roaming") : "");
    const localAppData = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Local") : "");
    if (appData) {
      candidates.push(join(appData, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
      candidates.push(join(appData, "npm", "opencode.cmd"));
      candidates.push(join(appData, "npm", "opencode"));
    }
    if (localAppData) candidates.push(join(localAppData, "opencode", "opencode.exe"));
    candidates.push("C:\\Users\\Admin\\AppData\\Roaming\\npm\\opencode.cmd");
    // Repo-local vendored CLI, if someone ever drops one in.
    candidates.push(join(REPO_ROOT, "vendor", "opencode", "opencode.exe"));
  }
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return "opencode";
}

/** Async variant that can import lib/util.js (ESM) for CLI auto-detection. */
export async function resolveOpenCodeCliAsync(env = process.env) {
  const explicit = String(env.OPENCODE_CLI_PATH || "").trim();
  if (explicit) {
    if (existsSync(explicit)) return explicit;
    throw new Error("OPENCODE_CLI_PATH does not exist: " + explicit);
  }
  try {
    const util = await import(new URL("../lib/util.js", import.meta.url).href);
    for (const name of ["resolveCliPath", "findOpencodeCli", "findOpenCodeCli", "detectCliPath", "defaultCliPath"]) {
      if (typeof util[name] === "function") {
        const found = await util[name](env);
        if (found && existsSync(found)) return found;
      }
    }
  } catch { /* lib/util.js not available yet — fall through */ }
  return resolveOpenCodeCli(env);
}

/** If cli is a .cmd wrapper, prefer the real executable it wraps. */
function executableFor(cli) {
  if (process.platform !== "win32") return cli;
  if (!/\.(cmd|bat)$/i.test(cli)) return cli;
  const dir = dirname(cli);
  const exe = join(dir, "node_modules", "@opencode", "cli", "bin", "opencode.exe");
  if (existsSync(exe)) return exe;
  return cli;
}

function basicAuth(password) {
  return "Basic " + Buffer.from("opencode:" + password, "utf8").toString("base64");
}

async function waitForListening(url, password, timeoutMs, isStopped) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    if (isStopped()) throw new Error("opencode server exited before it became ready");
    try {
      const res = await fetch(url + "/api/info", {
        headers: { authorization: basicAuth(password) },
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return await res.json();
      lastError = "HTTP " + res.status;
    } catch (error) {
      lastError = error?.message || String(error);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("opencode server did not answer /api/info in time (" + lastError + ")");
}

function killTree(child) {
  return new Promise((resolveKill) => {
    if (!child || child.exitCode !== null || child.pid === undefined) return resolveKill();
    let done = false;
    const finish = () => { if (!done) { done = true; resolveKill(); } };
    child.once("exit", finish);
    if (process.platform === "win32") {
      try {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        killer.once("exit", finish);
        killer.once("error", () => {
          try { child.kill(); } catch { /* ignore */ }
          finish();
        });
      } catch {
        try { child.kill(); } catch { /* ignore */ }
        finish();
      }
    } else {
      try { child.kill("SIGTERM"); } catch { finish(); }
      setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } finish(); }, 1500).unref?.();
    }
    setTimeout(finish, 5000).unref?.();
  });
}

/**
 * Start an isolated `opencode serve`.
 *
 * @param {object} [options]
 * @param {string} [options.cliPath]   override CLI (also OPENCODE_CLI_PATH)
 * @param {number} [options.port]      fixed port (default: free port)
 * @param {string} [options.rootDir]   temp root (default: mkdtemp under os.tmpdir())
 * @param {number} [options.timeoutMs] readiness timeout (default 25000)
 * @param {object} [options.env]       extra env on top of the isolated env
 * @param {string} [options.workdir]   cwd for the child (default: rootDir/work)
 * @returns {Promise<{url:string,password:string,child:import("node:child_process").ChildProcess,stop:()=>Promise<void>,port:number,rootDir:string,cliPath:string,env:object,info:object,stdout:()=>string,stderr:()=>string}>}
 */
export async function startOpencodeServer(options = {}) {
  const rootDir = options.rootDir || (await mkdtemp(join(tmpdir(), "opencode-smoke-")));
  await mkdir(rootDir, { recursive: true });
  let cliPath = options.cliPath;
  if (cliPath) {
    if (!existsSync(cliPath)) throw new Error("opencode CLI not found: " + cliPath);
  } else {
    cliPath = await resolveOpenCodeCliAsync(options.env || process.env);
  }
  const actualCli = executableFor(cliPath);
  const port = options.port || (await findFreePort("127.0.0.1"));
  const timeoutMs = options.timeoutMs || 25000;
  const workdir = options.workdir || join(rootDir, "work");
  await mkdir(workdir, { recursive: true });

  const home = join(rootDir, "home");
  const env = {
    ...process.env,
    ...options.env,
    XDG_CONFIG_HOME: join(rootDir, "config"),
    XDG_DATA_HOME: join(rootDir, "data"),
    XDG_CACHE_HOME: join(rootDir, "cache"),
    HOME: home,
    USERPROFILE: home,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };

  const args = ["serve", "--hostname", "127.0.0.1", "--port", String(port)];
  const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(actualCli);
  const child = spawn(actualCli, args, {
    cwd: workdir,
    env,
    shell: useShell,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stdout = "";
  let stderr = "";
  let exited = false;
  let exitInfo = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("exit", (code, signal) => {
    exited = true;
    exitInfo = "code=" + code + " signal=" + signal;
  });
  child.on("error", (error) => {
    exited = true;
    exitInfo = "spawn error: " + error.message;
  });

  const secret = () => {
    const m = stdout.match(/server password (\S+)/);
    return m ? m[1] : null;
  };
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await killTree(child);
    // Best-effort cleanup of the temp root. Never throw from stop().
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await rm(rootDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  };

  try {
    const deadline = Date.now() + timeoutMs;
    let url = null;
    let password = null;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error("opencode serve exited before it was ready (" + exitInfo + ")");
      }
      const urlMatch = stdout.match(/server listening on (https?:\/\/\S+)/);
      const pwMatch = stdout.match(/server password (\S+)/);
      if (urlMatch && pwMatch) {
        url = urlMatch[1].replace(/\/+$/, "");
        password = pwMatch[1];
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!url || !password) {
      throw new Error("timed out waiting for 'server listening on' and 'server password' lines");
    }
    const info = await waitForListening(url, password, Math.max(2000, deadline - Date.now()), () => exited);
    const handle = {
      url,
      password,
      child,
      port,
      rootDir,
      cliPath: actualCli,
      env,
      info,
      stdout: () => stdout,
      stderr: () => redactSecrets(stderr, [password]),
      stop,
    };
    return handle;
  } catch (error) {
    const secrets = [secret(), ...(stdout.match(/server password (\S+)/g) || []).map((l) => l.split(" ").pop())].filter(Boolean);
    const details = [
      "stdout tail: " + redactSecrets(stdout.slice(-1200), secrets),
      "stderr tail: " + redactSecrets(stderr.slice(-1200), secrets),
    ].join("\n");
    await stop();
    const wrapped = new Error(redactSecrets(String(error?.message || error), secrets) + "\n" + details);
    throw wrapped;
  }
}

/** True when the server really is isolated: temp HOME/XDG and no user credentials. */
export async function verifyIsolation(server) {
  const checks = {};
  const root = resolve(server.rootDir);
  checks.rootDir = root;
  checks.envIsolated = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "HOME"].every((key) => {
    const value = server.env[key];
    return typeof value === "string" && resolve(value).toLowerCase().startsWith(root.toLowerCase());
  });
  const res = await fetch(server.url + "/api/credential", {
    headers: { authorization: basicAuth(server.password) },
    signal: AbortSignal.timeout(5000),
  });
  const body = await res.json().catch(() => ({}));
  checks.credentialCount = Array.isArray(body.data) ? body.data.length : -1;
  checks.credentialsEmpty = checks.credentialCount === 0;
  checks.portNotManual4096 = server.port !== 4096;
  checks.ok = checks.envIsolated && checks.credentialsEmpty && checks.portNotManual4096;
  return checks;
}

/** List files under a directory (helper for tests; [] when missing). */
export function listFiles(dir, depth = 2) {
  const out = [];
  const walk = (current, level) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(current, entry.name);
      out.push(full);
      if (entry.isDirectory() && level > 0) walk(full, level - 1);
    }
  };
  walk(dir, depth);
  return out;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const read = (flag, fallback) => {
    const i = argv.indexOf(flag);
    if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
    return fallback;
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("usage: node scripts/smoke-opencode.mjs [--cli <path>] [--port <n>] [--root <dir>] [--timeout <ms>]");
    console.log("Starts an isolated opencode serve (temp XDG_* dirs + free port) and prints its URL. The password is NOT printed.");
    return;
  }
  const cliPath = read("--cli", undefined);
  const port = read("--port", undefined);
  const rootArg = read("--root", undefined);
  const timeoutMs = read("--timeout", undefined);
  const server = await startOpencodeServer({
    ...(cliPath ? { cliPath } : {}),
    ...(port ? { port: Number(port) } : {}),
    ...(rootArg ? { rootDir: resolve(rootArg) } : {}),
    ...(timeoutMs ? { timeoutMs: Number(timeoutMs) } : {}),
  });
  const checks = await verifyIsolation(server).catch((error) => ({ ok: false, error: error.message }));
  console.log(JSON.stringify({
    url: server.url,
    pid: server.child.pid,
    version: server.info?.version,
    rootDir: server.rootDir,
    cliPath: server.cliPath,
    isolated: checks.ok,
  }, null, 2));
  console.log("password is held in memory only (never printed); press Ctrl+C to stop.");
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // Keep the process alive until interrupted.
  await new Promise(() => {});
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((error) => {
    console.error("smoke-opencode: " + String(error?.message || error));
    process.exit(1);
  });
}
