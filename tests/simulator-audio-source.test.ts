import assert from 'node:assert/strict'
import test from 'node:test'
import { AudioInputSource } from '@evenrealities/even_hub_sdk'
import { resolveSimulatorAudioSource } from '../src/simulator-audio-source.ts'

test('source-less simulator audio stays rejected unless the local development fallback is explicitly enabled', () => {
  assert.equal(resolveSimulatorAudioSource(null, false), null)
  assert.equal(resolveSimulatorAudioSource(null, true), AudioInputSource.Glasses)
  assert.equal(resolveSimulatorAudioSource(AudioInputSource.Phone, true), AudioInputSource.Phone)
  assert.equal(resolveSimulatorAudioSource(AudioInputSource.Glasses, false), AudioInputSource.Glasses)
})
