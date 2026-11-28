import assert from 'node:assert/strict'
import test from 'node:test'
import { GlanceAppController } from '../src/app.ts'
import { ApiError } from '../src/client.ts'
import { nextPollDelay, POLL_BASE_MS } from '../src/polling.ts'
import { SESSION_STORAGE_KEY } from '../src/session.ts'

const mid = () => 0.5 // jitter factor exactly 1.0

test('poll delay backs off while nothing changes and is capped per screen', () => {
  const delays = [0, 4, 5, 9, 10, 50].map((idleStreak) => nextPollDelay({ idleStreak, errorStreak: 0, random: mid }))
  assert.deepEqual(delays, [5_000, 5_000, 15_000, 15_000, 30_000, 30_000])
  assert.equal(nextPollDelay({ idleStreak: 50, errorStreak: 0, maxIdleMs: 15_000, random: mid }), 15_000)
  assert.equal(nextPollDelay({ idleStreak: 50, errorStreak: 0, maxIdleMs: 1_000, random: mid }), POLL_BASE_MS, 'never faster than the base')
})

test('poll delay backs off exponentially on errors, honours Retry-After, and never exceeds the cap without it', () => {
  const delays = [1, 2, 3, 4, 9].map((errorStreak) => nextPollDelay({ idleStreak: 0, errorStreak, random: mid }))
  assert.deepEqual(delays, [10_000, 20_000, 40_000, 60_000, 60_000])
  const withRetryAfter = nextPollDelay({ idleStreak: 0, errorStreak: 1, retryAfterSeconds: 120, random: () => 0 })
  assert.ok(withRetryAfter >= 120_000, `Retry-After is a floor, got ${withRetryAfter}`)
  assert.equal(nextPollDelay({ idleStreak: 0, errorStreak: 1, retryAfterSeconds: 999_999, random: () => 0 }), 3_600_000)
})

test('jitter stays within +/-20% and desynchronizes devices', () => {
  const low = nextPollDelay({ idleStreak: 0, errorStreak: 0, random: () => 0 })
  const high = nextPollDelay({ idleStreak: 0, errorStreak: 0, random: () => 1 })
  assert.equal(low, 4_000)
  assert.equal(high, 6_000)
})

class MemoryStorage {
  readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

function putGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  return () => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name) }
}

const now = new Date().toISOString()
const inbox = () => ({
  items: [{ case_id: 'case-1', version: 1, status: 'open', category: 'complaint', created_at: now, customer_label: 'Customer', channel: 'telegram', preview: 'Hello' }],
  open_count: 1, has_more: false, next_cursor: null,
})

async function withPollingApp(run: (ctx: {
  app: GlanceAppController
  delays: number[]
  internals: { runScheduledPoll(): Promise<void>; noteActivity(): void; pollIdleStreak: number; pollErrorStreak: number; api: unknown }
  setInbox(next: () => unknown): void
}) => Promise<void>): Promise<void> {
  const local = new MemoryStorage()
  local.setItem(SESSION_STORAGE_KEY, JSON.stringify({ access_token: 't', expires_at: new Date(Date.now() + 3_600_000).toISOString(), salon: { name: 'S' } }))
  const delays: number[] = []
  let handle = 0
  const restores = [
    putGlobal('localStorage', local),
    putGlobal('sessionStorage', new MemoryStorage()),
    putGlobal('document', { visibilityState: 'visible', activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null } }),
    putGlobal('window', {
      setTimeout: (_callback: () => void, delay: number) => { delays.push(delay); return ++handle },
      clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    }),
  ]
  const originalRandom = Math.random
  Math.random = mid
  const root = { innerHTML: '', addEventListener() {}, removeEventListener() {}, querySelector() { return null } }
  const app = new GlanceAppController(root as unknown as HTMLElement, 'https://api.example/api/v1/glance')
  const internals = app as unknown as {
    runScheduledPoll(): Promise<void>; noteActivity(): void; pollIdleStreak: number; pollErrorStreak: number; api: unknown; pollTimer: number | null
  }
  let source: () => unknown = inbox
  internals.api = { getInbox: async () => source() }
  Object.assign(app.state, { sessionPresent: true, screen: 'inbox', connection: 'connected' })
  try {
    await run({ app, delays, internals, setInbox: (next) => { source = next } })
  } finally {
    Math.random = originalRandom
    await app.dispose()
    for (const restore of restores.reverse()) restore()
  }
}

test('an unchanged inbox slows polling to 15s then 30s, and owner activity snaps it back to 5s', async () => {
  await withPollingApp(async ({ delays, internals }) => {
    for (let i = 0; i < 12; i++) await internals.runScheduledPoll()
    // First poll sees the inbox for the first time (a change); every later one is unchanged.
    // Poll 1 is a change; polls 2-5 are the first four unchanged ones; the fifth unchanged poll slows it.
    assert.deepEqual(delays.slice(0, 6), [5_000, 5_000, 5_000, 5_000, 5_000, 15_000])
    assert.equal(delays.at(-1), 30_000)
    internals.pollTimer = 1
    internals.noteActivity()
    assert.equal(internals.pollIdleStreak, 0)
    assert.equal(delays.at(-1), 5_000, 'activity during a slow phase reschedules the next poll to the base interval')
  })
})

test('a changed inbox resets back-off; failures back off exponentially and recover', async () => {
  await withPollingApp(async ({ delays, internals, setInbox }) => {
    for (let i = 0; i < 8; i++) await internals.runScheduledPoll()
    assert.equal(delays.at(-1), 15_000)
    const changed = inbox()
    changed.items[0].version = 2
    setInbox(() => changed)
    await internals.runScheduledPoll()
    assert.equal(delays.at(-1), 5_000, 'a change returns to fast polling')

    setInbox(() => { throw new ApiError('network_error', 0, 'offline', null, null, true) })
    await internals.runScheduledPoll()
    await internals.runScheduledPoll()
    assert.deepEqual(delays.slice(-2), [10_000, 20_000])

    setInbox(() => changed)
    await internals.runScheduledPoll()
    assert.equal(internals.pollErrorStreak, 0, 'a successful poll clears the error streak')
  })
})
