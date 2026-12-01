/**
 * LAN HTTP surface for dsh-remote-lan-server.
 *
 * Security model:
 * - Binds exactly ONE configured address (never a wildcard; rejected at load).
 * - Every request needs `Authorization: Bearer <token>`; the token is resolved
 *   through the credentials seam by reference name on EVERY request (hot
 *   rotation applies to the next request, values never cached or logged).
 * - Write operations additionally require `confirm: true` in the JSON body.
 * - Plain HTTP on the LAN: the token is the only secret; run inside a trusted
 *   network (see README).
 */
import http from 'node:http'
import { GatewayError } from './gateway.js'
import {
  bearerTokenOf,
  errorText,
  isWildcardHost,
  readJsonBody,
  safeSegment,
  sendError,
  sendJson,
  timingSafeEqualStrings,
} from './util.js'

export function createServerSurface(deps) {
  const { gateway, log, resolveToken } = deps
  const config = deps.config ?? {}
  const overviewIntervalMs = clampInt(config.overviewIntervalMs, 250, 60_000, 1_000)
  const jobPollMs = clampInt(config.jobPollMs, 100, 30_000, 500)
  const streams = new Set()

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      // last-resort guard: routing already maps GatewayError / body errors
      log?.(`http handler failed: ${errorText(err)}`)
      if (!res.writableEnded) sendError(res, 500, 'internal', 'internal error')
    })
  })

  /** Map one routing error onto the wire; keeps the error table honest. */
  function mapError(res, err) {
    if (res.writableEnded) return
    if (err instanceof GatewayError) {
      return sendError(res, err.status, err.code, err.message)
    }
    const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 500
    if (status === 500) {
      log?.(`route error: ${errorText(err)}`)
      return sendError(res, 500, 'internal', 'internal error')
    }
    const code = typeof err?.code === 'string' && err.code.length > 0 ? err.code : 'bad-request'
    return sendError(res, status, code, errorText(err))
  }

  /** Reject wildcard binds before listen is ever attempted. */
  function assertBindableHost() {
    const host = config.host
    if (isWildcardHost(host)) {
      throw new Error(`refusing to bind wildcard host "${host}"; configure one concrete LAN address (or loopback)`)
    }
  }

  async function authorize(req) {
    const presented = bearerTokenOf(req)
    if (presented === undefined) return { ok: false, status: 401, code: 'unauthorized', message: 'missing bearer token' }
    let expected
    try {
      expected = await resolveToken()
    } catch (err) {
      return { ok: false, status: 503, code: 'token-unavailable', message: `token reference could not be resolved: ${errorText(err)}` }
    }
    if (typeof expected !== 'string' || expected.length === 0) {
      return { ok: false, status: 503, code: 'token-unset', message: `credential "${config.tokenRef}" is not configured on this host` }
    }
    if (!timingSafeEqualStrings(presented, expected)) {
      return { ok: false, status: 401, code: 'unauthorized', message: 'invalid token' }
    }
    return { ok: true }
  }

  function requireConfirm(body, res, action) {
    if (body?.confirm === true) return true
    sendError(res, 400, 'confirm-required', `${action} is a write operation; pass confirm:true (the client must confirm with the user first)`)
    return false
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const parts = url.pathname.split('/').filter(Boolean)

    // -------- unauthenticated: only a bare connectivity probe on the root ----
    // No host facts, no version details; just enough to tell "port open".
    if (parts.length === 0) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        return sendJson(res, 200, { name: 'dsh-remote-lan-server', auth: 'bearer' })
      }
      return sendError(res, 405, 'method-not-allowed', 'use GET')
    }

    // -------- everything else requires the bearer token ----------------------
    const auth = await authorize(req)
    if (!auth.ok) return sendError(res, auth.status, auth.code, auth.message)

    try {
      return await routeRequest(req, res, url, parts)
    } catch (err) {
      return mapError(res, err)
    }
  }

  async function routeRequest(req, res, url, parts) {
    const [head, second, third] = parts

    if (req.method === 'GET' && head === 'status') {
      return sendJson(res, 200, await gateway.status())
    }

    // ------------- sessions ---------------------------------------------------
    if (head === 'sessions') {
      if (second === undefined) {
        if (req.method === 'GET') {
          return sendJson(res, 200, await gateway.listSessions({ max: url.searchParams.get('max') ?? undefined }))
        }
        return sendError(res, 405, 'method-not-allowed', 'use GET or POST')
      }
      if (second === 'create' && req.method === 'POST') {
        const body = await readJsonBody(req)
        if (!requireConfirm(body, res, 'create a session')) return
        log?.(`write: create session cwd=${body.cwd ?? '-'} preset=${body.agentPreset ?? '-'}`)
        return sendJson(res, 200, await gateway.createSession(body))
      }
      const sessionId = safeSegment(second)
      if (sessionId === undefined) return sendError(res, 400, 'bad-request', 'invalid session id segment')
      if (third === undefined && req.method === 'GET') {
        return sendJson(res, 200, await gateway.sessionState(sessionId))
      }
      if (third === 'state' && req.method === 'GET') {
        return sendJson(res, 200, await gateway.sessionState(sessionId))
      }
      if (third === 'events' && req.method === 'GET') {
        return sendJson(res, 200, await gateway.sessionEvents(sessionId, {
          beforeSeq: url.searchParams.get('beforeSeq') ?? undefined,
          maxMessages: url.searchParams.get('maxMessages') ?? undefined,
        }))
      }
      if (third === 'prompt' && req.method === 'POST') {
        const body = await readJsonBody(req)
        if (!requireConfirm(body, res, 'send a prompt')) return
        log?.(`write: prompt session=${sessionId} mode=${body.mode ?? 'queue'} wait=${body.waitMs ?? 0}`)
        return sendJson(res, 200, await gateway.promptSession(sessionId, body))
      }
      if (third === 'cancel' && req.method === 'POST') {
        const body = await readJsonBody(req)
        if (!requireConfirm(body, res, 'cancel a session turn')) return
        log?.(`write: cancel session=${sessionId}`)
        return sendJson(res, 200, await gateway.cancelSession(sessionId))
      }
      return sendError(res, 404, 'not-found', 'unknown session route')
    }

    // ------------- jobs --------------------------------------------------------
    if (head === 'jobs') {
      if (second === undefined) {
        if (req.method === 'GET') return sendJson(res, 200, await gateway.listJobs())
        return sendError(res, 405, 'method-not-allowed', 'use GET')
      }
      const jobId = safeSegment(second)
      if (jobId === undefined) return sendError(res, 400, 'bad-request', 'invalid job id segment')
      if (third === undefined && req.method === 'GET') {
        const view = await gateway.jobView(jobId)
        return sendJson(res, 200, { job: view })
      }
      if (third === 'output' && req.method === 'GET') {
        return sendJson(res, 200, await gateway.jobOutput(jobId, { from: url.searchParams.get('from') ?? undefined }))
      }
      if (third === 'kill' && req.method === 'POST') {
        const body = await readJsonBody(req)
        if (!requireConfirm(body, res, 'kill a job')) return
        log?.(`write: kill job=${jobId} reason=${body.reason ?? '-'}`)
        return sendJson(res, 200, await gateway.killJob(jobId, body.reason))
      }
      return sendError(res, 404, 'not-found', 'unknown job route')
    }

    // ------------- NDJSON streams ---------------------------------------------
    if (head === 'stream' && req.method === 'GET') {
      if (second === 'overview') return streamOverview(req, res)
      const jobId = safeSegment(second ?? '')
      if (jobId !== undefined) return streamJobOutput(req, res, jobId, url.searchParams)
      return sendError(res, 404, 'not-found', 'unknown stream route')
    }

    return sendError(res, 404, 'not-found', 'unknown route')
  }

  /** Register one NDJSON stream with lifecycle bookkeeping. */
  function openStream(req, res, label, tick) {
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'connection': 'keep-alive',
    })
    const entry = { res, label, timer: undefined, closed: false }
    const close = () => {
      if (entry.closed) return
      entry.closed = true
      if (entry.timer !== undefined) clearInterval(entry.timer)
      streams.delete(entry)
      try {
        res.end()
      } catch {}
    }
    streams.add(entry)
    req.on('close', close)
    res.on('close', close)
    entry.close = close
    const writeFrame = (frame) => {
      if (entry.closed || res.writableEnded) return close()
      try {
        res.write(`${JSON.stringify(frame)}\n`)
      } catch {
        close()
      }
    }
    writeFrame({ type: 'open', stream: label, t: Date.now() })
    entry.tick = async () => {
      try {
        await tick(writeFrame, entry)
      } catch (err) {
        writeFrame({ type: 'error', message: errorText(err), t: Date.now() })
      }
    }
    entry.timer = setInterval(() => {
      void entry.tick()
    }, label === 'overview' ? overviewIntervalMs : jobPollMs)
    void entry.tick()
    return entry
  }

  function streamOverview(req, res) {
    openStream(req, res, 'overview', async (writeFrame) => {
      const [sessions, jobs] = await Promise.all([
        gateway.listSessions().catch(() => ({ items: [], error: true })),
        gateway.listJobs().catch(() => ({ items: [], error: true })),
      ])
      writeFrame({ type: 'overview', t: Date.now(), sessions: sessions.items, jobs: jobs.items })
    })
  }

  function streamJobOutput(req, res, jobId, searchParams) {
    let from = Number(searchParams.get('from') ?? 0)
    if (!Number.isFinite(from) || from < 0) from = 0
    let done = false
    openStream(req, res, 'job', async (writeFrame, entry) => {
      if (done) return
      const read = await gateway.jobOutput(jobId, { from })
      from = read.next
      if (Array.isArray(read.chunks) && read.chunks.length > 0) {
        writeFrame({ type: 'out', chunks: read.chunks, next: read.next, lossy: read.lossy === true })
      }
      const status = read.job?.status
      if (status === 'completed' || status === 'killed' || status === 'failed') {
        done = true
        writeFrame({ type: 'end', job: read.job })
        entry.close()
      } else {
        writeFrame({ type: 'status', job: read.job })
      }
    })
  }

  return {
    server,
    assertBindableHost,
    /** Active NDJSON stream count (for status logging). */
    get streamCount() {
      return streams.size
    },
    async listen() {
      assertBindableHost()
      const port = clampInt(config.port, 1, 65_535, 8387)
      const host = config.host
      await new Promise((resolve, reject) => {
        const onError = (err) => reject(err)
        server.once('error', onError)
        server.listen(port, host, () => {
          server.removeListener('error', onError)
          resolve()
        })
      })
      return { host, port }
    },
    async close() {
      for (const entry of [...streams]) {
        entry.closed = true
        if (entry.timer !== undefined) clearInterval(entry.timer)
        try {
          entry.res.end()
        } catch {}
      }
      streams.clear()
      await new Promise((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}
