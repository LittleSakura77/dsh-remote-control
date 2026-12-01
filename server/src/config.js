/**
 * Config schema for dsh-remote-lan-server.
 *
 * Schemastery is an optional peer: imported dynamically so the plugin still
 * loads (with defaults applied defensively in index.js) where the package is
 * absent. When present, Cordis validates + applies defaults through the
 * Standard Schema interface.
 */

let Schema
try {
  Schema = (await import('@deepseek-ai/schemastery')).default
} catch {
  Schema = undefined
}

/** Field list shared by the schema and the fallback defaults. */
export const CONFIG_DEFAULTS = {
  /** Bind address: one concrete interface IP. Loopback keeps it local-only. */
  host: '127.0.0.1',
  /** Listen port. */
  port: 8387,
  /** Credential reference (environment variable name) holding the token. */
  tokenRef: 'DSH_REMOTE_LAN_TOKEN',
  /** Per-operation budget for DSH service calls, ms. */
  timeoutMs: 15_000,
  /** Overview NDJSON stream cadence, ms. */
  overviewIntervalMs: 1_000,
  /** Job output stream poll cadence, ms. */
  jobPollMs: 500,
  /** Set false to keep the plugin loaded but not listening. */
  enabled: true,
}

export const Config = Schema
  ? Schema.object({
      host: Schema.string().role('url').description('绑定地址：本机一个具体网卡地址（禁止 0.0.0.0 等通配地址）').default(CONFIG_DEFAULTS.host),
      port: Schema.number().min(1).max(65_535).description('监听端口').default(CONFIG_DEFAULTS.port),
      tokenRef: Schema.string().description('凭据引用名（环境变量名），指向共享 token；每次请求重新解析').default(CONFIG_DEFAULTS.tokenRef),
      timeoutMs: Schema.number().min(1_000).max(120_000).description('调用 DSH 服务的单次超时').default(CONFIG_DEFAULTS.timeoutMs),
      overviewIntervalMs: Schema.number().min(250).max(60_000).description('overview 推送间隔').default(CONFIG_DEFAULTS.overviewIntervalMs),
      jobPollMs: Schema.number().min(100).max(30_000).description('任务输出轮询间隔').default(CONFIG_DEFAULTS.jobPollMs),
      enabled: Schema.boolean().description('是否启动监听').default(true),
    }).description('dsh-remote-lan-server 配置')
  : { '~standard': { version: 1, vendor: 'dsh-remote-lan-server', validate: (value) => ({ value }) } }
