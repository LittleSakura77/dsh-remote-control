/**
 * dsh-remote-lan-server — LAN HTTP control surface for a remote DSH host.
 *
 * Runs INSIDE the desktop DSH host process and talks to sessionController /
 * jobs / agents in-process. Binds one configured address, authenticates every
 * request with a shared token resolved via the credentials seam, and exposes
 * sessions / jobs reads plus confirm-gated writes (create, prompt, cancel,
 * kill) with NDJSON progress streams.
 */
import { CONFIG_DEFAULTS, Config } from './config.js'

export { Config }

const PLUGIN_ID = 'dsh-remote-lan-server'

export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  const log = (message) => {
    // stdio discipline: diagnostics go to stderr only
    try {
      process.stderr.write(`[${PLUGIN_ID}] ${message}\n`)
    } catch {}
  }

  if (config.enabled === false) {
    log('disabled by config; not listening')
    return
  }

  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : ctx.credentials
  if (credentials === undefined || typeof credentials.resolve !== 'function') {
    throw new Error(`credential service is not available; cannot resolve "${config.tokenRef}"`)
  }

  /** Resolve the shared token by reference, fresh for every request. */
  const resolveToken = async () => {
    const resolved = await credentials.resolve(config.tokenRef)
    return resolved?.value
  }

  // Lazy service accessors keep plugin load tolerant to composition variants.
  const getSessionController = () => (typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController)
  const getJobs = () => (typeof ctx.get === 'function' ? ctx.get('jobs') : ctx.jobs)
  const getAgents = () => (typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents)

  const [{ createGateway }, { createServerSurface }] = await Promise.all([
    import('./gateway.js'),
    import('./httpd.js'),
  ])
  const gateway = createGateway({
    getSessionController,
    getJobs,
    getAgents,
    timeoutMs: config.timeoutMs,
  })
  const surface = createServerSurface({ gateway, log, resolveToken, config })
  const { host, port } = await surface.listen()
  log(`listening on ${host}:${port} (plain HTTP; token="${config.tokenRef}" via credentials seam; writes require confirm:true)`)
  if (isRoutableLan(host)) {
    log('bound to a LAN address: keep this port inside a trusted network')
  }

  ctx.effect(() => surface.close().then(() => log('listener closed')), PLUGIN_ID)

  return { config }
}

function normalizeConfig(rawConfig) {
  const source = rawConfig ?? {}
  const config = {}
  for (const key of Object.keys(CONFIG_DEFAULTS)) {
    const value = source[key]
    config[key] = value === undefined || value === null ? CONFIG_DEFAULTS[key] : value
  }
  if (typeof config.tokenRef !== 'string' || config.tokenRef.length === 0) {
    throw new Error('config.tokenRef must name the credential (environment variable) holding the shared token')
  }
  return config
}

/** Rough "is this a non-loopback LAN/global address" check for the warning. */
function isRoutableLan(host) {
  const normalized = String(host ?? '').toLowerCase()
  if (normalized.startsWith('127.') || normalized === 'localhost' || normalized === '::1') return false
  if (normalized === '0.0.0.0' || normalized === '::') return true // wildcard already rejected at load
  return true
}
