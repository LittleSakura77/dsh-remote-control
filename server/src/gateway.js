/**
 * In-process gateway from the LAN HTTP surface to the DSH host services.
 *
 * Signatures verified against the live Cordis catalog (DSH 0.2.3-alpha.2,
 * cordis_inspect Service.listService) for `sessionController`, `jobs` and
 * `agents`. The gateway degrades loudly per operation when a service is
 * absent instead of failing plugin load, because desktop DSH compositions
 * vary more than the DSHM runtime this was verified on.
 *
 * Jobs access fence (dsh-jobs-local): `list/get/readAt/kill` take a caller
 * SessionId; with caller omitted only UNOWNED jobs are visible, and touching
 * an owned job without its owner id throws a foreign-session error. The
 * gateway therefore keeps an owner index (jobId -> JobView.owner) built from
 * roster scans, and every single-job operation passes the indexed owner as
 * the caller.
 */
import { errorText, timeoutSignal } from './util.js'

export class GatewayError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function badGateway(message) {
  return new GatewayError(503, 'service-unavailable', message)
}

function notFound(message) {
  return new GatewayError(404, 'not-found', message)
}

/** Normalize one service lookup into the service or throw 503. */
function need(service, key) {
  if (service === undefined || service === null) {
    throw badGateway(`DSH service "${key}" is not available in this composition`)
  }
  return service
}

/** One gateway operation with a bounded lifetime. */
async function bounded(ms, run) {
  const signal = timeoutSignal(ms)
  try {
    return await run(signal)
  } catch (err) {
    if (err instanceof GatewayError) throw err
    const name = err?.name ?? ''
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new GatewayError(504, 'upstream-timeout', `DSH operation timed out after ${ms}ms`)
    }
    // RemoteError family from the gateway controllers (session/not-found, …)
    const code = typeof err?.code === 'string' ? err.code : ''
    if (code === 'session/not-found' || code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw notFound(`session not found`)
    }
    throw new GatewayError(500, 'upstream-failed', errorText(err))
  }
}

/**
 * Build the gateway object. Pure factory so tests can pass mock services.
 * @param {object} deps - { getSessionController, getJobs, getAgents, timeoutMs }
 */
export function createGateway(deps) {
  const timeoutMs = deps.timeoutMs ?? 15_000

  const requireSessionController = () => need(deps.getSessionController?.(), 'sessionController')
  const requireJobs = () => need(deps.getJobs?.(), 'jobs')
  const liveAgents = () => deps.getAgents?.()?.list?.() ?? []

  /**
   * Owner index: jobId -> JobView.owner (undefined = known unowned).
   * Refreshed by every roster scan; single-job operations fall back to a scan.
   */
  const ownerIndex = new Map()

  /** One roster scan; refreshes the owner index and returns deduped views. */
  function scanRoster(jobs) {
    const seen = new Set()
    const items = []
    const push = (view) => {
      if (view?.id === undefined || seen.has(view.id)) return
      seen.add(view.id)
      ownerIndex.set(view.id, view.owner)
      items.push(view)
    }
    for (const view of jobs.list() ?? []) push(view)
    for (const agent of liveAgents()) {
      if (typeof agent?.id !== 'string') continue
      try {
        for (const view of jobs.list(agent.id) ?? []) push(view)
      } catch {
        // one dead agent must not hide the rest of the roster
      }
    }
    return items
  }

  /** Resolve the fence caller for one job; undefined is valid (unowned/unknown). */
  function callerFor(jobs, jobId) {
    if (ownerIndex.has(jobId)) return ownerIndex.get(jobId)
    try {
      for (const view of scanRoster(jobs)) {
        if (view.id === jobId) return view.owner
      }
    } catch {
      // scan failure keeps the caller undefined; the registry answers 404-ish
    }
    return undefined
  }

  return {
    /** Host facts for GET /status (never throws beyond 503 text). */
    async status() {
      const sessions = await bounded(timeoutMs, async (signal) => {
        const controller = requireSessionController()
        return await controller.list({}, signal)
      }).catch(() => undefined)
      let jobsCount = 0
      let jobsOk = false
      try {
        jobsCount = scanRoster(requireJobs()).length
        jobsOk = true
      } catch {}
      return {
        name: 'dsh-remote-lan-server',
        protocol: 1,
        uptimeMs: Math.round(process.uptime() * 1000),
        pid: process.pid,
        platform: process.platform,
        node: process.version,
        now: Date.now(),
        sessions: sessions?.items?.length ?? null,
        jobs: jobsOk ? jobsCount : null,
        liveAgents: liveAgents().length,
        capabilities: {
          sessions: sessions !== undefined,
          jobs: jobsOk,
          prompt: true,
          wait: true,
        },
      }
    },

    /** GET /sessions — visible summaries ordered by activity. */
    async listSessions({ max = 200 } = {}) {
      return bounded(timeoutMs, async (signal) => {
        const controller = requireSessionController()
        const value = await controller.list({}, signal)
        const items = Array.isArray(value?.items) ? value.items : []
        return { items: items.slice(0, Math.max(1, Math.min(max, 500))) }
      })
    },

    /** GET /sessions/:id/state */
    async sessionState(sessionId) {
      return bounded(timeoutMs, async (signal) => {
        const controller = requireSessionController()
        return await controller.state({ sessionId }, signal)
      })
    },

    /** GET /sessions/:id/events?beforeSeq=&maxMessages= */
    async sessionEvents(sessionId, { beforeSeq, maxMessages } = {}) {
      return bounded(timeoutMs, async (signal) => {
        const controller = requireSessionController()
        const request = {
          address: { kind: 'session', sessionId },
          maxMessages: clampInt(maxMessages, 1, 200, 40),
        }
        if (beforeSeq !== undefined && beforeSeq !== null && Number.isFinite(Number(beforeSeq))) {
          request.beforeSeq = Math.trunc(Number(beforeSeq))
        }
        return await controller.events(request, signal)
      })
    },

    /** POST /sessions — create one ordinary session. */
    async createSession({ cwd, agentPreset, sessionId } = {}) {
      return bounded(timeoutMs, async () => {
        const controller = requireSessionController()
        const request = {}
        if (typeof cwd === 'string' && cwd.length > 0) request.cwd = cwd
        if (typeof agentPreset === 'string' && agentPreset.length > 0) request.agentPreset = agentPreset
        if (typeof sessionId === 'string' && sessionId.length > 0) request.sessionId = sessionId
        return await controller.create(request)
      })
    },

    /**
     * POST /sessions/:id/prompt — admit one prompt; optionally wait bounded
     * for quiescence and return the assistant output window.
     */
    async promptSession(sessionId, { text, mode = 'queue', clientTimeZone, waitMs, maxMessages } = {}) {
      return bounded(timeoutMs + Math.max(0, Number(waitMs) || 0), async (signal) => {
        const controller = requireSessionController()
        const content = promptContentOf(text)
        const request = {
          requestId: requestIdOf(),
          sessionId,
          mode: mode === 'steer' ? 'steer' : 'queue',
          content,
        }
        if (typeof clientTimeZone === 'string' && clientTimeZone.length > 0) {
          request.clientTimeZone = clientTimeZone
        }
        const value = await controller.prompt(request, signal)
        if (value?.accepted !== true) {
          throw new GatewayError(502, 'prompt-rejected', 'session controller did not accept the prompt')
        }
        if (!Number.isFinite(Number(waitMs)) || Number(waitMs) <= 0) {
          return { accepted: true, mode: request.mode, waited: false }
        }
        const waitValue = await controller.wait(
          {
            sessionId,
            timeoutMs: clampInt(waitMs, 1_000, 120_000, 30_000),
            maxMessages: clampInt(maxMessages, 1, 50, 6),
          },
          signal,
        )
        return {
          accepted: true,
          mode: request.mode,
          waited: true,
          reason: waitValue?.reason ?? null,
          state: waitValue?.state ?? null,
          output: waitValue?.output ?? null,
        }
      })
    },

    /** POST /sessions/:id/cancel */
    async cancelSession(sessionId) {
      return bounded(timeoutMs, async () => {
        const controller = requireSessionController()
        return await controller.cancel({ sessionId })
      })
    },

    /**
     * GET /jobs — roster across unowned jobs plus every live agent's visible
     * set (the Remote `job.list` requires one session; the registry accepts a
     * caller id per call, so we aggregate and dedupe). Refreshes the owner
     * index as a side effect.
     */
    async listJobs() {
      return bounded(timeoutMs, async () => {
        const jobs = requireJobs()
        return { items: scanRoster(jobs) }
      })
    },

    /** GET /jobs/:id/output?from=N — non-consuming retained-window read. */
    async jobOutput(jobId, { from } = {}) {
      return bounded(timeoutMs, async () => {
        const jobs = requireJobs()
        const start = Number.isFinite(Number(from)) && Number(from) >= 0 ? Math.trunc(Number(from)) : 0
        const read = await jobs.readAt(jobId, start, callerFor(jobs, jobId))
        return {
          job: read?.job ?? null,
          chunks: read?.chunks ?? [],
          next: read?.next ?? start,
          lossy: read?.lossy === true,
        }
      }).catch((err) => {
        // registry throws for unknown/fenced jobs — normalize to 404
        if (err instanceof GatewayError) throw err
        throw notFound(`job not found: ${errorText(err)}`)
      })
    },

    /** POST /jobs/:id/kill — the indexed owner is passed as the fence caller. */
    async killJob(jobId, reason) {
      return bounded(timeoutMs, async () => {
        const jobs = requireJobs()
        const outcome = jobs.kill(
          jobId,
          callerFor(jobs, jobId),
          typeof reason === 'string' && reason.length > 0 ? reason : 'cancelled via dsh-remote-lan',
        )
        return { outcome }
      }).catch((err) => {
        if (err instanceof GatewayError) throw err
        throw notFound(`job not found: ${errorText(err)}`)
      })
    },

    /** Job projection for stream frames. */
    async jobView(jobId) {
      return bounded(timeoutMs, async () => {
        const jobs = requireJobs()
        return await jobs.get(jobId, callerFor(jobs, jobId))
      })
    },
  }
}

/** PromptContentPart[] from a plain text (verified wire shape: text part only). */
function promptContentOf(text) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new GatewayError(400, 'bad-request', 'text is required for a prompt')
  }
  return [{ type: 'text', text }]
}

/** Branded-at-compile-time only; a UUID string satisfies the wire format. */
function requestIdOf() {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}
