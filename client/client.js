/**
 * dsh-remote-lan client bundle (browser half).
 *
 * Hand-authored source in the static client-module protocol (verified against
 * the running DSHM composition and the ds-bot reference bundle):
 *   window.__ModuleLoader__.load({ id, factory: (require) => exports })
 * The factory returns { apply(ctx) }; React arrives through require('react').
 *
 * The panel renders into two seats: the sidebar panel icon (sidebar.panellist)
 * and a fresh main-panel key (main/key=dsh-remote-lan) — no shipped seat is
 * shadowed. All data flows through the same-origin proxy route registered by
 * the host half (/dsh-remote-lan/*): the LAN token never reaches this page.
 *
 * Styles use --bt-* tokens with --dsw-* fallbacks (the DSHM composition
 * registers --dsw-alias-*; --bt-* is preferred when the host provides it).
 */
/* global window, document, fetch, AbortController, setInterval, clearInterval, setTimeout, clearTimeout, location */
window.__ModuleLoader__.load({
  id: 'dsh-remote-lan',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const PANEL_ID = 'dsh-remote-lan'
    const API = '/dsh-remote-lan'

    // ------------------------------------------------------------------ css --
    const CSS = `
.drl-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--bt-ink,var(--dsw-alias-label-primary,inherit));background:var(--bt-bg,var(--dsw-alias-bg-base,transparent));font-size:13px;overflow:hidden}
.drl-header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--bt-line,var(--dsw-alias-border-l1,rgba(128,128,128,.25)))}
.drl-title{font-weight:600;font-size:13px}
.drl-dot{width:8px;height:8px;border-radius:50%;background:var(--bt-warn,var(--dsw-alias-state-warn-primary,#c90));flex:none}
.drl-dot.ok{background:var(--bt-green,var(--dsw-alias-state-success-primary,#2a9));}
.drl-dot.bad{background:var(--bt-danger,var(--dsw-alias-state-error-primary,#e44));}
.drl-tabs{display:flex;gap:2px;padding:6px 10px;border-bottom:1px solid var(--bt-line,var(--dsw-alias-border-l1,rgba(128,128,128,.25)))}
.drl-tab{border:none;background:transparent;color:var(--bt-ink2,var(--dsw-alias-label-secondary,inherit));padding:4px 10px;border-radius:8px;cursor:pointer;font-size:12px}
.drl-tab.on{background:var(--bt-card,var(--dsw-alias-bg-layer-2,rgba(128,128,128,.15)));color:var(--bt-ink,var(--dsw-alias-label-primary,inherit));font-weight:600}
.drl-body{flex:1;min-height:0;overflow:auto;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
.drl-row{border:1px solid var(--bt-line,var(--dsw-alias-border-l1,rgba(128,128,128,.22)));border-radius:10px;background:var(--bt-card,var(--dsw-alias-bg-layer-1,transparent));padding:8px 10px;cursor:pointer}
.drl-row.sel{border-color:var(--bt-accent,var(--dsw-alias-brand-primary,#4a8))}
.drl-rowtop{display:flex;align-items:center;gap:6px}
.drl-grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.drl-sub{color:var(--bt-ink3,var(--dsw-alias-label-tertiary,inherit));font-size:11px;margin-top:2px}
.drl-badge{flex:none;font-size:10px;padding:1px 6px;border-radius:999px;background:var(--bt-card,var(--dsw-alias-bg-layer-2,rgba(128,128,128,.15)));color:var(--bt-ink2,var(--dsw-alias-label-secondary,inherit))}
.drl-badge.run{background:color-mix(in srgb,var(--bt-green,var(--dsw-alias-state-success-primary,#2a9)) 18%,transparent);color:var(--bt-green,var(--dsw-alias-state-success-primary,#2a9))}
.drl-badge.err{background:color-mix(in srgb,var(--bt-danger,var(--dsw-alias-state-error-primary,#e44)) 16%,transparent);color:var(--bt-danger,var(--dsw-alias-state-error-primary,#e44))}
.drl-btn{border:1px solid var(--bt-line,var(--dsw-alias-border-l2,rgba(128,128,128,.35)));background:transparent;color:var(--bt-ink,var(--dsw-alias-label-primary,inherit));border-radius:8px;padding:3px 10px;font-size:12px;cursor:pointer;flex:none}
.drl-btn.danger{color:var(--bt-danger,var(--dsw-alias-state-error-primary,#e44));border-color:color-mix(in srgb,var(--bt-danger,var(--dsw-alias-state-error-primary,#e44)) 45%,transparent)}
.drl-btn.armed{background:var(--bt-danger,var(--dsw-alias-state-error-primary,#e44));color:#fff}
.drl-btn:disabled{opacity:.45;cursor:default}
.drl-detail{margin-top:8px;border-top:1px solid var(--bt-line,var(--dsw-alias-border-l1,rgba(128,128,128,.2)));padding-top:8px;cursor:default}
.drl-input{display:flex;gap:6px;margin-top:8px}
.drl-input textarea{flex:1;min-height:52px;resize:vertical;border:1px solid var(--bt-line,var(--dsw-alias-border-l2,rgba(128,128,128,.35)));border-radius:8px;background:var(--bt-card,var(--dsw-alias-bg-layer-2,transparent));color:var(--bt-ink,var(--dsw-alias-label-primary,inherit));padding:6px 8px;font:inherit;font-size:12px}
.drl-out{margin-top:8px;background:var(--bt-card,var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12)));border-radius:8px;padding:6px 8px;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-word;max-height:180px;overflow:auto;cursor:default}
.drl-msg{padding:8px 10px;border-radius:10px;font-size:12px}
.drl-msg.warn{background:color-mix(in srgb,var(--bt-warn,var(--dsw-alias-state-warn-primary,#c90)) 14%,transparent)}
.drl-msg.err{background:color-mix(in srgb,var(--bt-danger,var(--dsw-alias-state-error-primary,#e44)) 12%,transparent)}
.drl-empty{color:var(--bt-ink3,var(--dsw-alias-label-tertiary,inherit));text-align:center;padding:24px 0;font-size:12px}
.drl-progress{color:var(--bt-ink2,var(--dsw-alias-label-secondary,inherit));font-size:11px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`

    // ------------------------------------------------------------- helpers --
    async function api(path, init) {
      const response = await fetch(`${API}${path}`, init)
      const text = await response.text()
      let data
      try {
        data = text.length > 0 ? JSON.parse(text) : undefined
      } catch {
        data = undefined
      }
      if (!response.ok) {
        throw new Error(data?.error?.message ?? `HTTP ${response.status}`)
      }
      return data
    }

    function post(path, body) {
      return api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-remote-lan-ui': '1' },
        body: JSON.stringify(body ?? { confirm: true }),
      })
    }

    /** Parse one NDJSON body; onFrame per line. Returns a closer. */
    function openNdjson(path, onFrame, onError) {
      const controller = new AbortController()
      void (async () => {
        try {
          const response = await fetch(`${API}${path}`, { signal: controller.signal })
          if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index = buffer.indexOf('\n')
            while (index >= 0) {
              const line = buffer.slice(0, index).trim()
              buffer = buffer.slice(index + 1)
              if (line.length > 0) {
                try {
                  onFrame(JSON.parse(line))
                } catch {}
              }
              index = buffer.indexOf('\n')
            }
          }
        } catch (err) {
          if (controller.signal.aborted) return
          onError?.(err)
        }
      })()
      return () => controller.abort()
    }

    function timeShort(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
      const date = new Date(ms)
      const now = new Date()
      const sameDay = date.toDateString() === now.toDateString()
      const hh = String(date.getHours()).padStart(2, '0')
      const mm = String(date.getMinutes()).padStart(2, '0')
      return sameDay ? `${hh}:${mm}` : `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`
    }

    const STATUS_BADGE = {
      running: ['运行中', 'run'],
      stopping: ['停止中', ''],
      completed: ['已完成', ''],
      killed: ['已终止', ''],
      failed: ['失败', 'err'],
    }

    // ----------------------------------------------------------- components --
    function Badge({ label, tone }) {
      return h('span', { className: `drl-badge${tone ? ` ${tone}` : ''}` }, label)
    }

    function StatusDot({ state }) {
      const cls = state === 'ok' ? 'drl-dot ok' : state === 'bad' ? 'drl-dot bad' : 'drl-dot'
      return h('span', { className: cls })
    }

    function TwoTapButton({ label, armedLabel, className, onConfirm, disabled }) {
      const [armed, setArmed] = useState(false)
      const timer = useRef(undefined)
      useEffect(() => () => clearTimeout(timer.current), [])
      const click = () => {
        if (!armed) {
          setArmed(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setArmed(false), 4_000)
          return
        }
        clearTimeout(timer.current)
        setArmed(false)
        onConfirm()
      }
      return h('button', {
        className: `drl-btn${className ? ` ${className}` : ''}${armed ? ' armed' : ''}`,
        onClick: click,
        disabled,
      }, armed ? (armedLabel ?? '再次点击确认') : label)
    }

    function SessionRow({ session, selected, onSelect }) {
      const running = session.running === true
      const title = session.cwd ?? session.sessionId
      return h('div', { className: `drl-row${selected ? ' sel' : ''}`, onClick: () => onSelect(session) },
        h('div', { className: 'drl-rowtop' },
          running ? h(Badge, { label: '运行中', tone: 'run' }) : null,
          session.pendingInput?.length ? h(Badge, { label: '待输入' }) : null,
          h('span', { className: 'drl-grow' }, title),
          h('span', { className: 'drl-sub' }, timeShort(session.updatedAt)),
        ),
        session.cwd && session.sessionId
          ? h('div', { className: 'drl-sub' }, session.sessionId)
          : null,
      )
    }

    function SessionDetail({ sessionId, onCancel, onPrompt }) {
      const [state, setState] = useState(undefined)
      const [events, setEvents] = useState(undefined)
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [sendError, setSendError] = useState(undefined)
      useEffect(() => {
        let alive = true
        const pull = async () => {
          try {
            const [nextState, nextEvents] = await Promise.all([
              api(`/api/sessions/${encodeURIComponent(sessionId)}/state`),
              api(`/api/sessions/${encodeURIComponent(sessionId)}/events?maxMessages=12`),
            ])
            if (!alive) return
            setState(nextState)
            setEvents(nextEvents)
          } catch {
            if (alive) setState({ error: true })
          }
        }
        void pull()
        const timer = setInterval(pull, 4_000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [sessionId])

      const send = async () => {
        if (text.trim().length === 0 || busy) return
        setBusy(true)
        setSendError(undefined)
        try {
          await onPrompt(text.trim())
          setText('')
        } catch (err) {
          setSendError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      const queue = state?.queue?.length ?? 0
      return h('div', { className: 'drl-detail', onClick: (e) => e.stopPropagation() },
        h('div', { className: 'drl-rowtop' },
          state?.running ? h(Badge, { label: '回合进行中', tone: 'run' }) : h(Badge, { label: state?.error ? '状态不可用' : '空闲' }),
          queue > 0 ? h(Badge, { label: `队列 ${queue}` }) : null,
          state?.pendingInput?.length ? h(Badge, { label: '待输入', tone: 'run' }) : null,
          h('span', { style: { flex: 1 } }),
          state?.running ? h(TwoTapButton, { label: '取消回合', armedLabel: '确认取消?', className: 'danger', onConfirm: () => onCancel(sessionId) }) : null,
        ),
        h('div', { className: 'drl-input' },
          h('textarea', {
            value: text,
            placeholder: '发消息给这个远端会话…（点击后需二次确认发送）',
            onChange: (e) => setText(e.target.value),
          }),
          h(TwoTapButton, {
            label: busy ? '发送中…' : '发送',
            armedLabel: '确认发送?',
            onConfirm: send,
            disabled: busy || text.trim().length === 0,
          }),
        ),
        sendError
          ? h('div', { className: 'drl-msg err', onClick: () => setSendError(undefined) }, `发送失败：${sendError}`)
          : null,
        events?.records?.length
          ? h('div', { className: 'drl-out' }, events.records.slice(-8).map((record, index) => {
              const event = record.event ?? record
              const line = eventLine(event)
              return h('div', { key: `${event.seq ?? ''}-${index}` }, line)
            }))
          : h('div', { className: 'drl-empty' }, '暂无事件'),
      )
    }

    function eventLine(event) {
      const time = timeShort(event?.time)
      switch (event?.type) {
        case 'user/message':
          return `${time} 用户：${clip(blockText(event.data?.content), 90)}`
        case 'assistant/message':
          return `${time} 助手：${clip(blockText(event.data?.content ?? event.data?.blocks), 90)}`
        case 'tool/call':
          return `${time} 工具 ${event.data?.name ?? ''}`
        case 'tool/result':
          return `${time} 结果 ${clip(JSON.stringify(event.data?.message ?? '').slice(0, 80))}`
        case 'turn/start':
          return `${time} 回合 ${event.data?.turn ?? ''} 开始`
        case 'turn/end':
          return `${time} 回合结束`
        default:
          return `${time} ${event?.type ?? ''}`
      }
    }

    function JobRow({ job, selected, onSelect, onKill }) {
      const [labelText, tone] = STATUS_BADGE[job.status] ?? [job.status, '']
      const live = job.status === 'running' || job.status === 'stopping'
      return h('div', { className: `drl-row${selected ? ' sel' : ''}`, onClick: () => onSelect(job) },
        h('div', { className: 'drl-rowtop' },
          h(Badge, { label: labelText, tone }),
          h('span', { className: 'drl-grow' }, job.label ?? job.id),
          h('span', { className: 'drl-sub' }, timeShort(job.startedAt)),
        ),
        job.progress
          ? h('div', { className: 'drl-progress' }, job.progress)
          : job.detail
            ? h('div', { className: 'drl-progress' }, job.detail)
            : null,
        selected && live
          ? h('div', { className: 'drl-detail', onClick: (e) => e.stopPropagation() },
              h('div', { className: 'drl-rowtop' },
                h(JobTail, { jobId: job.id }),
                h('span', { style: { flex: 1 } }),
                h(TwoTapButton, { label: '终止任务', armedLabel: '确认终止?', className: 'danger', onConfirm: () => onKill(job) }),
              ))
          : null,
        selected && !live
          ? h('div', { className: 'drl-detail' },
              h(JobTail, { jobId: job.id }))
          : null,
      )
    }

    function JobTail({ jobId }) {
      const [tail, setTail] = useState('(加载中…)')
      const boxRef = useRef(undefined)
      useEffect(() => {
        setTail('')
        const close = openNdjson(`/stream/jobs/${encodeURIComponent(jobId)}`, (frame) => {
          if (frame.type === 'out' && Array.isArray(frame.chunks)) {
            const text = frame.chunks.map((chunk) => chunk.text ?? '').join('')
            setTail((prev) => (prev.length > 20_000 ? prev.slice(-10_000) : prev) + text)
          } else if (frame.type === 'end' && frame.job) {
            const badge = STATUS_BADGE[frame.job.status]?.[0] ?? frame.job.status
            setTail((prev) => `${prev}\n—— ${badge}${frame.job.detail ? `：${frame.job.detail}` : ''} ——`)
          }
        }, () => setTail((prev) => `${prev}\n(流已断开)`))
        return close
      }, [jobId])
      useEffect(() => {
        const box = boxRef.current
        if (box) box.scrollTop = box.scrollHeight
      }, [tail])
      return h('div', { className: 'drl-out', ref: boxRef }, tail.length > 0 ? tail : '(暂无输出)')
    }

    function blockText(blocks) {
      if (typeof blocks === 'string') return blocks
      if (!Array.isArray(blocks)) return ''
      return blocks.filter((block) => block?.type === 'text').map((block) => block.text).join(' ')
    }

    function clip(text, max) {
      const value = String(text ?? '')
      return value.length > max ? `${value.slice(0, max)}…` : value
    }

    function Panel() {
      const [conn, setConn] = useState('connecting')
      const [message, setMessage] = useState(undefined)
      const [tab, setTab] = useState('sessions')
      const [sessions, setSessions] = useState([])
      const [jobs, setJobs] = useState([])
      const [selectedSession, setSelectedSession] = useState(undefined)
      const [selectedJob, setSelectedJob] = useState(undefined)

      useEffect(() => {
        let retryTimer
        let closed = false
        let attempts = 0
        const connect = () => {
          const close = openNdjson('/stream/overview', (frame) => {
            if (frame.type === 'overview') {
              attempts = 0
              setConn('ok')
              setSessions(Array.isArray(frame.sessions) ? frame.sessions : [])
              setJobs(Array.isArray(frame.jobs) ? frame.jobs : [])
            } else if (frame.type === 'error') {
              setMessage(frame.message)
            }
          }, () => {
            if (closed) return
            setConn('bad')
            attempts += 1
            retryTimer = setTimeout(connect, Math.min(15_000, 3_000 * attempts))
          })
          return close
        }
        let close = connect()
        return () => {
          closed = true
          clearTimeout(retryTimer)
          close()
        }
      }, [])

      const onCancel = useCallback(async (sessionId) => {
        try {
          await post(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`)
        } catch (err) {
          setMessage(`取消失败：${err.message}`)
        }
      }, [])

      const onPrompt = useCallback(async (sessionId, text) => {
        await post(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`, { text, mode: 'queue' })
        setMessage(undefined)
      }, [])

      const onKill = useCallback(async (job) => {
        try {
          await post(`/api/jobs/${encodeURIComponent(job.id)}/kill`)
        } catch (err) {
          setMessage(`终止失败：${err.message}`)
        }
      }, [])

      const runningSessions = sessions.filter((item) => item.running === true).length
      const liveJobs = jobs.filter((item) => item.status === 'running' || item.status === 'stopping').length

      return h('div', { className: 'drl-panel' },
        h('div', { className: 'drl-header' },
          h(StatusDot, { state: conn }),
          h('span', { className: 'drl-title' }, '远程 DSH'),
          h('span', { className: 'drl-sub' },
            conn === 'ok' ? `会话 ${runningSessions} 运行中 · 任务 ${liveJobs} 活跃` : conn === 'bad' ? '连接断开，重试中…' : '连接中…'),
        ),
        message
          ? h('div', { className: 'drl-msg err', onClick: () => setMessage(undefined) }, message)
          : null,
        conn === 'bad'
          ? h('div', { className: 'drl-msg warn' }, '无法连接远端桌面 DSH。请检查：电脑上 dsh-remote-lan-server 是否在运行、地址/端口是否可达、token 是否一致。')
          : null,
        h('div', { className: 'drl-tabs' },
          h('button', { className: `drl-tab${tab === 'sessions' ? ' on' : ''}`, onClick: () => setTab('sessions') }, `会话 ${sessions.length}`),
          h('button', { className: `drl-tab${tab === 'jobs' ? ' on' : ''}`, onClick: () => setTab('jobs') }, `任务 ${jobs.length}`),
        ),
        h('div', { className: 'drl-body' },
          tab === 'sessions'
            ? (sessions.length === 0
                ? h('div', { className: 'drl-empty' }, conn === 'ok' ? '远端还没有会话' : '等待连接…')
                : sessions.map((session) => h('div', { key: session.sessionId },
                    h(SessionRow, {
                      session,
                      selected: selectedSession === session.sessionId,
                      onSelect: (item) => setSelectedSession((prev) => (prev === item.sessionId ? undefined : item.sessionId)),
                      onCancel,
                    }),
                    selectedSession === session.sessionId
                      ? h(SessionDetail, { sessionId: session.sessionId, onCancel, onPrompt: (text) => onPrompt(session.sessionId, text) })
                      : null,
                  )))
            : (jobs.length === 0
                ? h('div', { className: 'drl-empty' }, conn === 'ok' ? '远端没有后台任务' : '等待连接…')
                : jobs.map((job) => h(JobRow, {
                    key: job.id,
                    job,
                    selected: selectedJob === job.id,
                    onSelect: (item) => setSelectedJob((prev) => (prev === item.id ? undefined : item.id)),
                    onKill,
                  }))),
        ),
      )
    }

    function PanelIcon({ size, active }) {
      const edge = typeof size === 'number' && size > 0 ? size : 20
      // Simple "linked monitors" glyph drawn with the accent token.
      return h('span', {
        style: {
          width: edge,
          height: edge,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 4,
          fontSize: Math.round(edge * 0.62),
          lineHeight: 1,
          color: active
            ? 'var(--bt-accent,var(--dsw-alias-brand-primary,#4a8))'
            : 'var(--bt-ink2,var(--dsw-alias-label-secondary,inherit))',
          background: active ? 'var(--bt-card,var(--dsw-alias-bg-layer-2,rgba(128,128,128,.18)))' : 'transparent',
        },
        'aria-label': '远程 DSH',
      }, '⇄')
    }

    // -------------------------------------------------------------- apply ----
    function apply(ctx) {
      const slots = ctx.get?.('slots')
      if (slots === undefined || typeof slots.inject !== 'function') {
        console.warn('[dsh-remote-lan] slots 服务不可用，GUI 面板未注册（agent 工具不受影响）')
        return
      }

      ctx.effect(() => {
        const removeStyles = insertStyles()
        const disposers = [
          slots.inject('sidebar.panellist', () =>
            slots.register(
              { name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: '远程 DSH' },
              PanelIcon,
            )),
          slots.inject('main', () =>
            slots.register(
              { name: 'main', key: PANEL_ID },
              Panel,
            )),
        ]
        return () => {
          for (const dispose of disposers) {
            try {
              dispose?.()
            } catch {}
          }
          removeStyles()
        }
      }, 'dsh-remote-lan:panel')
    }

    function insertStyles() {
      const tag = document.createElement('style')
      tag.dataset.plugin = PANEL_ID
      tag.textContent = CSS
      document.head.append(tag)
      return () => tag.remove()
    }

    const module = { exports: { apply } }
    return Object.defineProperty({ ...module.exports }, Symbol.toStringTag, { value: 'Module' })
  },
})
