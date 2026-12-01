/**
 * HTTP client from the DSHM host half to the remote dsh-remote-lan-server.
 *
 * The token is resolved through the credentials seam on EVERY call (per-op
 * resolution; hot rotation applies to the next request). The value is never
 * cached, logged, or handed to the client UI.
 */
import { CONFIG_DEFAULTS } from './config.js'

export class RemoteError extends Error {
  constructor(message, { status = 0, code = 'network', body } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
}

export function normalizeConfig(rawConfig) {
  const source = rawConfig ?? {}
  const config = {}
  for (const key of Object.keys(CONFIG_DEFAULTS)) {
    const value = source[key]
    config[key] = value === undefined || value === null ? CONFIG_DEFAULTS[key] : value
  }
  if (typeof config.remoteUrl !== 'string' || config.remoteUrl.length === 0) {
    throw new Error('config.remoteUrl is required (e.g. http://192.168.1.20:8387)')
  }
  if (!/^https?:\/\//.test(config.remoteUrl)) {
    throw new Error(`config.remoteUrl must start with http:// or https:// (got "${config.remoteUrl}")`)
  }
  if (typeof config.tokenRef !== 'string' || config.tokenRef.length === 0) {
    throw new Error('config.tokenRef must name the credential holding the shared token')
  }
  return config
}

export function createRemote(deps) {
  const { getConfig, resolveToken } = deps

  const base = () => String(getConfig().remoteUrl).replace(/\/+$/, '')

  async function request(path, { method = 'GET', body, signal, timeoutMs } = {}) {
    const cfg = getConfig()
    const token = await resolveToken()
    if (typeof token !== 'string' || token.length === 0) {
      throw new RemoteError(
        `凭据 "${cfg.tokenRef}" 未配置：请先在凭据设置或环境中保存共享 token`,
        { code: 'token-unset' },
      )
    }
    const effectiveTimeout = timeoutMs ?? cfg.requestTimeoutMs
    const timeout = timeoutSignal(effectiveTimeout)
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/json, application/x-ndjson',
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (typeof AbortSignal !== 'undefined' && AbortSignal.any && timeout) {
      signal = AbortSignal.any([signal, timeout].filter(Boolean))
    } else if (timeout && !signal) {
      signal = timeout
    }
    let response
    try {
      response = await fetch(`${base()}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch (err) {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        throw new RemoteError(`远端请求超时（${effectiveTimeout}ms）：${method} ${path}`, { code: 'timeout' })
      }
      throw new RemoteError(`无法连接远端 DSH（${base()}）：${err?.message ?? String(err)}`, { code: 'network' })
    }
    const text = await response.text()
    let data = undefined
    if (text.length > 0) {
      try {
        data = JSON.parse(text)
      } catch {
        data = undefined
      }
    }
    if (!response.ok) {
      const message = data?.error?.message ?? `HTTP ${response.status}`
      throw new RemoteError(`远端返回 ${response.status}：${message}`, {
        status: response.status,
        code: data?.error?.code ?? 'http-error',
        body: data,
      })
    }
    return data
  }

  return {
    /** Raw NDJSON stream from the remote; body is piped through untouched. */
    async stream(path) {
      const cfg = getConfig()
      const token = await resolveToken()
      if (typeof token !== 'string' || token.length === 0) {
        throw new RemoteError(`凭据 "${cfg.tokenRef}" 未配置`, { code: 'token-unset' })
      }
      try {
        return await fetch(`${base()}${path}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}`, accept: 'application/x-ndjson' },
        })
      } catch (err) {
        throw new RemoteError(`无法连接远端 DSH（${base()}）：${err?.message ?? String(err)}`, { code: 'network' })
      }
    },
    async status() {
      return request('/status')
    },
    async sessions() {
      return request('/sessions')
    },
    async sessionState(sessionId) {
      return request(`/sessions/${enc(sessionId)}/state`)
    },
    async sessionEvents(sessionId, { beforeSeq, maxMessages } = {}) {
      const params = new URLSearchParams()
      if (beforeSeq !== undefined && beforeSeq !== null && beforeSeq !== '') params.set('beforeSeq', String(beforeSeq))
      if (maxMessages !== undefined && maxMessages !== null && maxMessages !== '') params.set('maxMessages', String(maxMessages))
      const query = params.toString()
      return request(`/sessions/${enc(sessionId)}/events${query ? `?${query}` : ''}`)
    },
    async createSession({ cwd, agentPreset, sessionId } = {}) {
      const body = { confirm: true }
      if (cwd) body.cwd = cwd
      if (agentPreset) body.agentPreset = agentPreset
      if (sessionId) body.sessionId = sessionId
      return request('/sessions/create', { method: 'POST', body })
    },
    async promptSession(sessionId, { text, mode = 'queue', waitMs, maxMessages, clientTimeZone } = {}) {
      const body = { confirm: true, text, mode }
      if (waitMs !== undefined) body.waitMs = waitMs
      if (maxMessages !== undefined) body.maxMessages = maxMessages
      if (clientTimeZone) body.clientTimeZone = clientTimeZone
      return request(`/sessions/${enc(sessionId)}/prompt`, { method: 'POST', body, timeoutMs: waitMs ? Math.max(30_000, waitMs + 10_000) : undefined })
    },
    async cancelSession(sessionId) {
      return request(`/sessions/${enc(sessionId)}/cancel`, { method: 'POST', body: { confirm: true } })
    },
    async jobs() {
      return request('/jobs')
    },
    async jobOutput(jobId, { from } = {}) {
      const query = from !== undefined && from !== null && from !== '' ? `?from=${encodeURIComponent(String(from))}` : ''
      return request(`/jobs/${enc(jobId)}/output${query}`)
    },
    async killJob(jobId, reason) {
      const body = { confirm: true }
      if (reason) body.reason = reason
      return request(`/jobs/${enc(jobId)}/kill`, { method: 'POST', body })
    },
  }
}

function enc(segment) {
  return encodeURIComponent(String(segment))
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return undefined
}
