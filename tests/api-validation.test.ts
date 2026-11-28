import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isAttentionData,
  isCaseData,
  isCaseStatusData,
  isDraftData,
  isInboxData,
  isReplyData,
  isReplyResult,
  isResolveResult,
  isScheduleData,
  isSessionData,
} from '../src/api-validation.ts'

const now = '2026-11-26T12:00:00.000Z'

const session = {
  access_token: 'opaque-session-token',
  expires_at: '2027-01-01T00:00:00.000Z',
  salon: { name: 'Rembo Salon' },
}

const inbox = {
  items: [{ case_id: 'case-1', version: 1, status: 'open', category: 'complaint', created_at: now,
    customer_label: 'Customer', channel: 'telegram', preview: 'Hello' }],
  open_count: 1, has_more: false, next_cursor: null,
}

const attention = {
  items: [{ attention_id: 'attention-1', kind: 'case', priority: 'high', state: 'open', title: 'Review',
    summary: 'Owner review required', created_at: now, expires_at: null, case_id: 'case-1',
    resource_id: null, action: 'open_case' }],
  count: 1, has_more: false, next_cursor: null,
}

const schedule = {
  date: '2026-11-26', timezone: 'Africa/Nairobi', items: [{ booking_id: 'booking-1', status: 'confirmed',
    customer_label: 'Customer', service: 'Cut', staff: 'Sam', starts_at: now,
    ends_at: '2026-11-26T13:00:00.000Z', payment_state: 'paid' }],
  count: 1, has_more: false, next_offset: null,
}

const draft = { draft_id: 'draft-1', based_on_version: 3, text: 'Exact owner-approved text', source: 'owner', expires_at: now }
const reply = { reply_id: 'reply-1', case_id: 'case-1', state: 'queued', delivery: 'unconfirmed',
  error_category: null, created_at: now, updated_at: now, submitted_at: null, delivered_at: null, failed_at: null }

function clone<T>(value: T): T { return structuredClone(value) }

test('runtime decoders accept representative valid API payloads', () => {
  assert.equal(isSessionData(session), true)
  assert.equal(isInboxData(inbox), true)
  assert.equal(isAttentionData(attention), true)
  assert.equal(isScheduleData(schedule), true)
  assert.equal(isCaseData({ case_id: 'case-1', version: 1, status: 'open', category: 'complaint', channel: 'telegram',
    customer_label: 'Customer', latest_reply: null, has_earlier: false, context: [] }), true)
  assert.equal(isCaseStatusData({ case_id: 'case-1', status: 'open', version: 1, latest_reply: null, case_updated_at: now }), true)
  assert.equal(isDraftData(draft), true)
  assert.equal(isReplyResult({ reply_id: 'reply-1', state: 'queued', case_version: 4 }), true)
  assert.equal(isReplyData(reply), true)
  assert.equal(isResolveResult({ case_id: 'case-1', status: 'resolved', resolved_at: now, version: 4,
    unknown_reply_acknowledged: false, cancelled_reply_ids: [] }), true)
})

test('runtime decoders reject malformed and oversized payloads before application state sees them', () => {
  const malformedSession = clone(session) as { access_token: string; expires_at: string; salon: { name: string } }
  malformedSession.salon = null as unknown as { name: string }
  assert.equal(isSessionData(malformedSession), false)
  assert.equal(isSessionData({ ...session, expires_at: 'not-a-date' }), false)
  assert.equal(isInboxData({ ...inbox, items: [{ ...inbox.items[0], channel: 'sms' }] }), false)
  assert.equal(isInboxData({ ...inbox, items: Array(101).fill(inbox.items[0]) }), false)
  assert.equal(isAttentionData({ ...attention, items: [{ ...attention.items[0], created_at: 'yesterday' }] }), false)
  assert.equal(isScheduleData({ ...schedule, items: [{ ...schedule.items[0], starts_at: 'invalid' }] }), false)
  assert.equal(isScheduleData({ ...schedule, timezone: 'Mars/Phobos' }), false)
  assert.equal(isScheduleData({ ...schedule, timezone: '' }), false)
  assert.equal(isScheduleData({ ...schedule, date: '2026-02-30' }), false)
  assert.equal(isScheduleData({ ...schedule, date: '2027-02-29' }), false)
  assert.equal(isScheduleData({ ...schedule, date: '2028-02-29' }), true)
  assert.equal(isScheduleData({ ...schedule, items: [{ ...schedule.items[0], starts_at: '2026-02-30T09:00:00.000Z' }] }), false)
  assert.equal(isDraftData({ ...draft, source: 'unknown' }), false)
  assert.equal(isReplyData({ ...reply, state: 'sending-maybe' }), false)
  assert.equal(isReplyResult({ reply_id: 'reply-1', state: 'delivered', case_version: 4 }), false)
  assert.equal(isResolveResult({ case_id: 'case-1', status: 'open', resolved_at: null, version: 4,
    unknown_reply_acknowledged: false, cancelled_reply_ids: [] }), false)
})

test('empty display text does not invalidate a whole response, but empty identifiers still do', () => {
  const emptyPreview = structuredClone(inbox)
  emptyPreview.items[0].preview = ''
  emptyPreview.items[0].customer_label = ''
  assert.equal(isInboxData(emptyPreview), true)

  const emptyId = structuredClone(inbox)
  emptyId.items[0].case_id = ''
  assert.equal(isInboxData(emptyId), false)
})

test('inbox accepts a pagination cursor but rejects non-string cursors', () => {
  assert.equal(isInboxData({ ...inbox, has_more: true, next_cursor: 'opaque-cursor' }), true)
  assert.equal(isInboxData({ ...inbox, next_cursor: 5 }), false)
})
