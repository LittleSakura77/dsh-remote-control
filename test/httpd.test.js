/**
 * Self-tests for the dsh-remote-lan-server HTTP surface.
 * Run with node >= 18 (uses global fetch + node:test): `node --test test/`.
 * No DSH runtime needed: services are mocked; the HTTP surface is real.
 *
 * The jobs mock models the dsh-jobs-local access fence: with caller omitted
 * only unowned jobs resolve, and owned jobs reject any other caller with a
 * JOB_FOREIGN_SESSION error — so the owner-index regression of the gateway
 * is covered here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createServerSurface } from '../server/src/httpd.js'
import { createGateway } from '../server/src/gateway.js'

const TOKEN = 'unit-test-token-0123456789'

function makeServices() {
  const sessions = [
    { sessionId: 's-live', running: true, updatedAt: 100, blank: false, cwd: '/tmp' },
    { sessionId: 's-blank', running: false, updatedAt: 50, blank: true },
  ]
  const jobsA = [{ id: 'bash-1', kind: 'bash', label: 'unit', status: 'running', owner: 's-live', startedAt: 1, output: { total: 4, earliest: 0 } }]
  const jobsUnowned = [{ id: 'bash-2', kind: 'bash', label: 'free', status: 'completed', startedAt: 2, output: { total: 0, earliest: 0 } }]
  const OWNERS = { 'bash-1': 's-live' }

  /** dsh-jobs-local fence: owned jobs reject any caller that is not the owner. */
  function fenced(jobId, caller) {
    const owner = OWNERS[jobId]
    if (owner !== undefined && caller !== owner) {
      const err = new Error(`job ${jobId} belongs to another session`)
      err.code = 'JOB_FOREIGN_SESSION'
      throw err
    }
  }

  const sessionController = {
    async list(_request, _signal) {
      return { items: sessions }
    },
    async create(request) {
      return { sessionId: request.sessionId ?? 's-new', agentPreset: request.agentPreset }
    },
    async prompt(request) {
      if (typeof request.requestId !== 'string' || request.requestId.length === 0) throw new Error('missing requestId')
      if (request.mode !== 'queue' && request.mode !== 'steer') throw new Error('bad mode')
      if (!Array.isArray(request.content) || request.content[0]?.type !== 'text') throw new Error('bad content')
      return { accepted: true }
    },
    async cancel() {
      return { accepted: true }
    },
    async state(request) {
      if (request.sessionId !== 's-live' && request.sessionId !== 's-blank') {
        const err = new Error('session not found')
        err.code = 'session/not-found'
        throw err
      }
      return { sessionId: request.sessionId, cursor: 0, active: true, running: false, queue: [], pendingInput: [] }
    },
    async events(request) {
      if (request.address?.sessionId !== 's-live') {
        const err = new Error('session not found')
        err.code = 'session/not-found'
        throw err
      }
      return { records: [], hasMore: false, cursor: request.beforeSeq ?? 9 }
    },
    async wait(request) {
      return { reason: 'idle', state: { running: false }, output: { records: [], truncated: false } }
    },
  }
  const jobs = {
    list(caller) {
      if (caller === undefined) return jobsUnowned
      if (caller === 's-live') return [...jobsA, ...jobsUnowned]
      return []
    },
    get(id, caller) {
      fenced(id, caller)
      if (id === 'bash-1') return { ...jobsA[0] }
      if (id === 'bash-2') return jobsUnowned[0]
      throw new Error('unknown job')
    },
    async readAt(id, from, caller) {
      fenced(id, caller)
      if (id !== 'bash-1' && id !== 'bash-2') throw new Error('unknown job')
      return { chunks: from < 4 ? [{ at: 0, text: 'out' }] : [], next: 4, lossy: false, job: { ...jobsA[0] } }
    },
    kill(id, caller) {
      fenced(id, caller)
      if (id === 'bash-1') return 'requested'
      return 'already-finished'
    },
  }
  const agents = { list() {
    return [{ id: 's-live' }, { id: 's-other' }]
  } }
  return { sessionController, jobs, agents }
}

function makeGateway(services = makeServices()) {
  return createGateway({
    getSessionController: () => services.sessionController,
    getJobs: () => services.jobs,
    getAgents: () => services.agents,
    timeoutMs: 2_000,
  })
}

function startSurface(overrides = {}) {
  const surface = createServerSurface({
    gateway: makeGateway(overrides.services),
    log: overrides.log ?? (() => {}),
    resolveToken: overrides.resolveToken ?? (async () => TOKEN),
    config: { host: '127.0.0.1', port: 0, tokenRef: 'TEST_TOKEN', overviewIntervalMs: 200, jobPollMs: 100 },
  })
  return surface.listen().then(() => surface)
}

function base(surface) {
  const address = surface.server.address()
  return `http://127.0.0.1:${address.port}`
}

test('root probe answers without a token and leaks no host facts', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/`)
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.deepEqual(Object.keys(data).sort(), ['auth', 'name'])
  } finally {
    await surface.close()
  }
})

test('missing or wrong token is rejected with 401', async () => {
  const surface = await startSurface()
  try {
    const noAuth = await fetch(`${base(surface)}/status`)
    assert.equal(noAuth.status, 401)
    const badAuth = await fetch(`${base(surface)}/status`, { headers: { authorization: 'Bearer wrong' } })
    assert.equal(badAuth.status, 401)
  } finally {
    await surface.close()
  }
})

test('unresolvable token reference yields 503, not a bypass', async () => {
  const surface = await startSurface({ resolveToken: async () => undefined })
  try {
    const response = await fetch(`${base(surface)}/status`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.status, 503)
  } finally {
    await surface.close()
  }
})

test('status reports session and job counts', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/status`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.sessions, 2)
    assert.equal(data.jobs, 2)
    assert.equal(data.capabilities.prompt, true)
  } finally {
    await surface.close()
  }
})

test('sessions list passes through; events and state routes work', async () => {
  const surface = await startSurface()
  const auth = { authorization: `Bearer ${TOKEN}` }
  try {
    const list = await (await fetch(`${base(surface)}/sessions`, { headers: auth })).json()
    assert.equal(list.items.length, 2)
    const state = await (await fetch(`${base(surface)}/sessions/s-live/state`, { headers: auth })).json()
    assert.equal(state.sessionId, 's-live')
    const events = await (await fetch(`${base(surface)}/sessions/s-live/events?beforeSeq=3&maxMessages=5`, { headers: auth })).json()
    assert.equal(events.cursor, 3)
  } finally {
    await surface.close()
  }
})

test('unknown session id maps to 404, not 500', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/sessions/does-not-exist/state`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.status, 404)
    const data = await response.json()
    assert.equal(data.error.code, 'not-found')
  } finally {
    await surface.close()
  }
})

test('malformed JSON body maps to 400, not 500', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/sessions/create`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: '{not json',
    })
    assert.equal(response.status, 400)
    const data = await response.json()
    assert.equal(data.error.code, 'bad-request')
  } finally {
    await surface.close()
  }
})

test('writes require confirm:true; prompt shape is verified', async () => {
  const surface = await startSurface()
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
  try {
    const refused = await fetch(`${base(surface)}/sessions/create`, { method: 'POST', headers: auth, body: '{}' })
    assert.equal(refused.status, 400)
    const data = await refused.json()
    assert.equal(data.error.code, 'confirm-required')

    const created = await fetch(`${base(surface)}/sessions/create`, { method: 'POST', headers: auth, body: '{"confirm":true}' })
    assert.equal(created.status, 200)
    const createdData = await created.json()
    assert.equal(createdData.sessionId, 's-new')

    const badPrompt = await fetch(`${base(surface)}/sessions/s-live/prompt`, { method: 'POST', headers: auth, body: '{"confirm":true}' })
    assert.equal(badPrompt.status, 400) // gateway rejects missing text

    const prompted = await fetch(`${base(surface)}/sessions/s-live/prompt`, { method: 'POST', headers: auth, body: '{"confirm":true,"text":"hi","mode":"queue"}' })
    assert.equal(prompted.status, 200)
    const promptData = await prompted.json()
    assert.equal(promptData.accepted, true)
    assert.equal(promptData.waited, false)
  } finally {
    await surface.close()
  }
})

test('jobs roster aggregates live sessions and unowned without duplicates', async () => {
  const surface = await startSurface()
  try {
    const data = await (await fetch(`${base(surface)}/jobs`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()
    const ids = data.items.map((item) => item.id).sort()
    assert.deepEqual(ids, ['bash-1', 'bash-2'])
  } finally {
    await surface.close()
  }
})

test('single-job reads resolve through the owner index despite the fence', async () => {
  const surface = await startSurface()
  const auth = { authorization: `Bearer ${TOKEN}` }
  try {
    // bash-1 is OWNED by s-live: the fence rejects caller-less reads, so a
    // 200 here proves the gateway passed the indexed owner as the caller.
    const view = await (await fetch(`${base(surface)}/jobs/bash-1`, { headers: auth })).json()
    assert.equal(view.job.id, 'bash-1')

    const fresh = await (await fetch(`${base(surface)}/jobs/bash-1/output`, { headers: auth })).json()
    assert.equal(fresh.chunks.length, 1)
    assert.equal(fresh.next, 4)
    const resumed = await (await fetch(`${base(surface)}/jobs/bash-1/output?from=4`, { headers: auth })).json()
    assert.equal(resumed.chunks.length, 0)
  } finally {
    await surface.close()
  }
})

test('owned-job kill passes the owner as the fence caller', async () => {
  const surface = await startSurface()
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
  try {
    const killed = await fetch(`${base(surface)}/jobs/bash-1/kill`, { method: 'POST', headers: auth, body: '{"confirm":true}' })
    assert.equal(killed.status, 200)
    const killData = await killed.json()
    assert.equal(killData.outcome, 'requested')

    const unowned = await fetch(`${base(surface)}/jobs/bash-2/kill`, { method: 'POST', headers: auth, body: '{"confirm":true}' })
    assert.equal(unowned.status, 200)
    assert.equal((await unowned.json()).outcome, 'already-finished')
  } finally {
    await surface.close()
  }
})

test('unknown job id maps to 404', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/jobs/bash-999/output`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.status, 404)
  } finally {
    await surface.close()
  }
})

test('overview stream opens with an open frame and sends overview frames', async () => {
  const surface = await startSurface()
  try {
    const response = await fetch(`${base(surface)}/stream/overview`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.ok, true)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const seen = []
    const deadline = Date.now() + 2_000
    let buffer = ''
    while (Date.now() < deadline && !seen.some((frame) => frame.type === 'overview')) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) seen.push(JSON.parse(line))
        index = buffer.indexOf('\n')
      }
    }
    await reader.cancel().catch(() => {})
    assert.equal(seen[0]?.type, 'open')
    const overview = seen.find((frame) => frame.type === 'overview')
    assert.notEqual(overview, undefined)
    assert.equal(overview.sessions.length, 2)
    assert.equal(overview.jobs.length, 2)
  } finally {
    await surface.close()
  }
})
