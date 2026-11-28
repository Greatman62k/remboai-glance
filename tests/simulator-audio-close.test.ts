import assert from 'node:assert/strict'
import test from 'node:test'
import { AudioInputSource } from '@evenrealities/even_hub_sdk'
import { SimulatorAudioCloseFallback } from '../src/simulator-audio-close.ts'

test('native close acknowledgement succeeds without simulator inference', async () => {
  const fallback = new SimulatorAudioCloseFallback({ enabled: false })
  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.beginClose()
  assert.equal(await fallback.finishClose(true), true)
})

test('a false close remains a failure unless the explicit development fallback is enabled', async () => {
  const fallback = new SimulatorAudioCloseFallback({ enabled: false })
  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.observeAudio(AudioInputSource.Glasses)
  fallback.beginClose()
  assert.equal(await fallback.finishClose(false), false)
})

test('simulator false-negative close is accepted only after recent PCM and a full quiet window', async () => {
  let now = 0
  const fallback = new SimulatorAudioCloseFallback({
    enabled: true,
    quietMs: 700,
    timeoutMs: 2_500,
    pollMs: 50,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds },
  })
  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.observeAudio(AudioInputSource.Glasses)
  now = 300
  fallback.observeAudio(AudioInputSource.Glasses)
  now = 600
  fallback.observeAudio(AudioInputSource.Glasses)
  fallback.beginClose()

  assert.equal(await fallback.finishClose(false), true)
  assert.equal(now, 1_300)
})

test('ongoing PCM keeps the microphone close unconfirmed until timeout', async () => {
  let now = 0
  const fallback = new SimulatorAudioCloseFallback({
    enabled: true,
    quietMs: 700,
    timeoutMs: 1_000,
    pollMs: 100,
    now: () => now,
    sleep: async (milliseconds) => {
      now += milliseconds
      fallback.observeAudio(AudioInputSource.Glasses)
    },
  })
  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.observeAudio(AudioInputSource.Glasses)
  fallback.beginClose()

  assert.equal(await fallback.finishClose(false), false)
  assert.equal(now, 1_000)
})

test('phone audio, stale PCM and canceled opens cannot satisfy the fallback', async () => {
  let now = 0
  const fallback = new SimulatorAudioCloseFallback({
    enabled: true,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds },
  })
  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.observeAudio(AudioInputSource.Phone)
  fallback.beginClose()
  assert.equal(await fallback.finishClose(false), false)

  fallback.beginOpen()
  fallback.finishOpen(true)
  fallback.observeAudio(AudioInputSource.Glasses)
  now += 500
  fallback.beginClose()
  assert.equal(await fallback.finishClose(false), false)

  fallback.beginOpen()
  fallback.finishOpen(false)
  fallback.beginClose()
  assert.equal(await fallback.finishClose(false), false)
})
