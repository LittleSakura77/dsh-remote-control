/**
 * Agent tools for dsh-remote-lan on DSHM.
 *
 * Tool shape verified against the live catalog (DSH 0.2.3-alpha.2,
 * cordis_inspect Service.listService → tools): flat `parameters` JSON schema,
 * `execute(args, exec)` returning JSON-safe data, and `output.render` mapping
 * the value to text ContentBlocks.
 */
import { RemoteError } from './remote.js'

const OUTPUT_SCHEMA = { type: 'object', description: 'JSON data owned by this tool.' }

/** Confirmation contract shared by every write tool. */
const CONFIRM_RULE = '这是写操作：调用前必须先向用户确认（例如用 ask_user 卡片或直接询问），用户明确同意后才允许传 confirm=true。未带 confirm=true 的调用会被拒绝。'

function paramObject(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

const sessionIdParam = {
  sessionId: { type: 'string', description: '远端 DSH 的会话 ID' },
}
const confirmParam = {
  confirm: { type: 'boolean', description: '必须为 true 才执行；仅在用户确认后传入' },
}

export function createToolRegistry({ remote, log }) {
  const definitions = []

  const define = ({ name, description, parameters, execute, readOnly = false }) => {
    definitions.push({
      name,
      description,
      parameters,
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [textBlock(renderValue(value))],
      },
      async execute(args) {
        log?.(`tool ${name}${readOnly ? '' : ' (write)'}`)
        try {
          return await execute(args ?? {})
        } catch (err) {
          return failure(err)
        }
      },
    })
  }

  // ---------- reads ---------------------------------------------------------
  define({
    name: 'remote_lan_status',
    description: '查看远端桌面 DSH 的连接状态与能力（dsh-remote-lan-server 概况：平台、会话数、任务数）。',
    parameters: paramObject({}),
    readOnly: true,
    async execute() {
      return ok(await remote.status())
    },
  })

  define({
    name: 'remote_lan_sessions',
    description: '列出远端桌面 DSH 的会话（按活跃排序；含是否正在运行、工作目录、更新时间）。',
    parameters: paramObject({
      max: { type: 'number', description: '最多返回条数，默认 50' },
    }),
    readOnly: true,
    async execute({ max }) {
      const data = await remote.sessions()
      const items = Array.isArray(data?.items) ? data.items : []
      const capped = typeof max === 'number' && max > 0 ? items.slice(0, Math.trunc(max)) : items.slice(0, 50)
      return ok({ total: items.length, items: capped })
    },
  })

  define({
    name: 'remote_lan_session_state',
    description: '查看远端某个会话的运行状态（running/队列/待输入）。',
    parameters: paramObject(sessionIdParam, ['sessionId']),
    readOnly: true,
    async execute({ sessionId }) {
      return ok(await remote.sessionState(requireText(sessionId, 'sessionId')))
    },
  })

  define({
    name: 'remote_lan_session_events',
    description: '读取远端某个会话的最近事件页（用户/助手消息、工具调用摘要），用于了解会话进展。',
    parameters: paramObject({
      ...sessionIdParam,
      beforeSeq: { type: 'number', description: '从此 seq 向前翻页（不传取最新）' },
      maxMessages: { type: 'number', description: '本页消息数上限，默认 40' },
    }, ['sessionId']),
    readOnly: true,
    async execute({ sessionId, beforeSeq, maxMessages }) {
      return ok(await remote.sessionEvents(requireText(sessionId, 'sessionId'), { beforeSeq, maxMessages }))
    },
  })

  define({
    name: 'remote_lan_jobs',
    description: '列出远端全部可见后台任务（bash/workflow 等；状态 running/stopping/completed/killed/failed 与实时进度行）。',
    parameters: paramObject({}),
    readOnly: true,
    async execute() {
      return ok(await remote.jobs())
    },
  })

  define({
    name: 'remote_lan_job_output',
    description: '读取远端某个后台任务的已保留输出（从 from 字节偏移续读，非消耗式）。',
    parameters: paramObject({
      jobId: { type: 'string', description: '任务 ID（remote_lan_jobs 返回的 id）' },
      from: { type: 'number', description: '起始字节偏移，默认 0' },
    }, ['jobId']),
    readOnly: true,
    async execute({ jobId, from }) {
      return ok(await remote.jobOutput(requireText(jobId, 'jobId'), { from }))
    },
  })

  // ---------- writes --------------------------------------------------------
  define({
    name: 'remote_lan_session_create',
    description: `在远端桌面 DSH 上新建会话，可选立即发送第一条消息。${CONFIRM_RULE}`,
    parameters: paramObject({
      cwd: { type: 'string', description: '远端工作目录（可选）' },
      agentPreset: { type: 'string', description: '远端 agent 预设名（可选）' },
      text: { type: 'string', description: '创建后立即发送的首条消息（可选）' },
      ...confirmParam,
    }, ['confirm']),
    async execute({ cwd, agentPreset, text, confirm }) {
      assertConfirmed(confirm)
      const created = await remote.createSession({ cwd, agentPreset })
      const result = { sessionId: created?.sessionId, agentPreset: created?.agentPreset, prompted: false }
      if (typeof text === 'string' && text.trim().length > 0) {
        await remote.promptSession(result.sessionId, { text, mode: 'queue' })
        result.prompted = true
      }
      return ok(result)
    },
  })

  define({
    name: 'remote_lan_session_prompt',
    description: `向远端已有会话发送消息/追问。mode=queue 排队（默认）、steer 运行中插入。可选 waitMs 等待回合结束并带回限量的助手输出。${CONFIRM_RULE}`,
    parameters: paramObject({
      ...sessionIdParam,
      text: { type: 'string', description: '要发送的消息文本' },
      mode: { type: 'string', enum: ['queue', 'steer'], description: '投递模式，默认 queue' },
      waitMs: { type: 'number', description: '等待回合结束的时长（ms，1000-120000，可选；等待结果受远端负载影响）' },
      maxMessages: { type: 'number', description: '等待返回时的输出条数上限（默认 6）' },
      ...confirmParam,
    }, ['sessionId', 'text', 'confirm']),
    async execute({ sessionId, text, mode, waitMs, maxMessages, confirm }) {
      assertConfirmed(confirm)
      const data = await remote.promptSession(requireText(sessionId, 'sessionId'), {
        text: requireText(text, 'text'),
        mode,
        waitMs,
        maxMessages,
      })
      return ok(data)
    },
  })

  define({
    name: 'remote_lan_session_cancel',
    description: `取消远端会话正在进行的回合（不丢弃待处理队列）。${CONFIRM_RULE}`,
    parameters: paramObject({ ...sessionIdParam, ...confirmParam }, ['sessionId', 'confirm']),
    async execute({ sessionId, confirm }) {
      assertConfirmed(confirm)
      return ok(await remote.cancelSession(requireText(sessionId, 'sessionId')))
    },
  })

  define({
    name: 'remote_lan_job_kill',
    description: `终止远端正在运行的后台任务。${CONFIRM_RULE}`,
    parameters: paramObject({
      jobId: { type: 'string', description: '任务 ID' },
      reason: { type: 'string', description: '终止原因（可选）' },
      ...confirmParam,
    }, ['jobId', 'confirm']),
    async execute({ jobId, reason, confirm }) {
      assertConfirmed(confirm)
      return ok(await remote.killJob(requireText(jobId, 'jobId'), reason))
    },
  })

  return definitions
}

// ---------- result shapes ---------------------------------------------------

function ok(value) {
  return value
}

function requireText(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RemoteError(`参数 ${name} 必须是非空字符串`, { code: 'bad-request' })
  }
  return value
}

function assertConfirmed(confirm) {
  if (confirm !== true) {
    throw new RemoteError(
      '需要用户确认：请先向用户确认操作内容，得到同意后把 confirm 设为 true 重试。本次调用未执行任何写操作。',
      { code: 'confirm-required' },
    )
  }
}

/** Thrown errors become JSON-safe failure values for the model. */
function failure(err) {
  const code = err instanceof RemoteError ? err.code : 'error'
  return {
    isError: true,
    code,
    message: err?.message ?? String(err),
    ...(err instanceof RemoteError && err.status ? { status: err.status } : {}),
  }
}

// ---------- rendering -------------------------------------------------------

function textBlock(text) {
  return { type: 'text', text }
}

const RENDER_CAP = 8_000

function renderValue(value) {
  if (value === undefined || value === null) return '(no data)'
  let text
  try {
    text = JSON.stringify(compact(value), null, 2)
  } catch {
    text = String(value)
  }
  if (text.length > RENDER_CAP) {
    return `${text.slice(0, RENDER_CAP)}\n…(截断，原始数据更长；可用分页参数缩小范围)`
  }
  return text
}

/** Drop bulky fields the model rarely needs, keyed by our own wire shapes. */
function compact(value) {
  if (Array.isArray(value)) return value.map(compact)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === 'records' && Array.isArray(item)) {
        out.records = item.slice(-20).map(compactRecord)
        if (item.length > 20) out.recordsTruncatedTo = 20
        continue
      }
      out[key] = compact(item)
    }
    return out
  }
  return value
}

function compactRecord(record) {
  if (!record || typeof record !== 'object') return record
  const event = record.event ?? record
  const base = { type: event.type, seq: event.seq, time: event.time }
  const data = event.data
  if (data && typeof data === 'object') {
    if (event.type === 'user/message' && typeof data.content !== 'undefined') {
      base.text = summarizeBlocks(data.content)
    } else if (event.type === 'assistant/message') {
      base.text = summarizeBlocks(data.content ?? data.blocks)
      if (typeof data.usage?.totalTokens === 'number') base.totalTokens = data.usage.totalTokens
    } else if (event.type === 'tool/call') {
      base.name = data.name
      base.arguments = clip(typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? ''), 200)
    } else if (event.type === 'tool/result') {
      base.summary = clip(JSON.stringify(data.message ?? data).slice(0, 300))
    } else {
      base.data = data
    }
  }
  return base
}

function summarizeBlocks(blocks) {
  if (typeof blocks === 'string') return clip(blocks, 600)
  if (!Array.isArray(blocks)) return undefined
  const parts = []
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return clip(parts.join('\n'), 600)
}

function clip(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}
