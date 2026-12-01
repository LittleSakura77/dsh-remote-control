/**
 * Config schema for dsh-remote-lan (DSHM side).
 * Same optional-peer strategy as the server half.
 */

let Schema
try {
  Schema = (await import('@deepseek-ai/schemastery')).default
} catch {
  Schema = undefined
}

export const CONFIG_DEFAULTS = {
  /** Remote server origin (the desktop side). Example: http://192.168.1.20:8387 */
  remoteUrl: 'http://127.0.0.1:8387',
  /** Credential reference holding the same token the server expects. */
  tokenRef: 'DSH_REMOTE_LAN_TOKEN',
  /** Per-request budget, ms. */
  requestTimeoutMs: 15_000,
  /** Register the agent tools (set false to ship the GUI proxy route only). */
  toolsEnabled: true,
}

export const Config = Schema
  ? Schema.object({
      remoteUrl: Schema.string().role('url').description('远端桌面 DSH 上 dsh-remote-lan-server 的地址，例如 http://192.168.1.20:8387').default(CONFIG_DEFAULTS.remoteUrl),
      tokenRef: Schema.string().description('凭据引用名（环境变量名），与远端共享同一个 token').default(CONFIG_DEFAULTS.tokenRef),
      requestTimeoutMs: Schema.number().min(1_000).max(120_000).description('单次请求超时').default(CONFIG_DEFAULTS.requestTimeoutMs),
      toolsEnabled: Schema.boolean().description('是否注册 agent 工具（GUI 代理路由不受此项控制）').default(true),
    }).description('dsh-remote-lan 配置')
  : { '~standard': { version: 1, vendor: 'dsh-remote-lan', validate: (value) => ({ value }) } }
