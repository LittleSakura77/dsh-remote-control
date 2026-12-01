/**
 * dsh-remote-lan — DSHM host half.
 *
 * Owns the LAN token (via the credentials seam), exposes agent tools that
 * control the remote desktop DSH, and registers a same-origin proxy route for
 * the GUI panel. The token never leaves this side; the panel talks to the
 * route with cookie-authenticated same-origin requests.
 */
import { Config, CONFIG_DEFAULTS } from './config.js'
import { createRemote, normalizeConfig } from './remote.js'
import { errorText } from './util.js'

export { Config }

const PLUGIN_ID = 'dsh-remote-lan'

export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  const log = (message) => {
    // stdio discipline: diagnostics go to stderr only
    try {
      process.stderr.write(`[${PLUGIN_ID}] ${message}\n`)
    } catch {}
  }

  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : ctx.credentials
  if (credentials === undefined || typeof credentials.resolve !== 'function') {
    throw new Error(`credential service is not available; cannot resolve "${config.tokenRef}"`)
  }

  /** Fresh resolution on every call (hot rotation applies immediately). */
  const resolveToken = async () => {
    const resolved = await credentials.resolve(config.tokenRef)
    return resolved?.value
  }

  const remote = createRemote({
    getConfig: () => config,
    resolveToken,
  })

  const summary = [
    `远端=${config.remoteUrl}`,
    `凭据=${config.tokenRef}`,
  ]
  if (typeof config.remoteUrl === 'string' && /127\.0\.0\.1|localhost/.test(config.remoteUrl)) {
    summary.push('提示：remoteUrl 指向本机回环；若远端是另一台电脑，请配置其局域网地址')
  }

  if (config.toolsEnabled !== false) {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
    if (tools === undefined || typeof tools.register !== 'function') {
      log('tools 服务不可用：未注册 agent 工具')
    } else {
      const { createToolRegistry } = await import('./tools.js')
      const definitions = createToolRegistry({ remote, log })
      for (const definition of definitions) {
        tools.register(definition)
      }
      log(`已注册 ${definitions.length} 个 agent 工具（remote_lan_*）`)
    }
  }

  const { registerPanelRoute } = await import('./route.js')
  const unregisterRoute = registerPanelRoute(ctx, { remote, log, getConfig: () => config })

  log(summary.join('；'))

  ctx.effect(() => {
    if (typeof unregisterRoute === 'function') unregisterRoute()
  }, `${PLUGIN_ID}:route`)

  return { config }
}

/** Re-export for tests. */
export { CONFIG_DEFAULTS, errorText }
