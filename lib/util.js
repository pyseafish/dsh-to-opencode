/**
 * opencode plugin — small shared helpers (Host side).
 */
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

/** Mask a secret so it can be shown in UI/logs without revealing it. */
export function maskSecret(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  if (value.length >= 12) return value.slice(0, 3) + '…' + value.slice(-4)
  if (value.length >= 6) return '••••' + value.slice(-2)
  return '••••'
}

/** Replace every occurrence of the given secrets in a text (for logs/errors). */
export function redact(text, secrets = []) {
  let out = String(text == null ? '' : text)
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('***')
  }
  return out
}

/** Absolute, normalized directory path; expands ~ and env vars. Empty -> ''. */
export function normalizeDir(input, { homedir = os.homedir(), cwd = process.cwd() } = {}) {
  if (typeof input !== 'string') return ''
  let p = input.trim()
  if (!p) return ''
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(homedir, p.slice(1))
  p = p.replace(/^%(\w+)%/g, (_, name) => process.env[name] || _)
  p = p.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, name) => process.env[name] || _)
  if (!path.isAbsolute(p)) p = path.resolve(cwd, p)
  p = path.normalize(p)
  // Strip a trailing separator except for a drive root (C:\) or filesystem root (/).
  if (p.length > 1 && !/^[A-Za-z]:[\\/]$/.test(p) && /[\\/]$/.test(p)) p = p.slice(0, -1)
  return p
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Resolve true when nothing is listening on host:port right now. */
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    try {
      server.listen({ port, host, exclusive: true })
    } catch {
      resolve(false)
    }
  })
}

/** First free port at or after startPort (inclusive), or null. */
export async function findFreePort(startPort, host = '127.0.0.1', maxTries = 20) {
  const start = Number.isFinite(Number(startPort)) ? Number(startPort) : 4097
  for (let i = 0; i < maxTries; i += 1) {
    const port = start + i
    if (port > 65535) break
    if (await isPortFree(port, host)) return port
  }
  return null
}

export function readJsonFile(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Write JSON atomically (temp file + rename) with restrictive permissions. */
export function writeJsonAtomic(file, value, { mode = 0o600 } = {}) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode })
  try {
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  try { fs.chmodSync(file, mode) } catch { /* best effort on Windows */ }
}

export function errorPayload(error) {
  return {
    code: error && error.code ? String(error.code) : 'internal_error',
    message: error && error.message ? String(error.message) : 'Unknown error',
  }
}

/** An error with a stable code and optional HTTP status. */
export class PluginError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message)
    this.name = 'PluginError'
    this.code = code
    this.statusCode = statusCode
  }
}
