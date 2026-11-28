import assert from 'node:assert/strict'
import test from 'node:test'
import { createContentSecurityPolicy, injectContentSecurityPolicy, shouldApplyProductionCsp } from '../src/security-policy.ts'

test('production CSP restricts scripts, styles, embeds, and API connections', () => {
  const policy = createContentSecurityPolicy('https://remboai.duckdns.org/api/v1/glance')
  assert.match(policy, /default-src 'none'/)
  assert.match(policy, /script-src 'self'/)
  assert.match(policy, /style-src 'self'/)
  assert.match(policy, /object-src 'none'/)
  assert.match(policy, /base-uri 'none'/)
  assert.match(policy, /connect-src 'self' https:\/\/remboai\.duckdns\.org/)
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|\*/)
  assert.doesNotMatch(policy, /frame-ancestors/)
})

test('CSP refuses insecure or credential-bearing API endpoints', () => {
  assert.throws(() => createContentSecurityPolicy('http://remboai.duckdns.org/api/v1/glance'))
  assert.throws(() => createContentSecurityPolicy('https://user:secret@remboai.duckdns.org/api/v1/glance'))
  assert.throws(() => createContentSecurityPolicy('/api/v1/glance'))
})


test('production CSP is injected at the start of head before document resources', () => {
  const html = '<!doctype html><html><HEAD lang="en"><meta charset="UTF-8"><script src="/app.js"></script></HEAD></html>'
  const result = injectContentSecurityPolicy(html, 'https://remboai.duckdns.org/api/v1/glance')
  const cspIndex = result.indexOf('Content-Security-Policy')
  assert.ok(cspIndex > result.indexOf('<HEAD lang="en">'))
  assert.ok(cspIndex < result.indexOf('<meta charset'))
  assert.ok(cspIndex < result.indexOf('<script'))
})

test('production CSP injection rejects duplicate policies and documents without head', () => {
  assert.throws(() => injectContentSecurityPolicy('<head><meta http-equiv="Content-Security-Policy"></head>', 'https://remboai.duckdns.org/api/v1/glance'), /already contains/)
  assert.throws(() => injectContentSecurityPolicy('<html><body></body></html>', 'https://remboai.duckdns.org/api/v1/glance'), /missing its head/)
})


test('production CSP is selected by Vite build command rather than environment mode', () => {
  assert.equal(shouldApplyProductionCsp('build'), true)
  assert.equal(shouldApplyProductionCsp('serve'), false)
})
