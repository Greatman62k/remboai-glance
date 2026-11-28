import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_API_BASE, validateApiBase } from '../src/config.ts'

test('default production API base is canonical and allow-listed', () => {
  assert.equal(validateApiBase(DEFAULT_API_BASE), DEFAULT_API_BASE)
  assert.equal(validateApiBase(`${DEFAULT_API_BASE}/`), DEFAULT_API_BASE)
})

test('production API base rejects untrusted origins and malformed URL components', () => {
  for (const value of [
    'http://remboai.duckdns.org/api/v1/glance',
    'https://attacker.example/api/v1/glance',
    'https://user:secret@remboai.duckdns.org/api/v1/glance',
    'https://remboai.duckdns.org/api/v1/glance?redirect=https://attacker.example',
    'https://remboai.duckdns.org/api/v1/glance#fragment',
    'https://remboai.duckdns.org/other-path',
    'not-a-url',
  ]) {
    assert.throws(() => validateApiBase(value), /VITE_GLANCE_API_BASE|production API URL/)
  }
})

test('development allows only explicit local hosts over HTTP', () => {
  assert.equal(validateApiBase('http://127.0.0.1:8000/api/v1/glance', true), 'http://127.0.0.1:8000/api/v1/glance')
  assert.equal(validateApiBase('http://10.0.2.2:8000/api/v1/glance', true), 'http://10.0.2.2:8000/api/v1/glance')
  assert.throws(() => validateApiBase('http://attacker.example/api/v1/glance', true), /production API URL/)
  assert.throws(() => validateApiBase('https://attacker.example/api/v1/glance', true), /production API URL/)
})
