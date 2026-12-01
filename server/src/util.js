/** Shared helpers for the dsh-remote-lan-server HTTP surface. */
import crypto from 'node:crypto'

/** JSON-safe clone of plain data; undefined passes through. */
export function json(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

/** Write one JSON response; tolerates already-ended sockets. */
export function sendJson(res, status, body) {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  if (!res.headersSent) {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    })
  }
  res.end(text)
}

export function sendError(res, status, code, message, extra = {}) {
  sendJson(res, status, { error: { code, message, ...extra } })
}

/**
 * Read a request body up to `limit` bytes and parse it as JSON.
 * Empty bodies resolve to `{}`. Rejects with a plain Error carrying `.status`.
 */
export function readJsonBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        const err = new Error('request body too large')
        err.status = 413
        req.destroy(err)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('request body must be a JSON object')
          err.status = 400
          return reject(err)
        }
        resolve(parsed)
      } catch {
        const err = new Error('request body is not valid JSON')
        err.status = 400
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

/**
 * Constant-time string comparison; both sides are hashed first so differing
 * lengths do not leak through timing of the raw compare.
 */
export function timingSafeEqualStrings(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest()
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest()
  return crypto.timingSafeEqual(ha, hb)
}

/** True when the address would bind every interface (rejected at load). */
export function isWildcardHost(host) {
  const normalized = String(host ?? '').trim().toLowerCase()
  return normalized === ''
    || normalized === '*'
    || normalized === '0.0.0.0'
    || normalized === '::'
    || normalized === '[::]'
    || normalized === '::ffff:0.0.0.0'
}

/** True for IPv4/IPv6 loopback literals (kept distinct from wildcard). */
export function isLoopbackHost(host) {
  const normalized = String(host ?? '').trim().toLowerCase()
  return normalized === 'localhost'
    || normalized.startsWith('127.')
    || normalized === '::1'
    || normalized === '[::1]'
    || normalized === '::ffff:127.0.0.1'
}

/** Parse `Authorization: Bearer <token>`; returns the token or undefined. */
export function bearerTokenOf(req) {
  const header = req.headers?.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match === null ? undefined : match[1].trim()
}

/** AbortSignal.timeout helper; callers must tolerate undefined on old node. */
export function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return undefined
}

/** Normalize one URL path segment: decode + reject empty/traversal shapes. */
export function safeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return undefined
  try {
    const decoded = decodeURIComponent(raw)
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('..')) return undefined
    return decoded
  } catch {
    return undefined
  }
}

/** Compact one error for wire reporting without leaking internals. */
export function errorText(err) {
  if (err === undefined || err === null) return 'unknown error'
  if (typeof err.message === 'string' && err.message.length > 0) return err.message
  return String(err)
}
