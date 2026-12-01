/**
 * Same-origin proxy route for the dsh-remote-lan GUI panel.
 *
 * Registers a `prefix` route on the DSHM web server (`ctx.webServer`) so the
 * panel can reach the remote desktop WITHOUT holding the LAN token: the token
 * stays in this host half. Auth model for the route:
 * - loopback/bound-address Host check (DNS-rebinding guard),
 * - same-origin check on the Origin header when present,
 * - custom `x-dsh-remote-lan-ui` header REQUIRED for writes (cannot be sent
 *   cross-origin without a CORS preflight, which this route never grants).
 */
import { errorText } from './util.js'

const ROUTE_PREFIX = '/dsh-remote-lan'
const UI_HEADER = 'x-dsh-remote-lan-ui'
const MAX_BODY = 64 * 1024

export function registerPanelRoute(ctx, { remote, log, getConfig }) {
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer
  if (webServer === undefined || typeof webServer.register !== 'function') {
    log?.('webServer 不可用：GUI 面板不可用（agent 工具不受影响）')
    return undefined
  }

  const unregister = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: (req, res) => {
      handle(req, res, { remote, log, webServer, getConfig }).catch((err) => {
        log?.(`route handler failed: ${errorText(err)}`)
        if (!res.writableEnded) writeJson(res, 500, { error: { message: 'internal error' } })
      })
    },
  })

  log?.(`GUI 代理路由已注册：${ROUTE_PREFIX}（同源 + Host 校验；写操作需要 ${UI_HEADER} 头）`)
  return unregister
}

async function handle(req, res, deps) {
  const { remote, webServer } = deps
  const originCheck = checkTrust(req, webServer)
  if (!originCheck.ok) {
    return writeJson(res, originCheck.status, { error: { message: originCheck.message } })
  }

  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname.slice(ROUTE_PREFIX.length) // '' | '/api/…' | '/stream/…'
  const parts = path.split('/').filter(Boolean)

  try {
    // ---------- proxied reads ----------------------------------------------
    if (req.method === 'GET' && path === '/api/status') {
      return writeJson(res, 200, await remote.status())
    }
    if (req.method === 'GET' && path === '/api/sessions') {
      return writeJson(res, 200, await remote.sessions())
    }
    if (req.method === 'GET' && path === '/api/jobs') {
      return writeJson(res, 200, await remote.jobs())
    }
    if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'sessions' && parts[2] !== undefined && parts[3] === 'events') {
      return writeJson(res, 200, await remote.sessionEvents(decodeSegment(parts[2]), {
        beforeSeq: url.searchParams.get('beforeSeq') ?? undefined,
        maxMessages: url.searchParams.get('maxMessages') ?? undefined,
      }))
    }
    if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'jobs' && parts[2] !== undefined && parts[3] === 'output') {
      return writeJson(res, 200, await remote.jobOutput(decodeSegment(parts[2]), { from: url.searchParams.get('from') ?? undefined }))
    }

    // ---------- proxied streams ---------------------------------------------
    if (req.method === 'GET' && path === '/stream/overview') {
      return await pipeStream(res, () => remote.stream(`${path}`), deps)
    }
    if (req.method === 'GET' && parts[0] === 'stream' && parts[1] === 'jobs' && parts[2] !== undefined) {
      return await pipeStream(res, () => remote.stream(`${path}${url.search}`), deps)
    }

    // ---------- proxied writes (header-gated) --------------------------------
    if (req.method === 'POST') {
      if (req.headers[UI_HEADER] !== '1') {
        return writeJson(res, 403, { error: { message: '缺少 UI 写操作头（防跨站）' } })
      }
      const body = await readBody(req)
      if (path === '/api/sessions/create') {
        return writeJson(res, 200, await remote.createSession(body))
      }
      if (parts[0] === 'api' && parts[1] === 'sessions' && parts[2] !== undefined && parts[3] === 'prompt') {
        return writeJson(res, 200, await remote.promptSession(decodeSegment(parts[2]), body))
      }
      if (parts[0] === 'api' && parts[1] === 'sessions' && parts[2] !== undefined && parts[3] === 'cancel') {
        return writeJson(res, 200, await remote.cancelSession(decodeSegment(parts[2])))
      }
      if (parts[0] === 'api' && parts[1] === 'jobs' && parts[2] !== undefined && parts[3] === 'kill') {
        return writeJson(res, 200, await remote.killJob(decodeSegment(parts[2]), body.reason))
      }
    }

    return writeJson(res, 404, { error: { message: 'unknown panel route' } })
  } catch (err) {
    const status = typeof err?.status === 'number' && err.status >= 400
      ? err.status
      : err?.code === 'bad-request' ? 400 : 502
    return writeJson(res, status, { error: { message: err?.message ?? 'remote request failed', code: err?.code ?? 'remote' } })
  }
}

/** Host/Origin/loopback trust checks for the same-origin panel route. */
function checkTrust(req, webServer) {
  const host = typeof req.headers?.host === 'string' ? req.headers.host.toLowerCase() : ''
  if (host.length === 0) return { status: 400, ok: false, message: '缺少 Host 头' }
  const hostOnly = host.split(':')[0]
  const loopback = hostOnly === '127.0.0.1' || hostOnly === '::1' || hostOnly === 'localhost'
  if (!loopback) {
    // non-loopback Hosts are only allowed when the web server itself is bound
    // to them (same machine, e.g. a LAN-bound DSHM GUI); otherwise reject.
    try {
      const origin = webServer.getOrigin?.()
      const bound = origin === undefined ? '' : new URL(origin).host.toLowerCase()
      if (host !== bound) return { status: 403, ok: false, message: 'Host 不在本机绑定范围内' }
    } catch {
      return { status: 403, ok: false, message: 'Host 不在本机绑定范围内' }
    }
  }
  const origin = req.headers?.origin
  if (typeof origin === 'string' && origin.length > 0 && origin !== 'null') {
    try {
      const expected = webServer.getOrigin?.() ?? ''
      if (new URL(origin).origin !== new URL(expected).origin) {
        return { status: 403, ok: false, message: '跨站请求被拒绝' }
      }
    } catch {
      return { status: 403, ok: false, message: '跨站请求被拒绝' }
    }
  }
  return { ok: true }
}

async function pipeStream(res, open, deps) {
  const { log } = deps
  const upstream = await open()
  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text().catch(() => '')
    return writeJson(res, upstream.status >= 400 ? upstream.status : 502, {
      error: { message: text || `stream failed (${upstream.status})` },
    })
  }
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
    'connection': 'keep-alive',
  })
  const reader = upstream.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.writableEnded) break
      res.write(Buffer.from(value))
    }
  } catch (err) {
    log?.(`stream pipe failed: ${errorText(err)}`)
  } finally {
    try {
      reader.releaseLock()
    } catch {}
    try {
      upstream.body?.cancel?.()
    } catch {}
    if (!res.writableEnded) res.end()
  }
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.destroy()
        return reject(new Error('request body too large'))
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        const err = new Error('invalid JSON body')
        err.status = 400
        err.code = 'bad-request'
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function writeJson(res, status, body) {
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

function decodeSegment(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}
