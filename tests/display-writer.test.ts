import assert from 'node:assert/strict'
import test from 'node:test'
import { LatestOnlyDisplayWriter } from '../src/display-writer.ts'
import { runtimeMetrics } from '../src/runtime-metrics.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((finish) => { resolve = finish })
  return { promise, resolve }
}

test('G2 bridge updates serialize and replace stale queued pages with the latest state', async () => {
  runtimeMetrics.reset()
  const firstWrite = deferred<void>()
  const written: string[] = []
  const writer = new LatestOnlyDisplayWriter<string>(async (value) => {
    written.push(value)
    if (value === 'inbox') await firstWrite.promise
  }, (left, right) => left === right, (error) => { throw error }, 'initial')

  writer.enqueue('inbox')
  writer.enqueue('case')
  writer.enqueue('draft')
  const idle = writer.idle()
  firstWrite.resolve()
  await idle

  assert.deepEqual(written, ['inbox', 'draft'])
  const metrics = runtimeMetrics.snapshot()
  assert.equal(metrics.maxQueuedBridgeWrites, 1)
  assert.equal(metrics.bridgeUpdatesCoalesced, 1)

  writer.enqueue('draft')
  await writer.idle()
  assert.deepEqual(written, ['inbox', 'draft'])
  assert.equal(runtimeMetrics.snapshot().duplicateUpdatesSkipped, 1)
})

test('G2 bridge writer can recover after a transient rejected write', async () => {
  const written: string[] = []
  let fail = true
  const writer = new LatestOnlyDisplayWriter<string>(async (value) => {
    written.push(value)
    if (fail) throw new Error('bridge unavailable')
  }, (left, right) => left === right, () => {}, 'initial')

  writer.enqueue('failed page')
  await writer.idle()
  fail = false
  writer.recover()
  writer.enqueue('reconnected page')
  await writer.idle()
  assert.deepEqual(written, ['failed page', 'reconnected page'])
})


test('G2 bridge writer disposal drops queued pages and blocks future writes', async () => {
  const activeWrite = deferred<void>()
  const written: string[] = []
  const writer = new LatestOnlyDisplayWriter<string>(async (value) => {
    written.push(value)
    if (value === 'active') await activeWrite.promise
  }, (left, right) => left === right, () => {}, 'initial')

  writer.enqueue('active')
  writer.enqueue('queued')
  writer.dispose()
  writer.enqueue('after-dispose')
  activeWrite.resolve()
  await writer.idle()

  assert.deepEqual(written, ['active'])
  writer.recover()
  writer.enqueue('after-recover')
  await writer.idle()
  assert.deepEqual(written, ['active'])
})

test('a disconnect during an in-flight write is not recorded as the device state', async () => {
  const gate = deferred<void>()
  const written: string[] = []
  const writer = new LatestOnlyDisplayWriter<string>(async (value) => {
    written.push(value)
    if (written.length === 1) await gate.promise
  }, (left, right) => left === right, (error) => { throw error })

  writer.enqueue('case')
  writer.invalidate() // glasses disconnected while 'case' was still being written
  gate.resolve()
  await writer.idle()

  // The glasses may have lost 'case', so an identical page must be written again, not skipped.
  writer.enqueue('case')
  await writer.idle()
  assert.deepEqual(written, ['case', 'case'])
})

test('transient write failures are retried with the same page, then give up and report once', async () => {
  const written: string[] = []
  const errors: unknown[] = []
  const retries: unknown[] = []
  let failuresLeft = 2
  const writer = new LatestOnlyDisplayWriter<string>(async (value) => {
    written.push(value)
    if (failuresLeft-- > 0) throw new Error('bridge rejected')
  }, (left, right) => left === right, (error) => errors.push(error), undefined, {
    maxRetries: 2, retryDelayMs: 1, onRetry: (error) => retries.push(error),
  })
  writer.enqueue('inbox')
  await writer.idle()
  assert.deepEqual(written, ['inbox', 'inbox', 'inbox'])
  assert.equal(retries.length, 2)
  assert.equal(errors.length, 0)

  failuresLeft = 99
  writer.enqueue('case')
  await writer.idle()
  assert.equal(errors.length, 1, 'gives up after the retry budget')
  assert.equal(written.filter((value) => value === 'case').length, 3)
})

test('permanent display errors are never retried', async () => {
  let attempts = 0
  const errors: unknown[] = []
  const writer = new LatestOnlyDisplayWriter<string>(async () => { attempts++; throw new Error('invalid page') },
    (left, right) => left === right, (error) => errors.push(error), undefined,
    { maxRetries: 5, isPermanent: () => true })
  writer.enqueue('bad')
  await writer.idle()
  assert.equal(attempts, 1)
  assert.equal(errors.length, 1)
})
