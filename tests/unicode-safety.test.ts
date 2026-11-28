import assert from 'node:assert/strict'
import test from 'node:test'
import { paginateGlassesApprovalText, paginateGlassesText } from '../src/glasses-ui.ts'
import { isSessionData } from '../src/api-validation.ts'
import { messagePage, normalizeOwnerText, summarizeCase } from '../src/workflow.ts'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

test('exact-review pagination never splits an emoji across lines or pages and preserves every character', () => {
  for (let pad = 0; pad < 80; pad++) {
    const text = 'x'.repeat(pad) + '😀😀😀 hello 👍🏽 world '.repeat(6)
    const pages = paginateGlassesApprovalText(text)
    assert.ok(!pages.some((page) => LONE_SURROGATE.test(page)), `split surrogate pair at pad ${pad}`)
    assert.equal(pages.join('\n').replace(/[\s]/g, ''), text.replace(/[\s]/g, ''), `content changed at pad ${pad}`)
  }
  // Degenerate width must still terminate.
  assert.deepEqual(paginateGlassesText('😀😀', 1, 4).join('').replace(/\n/g, ''), '😀😀')
})

test('case summaries truncate on code points', () => {
  const summary = summarizeCase({ context: [{ actor: 'customer', text: 'a'.repeat(146) + '😀tail' }] } as never)
  assert.ok(!LONE_SURROGATE.test(summary))
})

test('outgoing owner text rejects lone surrogates and bidi controls but keeps emoji and ZWJ sequences', () => {
  assert.throws(() => normalizeOwnerText('hello \u202Eevil', 700))
  assert.throws(() => normalizeOwnerText('a\u2066b', 700))
  assert.throws(() => normalizeOwnerText('a\uD800b', 700))
  assert.equal(normalizeOwnerText('See you 👩🏽‍🦰 soon', 700), 'See you 👩🏽‍🦰 soon')
})

test('message paging tolerates a non-finite page index', () => {
  assert.deepEqual(messagePage([1, 2, 3], Number.NaN), [1])
})

test('session expiry must be a full instant, not a calendar date', () => {
  const base = { access_token: 'opaque', salon: { name: 'Rembo Salon' } }
  assert.equal(isSessionData({ ...base, expires_at: '2027-01-01T00:00:00.000Z' }), true)
  assert.equal(isSessionData({ ...base, expires_at: '2027-01-01' }), false)
})
