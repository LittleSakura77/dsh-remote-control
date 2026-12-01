/**
 * Unit tests for the dsh-remote-lan-server gateway (pure service mapping).
 * Run with node >= 18: `node --test test/`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createGateway } from '../server/src/gateway.js'

function gateway(services) {
  return createGateway({
    getSessionController: () => services.sessionController,
    getJobs: () => services.jobs,
    getAgents: () => services.agents,
    timeoutMs: 1_000,
  })
}

function fenceError() {
  const err = new Error('job belongs to another session')
  err.code = 'JOB_FOREIGN_SESSION'
  return err
}

test('missing service resolves to a 503 GatewayError, not a crash', async () => {
  const gw = createGateway({ getSessionController: () => undefined, getJobs: () => undefined, getAgents: () => undefined })
  await assert.rejects(() => gw.listSessions(), (err) => err.status === 503 && err.code === 'service-unavailable')
})

test('prompt maps text to the verified PromptContentPart wire shape', async () => {
  const seen = []
  const gw = gateway({
    sessionController: {
      async prompt(request) {
        seen.push(request)
        return { accepted: true }
      },
    },
    jobs: { list: () => [] },
    agents: { list: () => [] },
  })
  const result = await gw.promptSession('s-1', { text: '你好', mode: 'steer' })
  assert.equal(result.accepted, true)
  assert.equal(result.mode, 'steer')
  assert.equal(seen[0].sessionId, 's-1')
  assert.deepEqual(seen[0].content, [{ type: 'text', text: '你好' }])
  assert.equal(typeof seen[0].requestId, 'string')
  assert.equal(seen[0].requestId.length > 8, true)
})

test('prompt with waitMs calls wait and returns bounded output', async () => {
  const gw = gateway({
    sessionController: {
      async prompt() {
        return { accepted: true }
      },
      async wait(request) {
        assert.equal(request.sessionId, 's-1')
        assert.equal(request.timeoutMs, 5_000)
        return { reason: 'idle', state: { running: false }, output: { records: [{ event: { type: 'assistant/message', seq: 9 } }], truncated: false } }
      },
    },
    jobs: { list: () => [] },
    agents: { list: () => [] },
  })
  const result = await gw.promptSession('s-1', { text: 'hi', waitMs: 5_000 })
  assert.equal(result.waited, true)
  assert.equal(result.reason, 'idle')
  assert.equal(result.output.records.length, 1)
})

test('prompt without text fails as 400 before touching services', async () => {
  const gw = gateway({
    sessionController: { prompt: async () => { throw new Error('must not be called') } },
    jobs: { list: () => [] },
    agents: { list: () => [] },
  })
  await assert.rejects(() => gw.promptSession('s-1', {}), (err) => err.status === 400 && err.code === 'bad-request')
})

test('jobs roster merges unowned plus per-agent lists, deduped', async () => {
  const gw = gateway({
    sessionController: { list: async () => ({ items: [] }) },
    jobs: {
      list(caller) {
        if (caller === undefined) return [{ id: 'j-free' }]
        if (caller === 'a1') return [{ id: 'j-free' }, { id: 'j-1' }]
        if (caller === 'a2') return [{ id: 'j-2' }]
        return []
      },
    },
    agents: { list: () => [{ id: 'a1' }, { id: 'a2' }] },
  })
  const data = await gw.listJobs()
  assert.deepEqual(data.items.map((item) => item.id).sort(), ['j-1', 'j-2', 'j-free'])
})

test('killJob resolves the owner via the roster index (fence modeled)', async () => {
  const calls = []
  const jobs = {
    // caller-less list sees nothing owned — the owner only appears through
    // the owner session's visible set, exactly like dsh-jobs-local.
    list(caller) {
      if (caller === 's-owner') return [{ id: 'j-1', owner: 's-owner' }]
      return []
    },
    get() {
      throw fenceError()
    },
    kill(id, caller, reason) {
      if (caller !== 's-owner') throw fenceError()
      calls.push({ id, caller, reason })
      return 'requested'
    },
  }
  const gw = gateway({
    sessionController: { list: async () => ({ items: [] }) },
    jobs,
    agents: { list: () => [{ id: 's-owner' }] },
  })
  const data = await gw.killJob('j-1', 'test reason')
  assert.equal(data.outcome, 'requested')
  assert.deepEqual(calls, [{ id: 'j-1', caller: 's-owner', reason: 'test reason' }])
})

test('jobOutput passes the indexed owner as caller (fence modeled)', async () => {
  const seen = []
  const jobs = {
    list(caller) {
      if (caller === 's-owner') return [{ id: 'j-1', owner: 's-owner', status: 'running', output: { total: 2, earliest: 0 } }]
      return []
    },
    async readAt(id, from, caller) {
      seen.push({ id, from, caller })
      if (caller !== 's-owner') throw fenceError()
      return { chunks: [{ at: 0, text: 'x' }], next: 2, lossy: false, job: { id: 'j-1', owner: 's-owner', status: 'running', output: { total: 2, earliest: 0 } } }
    },
  }
  const gw = gateway({
    sessionController: { list: async () => ({ items: [] }) },
    jobs,
    agents: { list: () => [{ id: 's-owner' }] },
  })
  const data = await gw.jobOutput('j-1', { from: 0 })
  assert.equal(data.chunks.length, 1)
  assert.deepEqual(seen, [{ id: 'j-1', from: 0, caller: 's-owner' }])
})

test('jobOutput for an unknown job maps to 404', async () => {
  const gw = gateway({
    sessionController: { list: async () => ({ items: [] }) },
    jobs: {
      list() {
        return []
      },
      async readAt() {
        throw new Error('unknown job')
      },
    },
    agents: { list: () => [] },
  })
  await assert.rejects(() => gw.jobOutput('j-none', { from: 0 }), (err) => err.status === 404)
})

test('session/not-found style errors become 404', async () => {
  const gw = gateway({
    sessionController: {
      async state() {
        const err = new Error('session not found')
        err.code = 'session/not-found'
        throw err
      },
    },
    jobs: { list: () => [] },
    agents: { list: () => [] },
  })
  await assert.rejects(() => gw.sessionState('gone'), (err) => err.status === 404)
})

test('wildcard bind hosts are refused by the surface, never listened on', async () => {
  const { createServerSurface } = await import('../server/src/httpd.js')
  const surface = createServerSurface({
    gateway: createGateway({ getSessionController: () => undefined, getJobs: () => undefined }),
    log: () => {},
    resolveToken: async () => 't',
    config: { host: '0.0.0.0', port: 8387 },
  })
  assert.throws(() => surface.assertBindableHost(), /wildcard/)
})
