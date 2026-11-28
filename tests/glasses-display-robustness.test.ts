import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildGlassesPage,
  canCreateDisplaySafeCopy,
  glassesReviewCopy,
  paginateGlassesDisplayText,
  type GlassesPage,
  type GlassesState,
} from '../src/glasses-ui.ts'
import { validateGlassesPage } from '../src/page-validation.ts'
import type { CaseData, DraftData, InboxData, ReplyData, ScheduleData } from '../src/types.ts'

function makeState(overrides: Partial<GlassesState> = {}): GlassesState {
  return {
    screen: 'pair',
    fixtureMode: true,
    connection: 'development-fixtures',
    sessionPresent: false,
    salonName: 'Synthetic cases',
    inbox: null,
    schedule: null,
    scheduleOffset: 0,
    inboxStale: false,
    newCaseAvailable: false,
    selectedIndex: 0,
    caseData: null,
    stale: false,
    messagePage: 0,
    draftPage: 0,
    transcriptPage: 0,
    draft: null,
    editorText: '',
    revisionInstruction: '',
    approvalText: '',
    reviewedExactText: false,
    approvalPage: 0,
    approvalProgress: 0,
    approvalStage: 'review',
    reply: null,
    busy: false,
    busyAction: '',
    error: '',
    requestId: null,
    retryAfter: null,
    errorCode: null,
    message: '',
    resolveReason: 'handled_in_person',
    resolveNote: '',
    acknowledgedUnknown: false,
    focusedAction: 0,
    manualMode: false,
    voicePhase: 'idle',
    voiceDurationMs: 0,
    voiceTranscriptionDurationMs: null,
    voiceTranscript: '',
    voiceSimulation: true,
    voiceError: '',
    glassesAvailable: false,
    glassesStatus: 'Bridge not connected',
    ...overrides,
  }
}


const ALLOWED_GLYPHS = '▲△▶▷▼▽◀◁●○■□★☆━─█▇▆▅▄▃▂▁'
const ALLOWED = new RegExp(`^[\\x20-\\x7e\\n${ALLOWED_GLYPHS}]*$`)

const HOSTILE: string[] = [
  '', ' ', 'a'.repeat(5_000), '😀'.repeat(3_000), 'line one\r\nline two\r\n'.repeat(400), '\t\t\ttabbed\t',
  'مرحبا بالعالم '.repeat(150), '\u202Eevil'.repeat(50), '\u0000\u0001\u001f'.repeat(20), '\n'.repeat(900),
  'é'.repeat(700), '<b>"quoted"</b>'.repeat(200), 'word '.repeat(2_000), 'Ｆｕｌｌｗｉｄｔｈ'.repeat(100), '👩🏽‍🦰'.repeat(500),
]

function buildStates(text: string): GlassesState[] {
  const now = new Date().toISOString()
  const later = new Date(Date.now() + 3_600_000).toISOString()
  const reply: ReplyData = {
    reply_id: 'reply-1', case_id: 'case-1', state: 'unknown', delivery: 'unconfirmed', error_category: text,
    created_at: now, updated_at: now, submitted_at: now, delivered_at: null, failed_at: null,
  } as ReplyData
  const draft = { draft_id: 'draft-1', based_on_version: 1, text, source: 'ai', expires_at: later } as DraftData
  const caseData = {
    case_id: 'case-1', version: 1, status: 'open', category: text, channel: 'telegram', customer_label: text,
    latest_reply: { reply_id: 'reply-1', state: 'unknown', delivery: 'unconfirmed', error_category: text, updated_at: now, submitted_at: now, delivered_at: null },
    has_earlier: true,
    context: Array.from({ length: 6 }, (_, index) => ({ sequence: index + 1, actor: index % 2 ? 'owner' : 'customer', text, created_at: now })),
  } as unknown as CaseData
  const inbox = {
    items: Array.from({ length: 20 }, (_, index) => ({ case_id: `case-${index}`, version: 1, status: 'open', category: text, created_at: now, customer_label: text, channel: 'whatsapp', preview: text })),
    open_count: 99, has_more: true, next_cursor: null,
  } as unknown as InboxData
  // The validator allows up to 100 schedule items; the glasses list natively holds 20.
  const schedule = {
    date: now.slice(0, 10), timezone: 'Africa/Nairobi', count: 60, has_more: true, next_offset: 60,
    items: Array.from({ length: 60 }, (_, index) => ({ booking_id: `b-${index}`, status: 'confirmed', customer_label: text, service: text, staff: text, starts_at: now, ends_at: later, payment_state: 'paid' })),
  } as unknown as ScheduleData
  const base = {
    inbox, schedule, caseData, draft, reply, editorText: text, approvalText: text, revisionInstruction: text,
    resolveNote: text, voiceTranscript: text, voiceError: text, error: text, glassesStatus: text, salonName: text,
    voiceSimulation: false, fixtureMode: false, connection: 'connected' as const, sessionPresent: true,
  }
  const states: GlassesState[] = []
  for (const screen of ['pair', 'inbox', 'schedule', 'case', 'draft', 'status', 'resolve'] as const) {
    states.push(makeState({ ...base, screen }))
    states.push(makeState({ ...base, screen, stale: true, busy: true, busyAction: 'approve-reply' }))
  }
  for (const voicePhase of ['idle', 'starting', 'recording', 'stopping', 'transcribing', 'transcript_ready', 'error'] as const) {
    states.push(makeState({ ...base, screen: 'voice', voicePhase, voiceDurationMs: 39_999 }))
  }
  for (const approvalStage of ['review', 'confirm'] as const) {
    states.push(makeState({ ...base, screen: 'approval', approvalStage, approvalPage: 3, approvalProgress: 2 }))
    states.push(makeState({ ...base, screen: 'approval', approvalStage, errorCode: 'network_error' }))
  }
  states.push(makeState({ ...base, screen: 'case', messagePage: 2, messageTextPage: 4 }))
  states.push(makeState({ ...base, screen: 'resolve', resolveReason: 'other', acknowledgedUnknown: true }))
  return states
}

test('no combination of hostile, huge or exotic text can produce a page the G2 would reject', () => {
  let pages = 0
  for (const text of HOSTILE) {
    for (const state of buildStates(text)) {
      let page: GlassesPage
      try { page = buildGlassesPage(state) } catch (error) { assert.fail(`${state.screen}/${state.voicePhase}: build threw ${String(error)}`) }
      try { validateGlassesPage(page) } catch (error) {
        assert.fail(`${state.screen}/${state.voicePhase}/${state.approvalStage} with ${JSON.stringify(text.slice(0, 24))}: ${String(error)}`)
      }
      for (const container of page.textObject) {
        assert.match(container.content ?? '', ALLOWED, `${state.screen}: non-firmware character in ${container.containerName}`)
      }
      for (const name of page.listObject?.[0]?.itemContainer?.itemName ?? []) assert.match(name, ALLOWED)
      pages++
    }
  }
  assert.ok(pages >= 400, `fuzz exercised only ${pages} pages`)
})

test('CRLF, lone CR and tabs render as line breaks and spaces, not question marks', () => {
  assert.deepEqual(paginateGlassesDisplayText('hello\r\nworld'), ['hello\nworld'])
  assert.deepEqual(paginateGlassesDisplayText('a\rb'), ['a\nb'])
  assert.deepEqual(paginateGlassesDisplayText('a\tb'), ['a b'])
})

test('each emoji or astral character becomes exactly one placeholder', () => {
  assert.equal(glassesReviewCopy('a😀b'), 'a?b')
  assert.equal(canCreateDisplaySafeCopy('😀'.repeat(400)), true)
})

test('the recording meter shows measured input, not an animation that implies sound', () => {
  const silent = buildGlassesPage(makeState({ screen: 'voice', voicePhase: 'recording', voiceSimulation: false, voiceDurationMs: 12_345, voiceLevels: [] }))
  const text = silent.textObject.map((container) => container.content).join('\n')
  assert.ok(text.includes('▁'.repeat(24)), 'silence must be a flat line')

  const speaking = buildGlassesPage(makeState({ screen: 'voice', voicePhase: 'recording', voiceSimulation: false, voiceDurationMs: 12_345, voiceLevels: [0.1, 0.9, 1] }))
  const meter = speaking.textObject.map((container) => container.content).join('\n')
  assert.ok(meter.includes('█'), 'a loud level must reach the top glyph')
  assert.notEqual(meter, text)
})

test('a schedule larger than the native list still builds a valid page', () => {
  const now = new Date().toISOString()
  const schedule = {
    date: now.slice(0, 10), timezone: 'UTC', count: 80, has_more: false, next_offset: null,
    items: Array.from({ length: 80 }, (_, index) => ({ booking_id: `b-${index}`, status: 'confirmed', customer_label: 'Customer', service: 'Cut', staff: 'Ann', starts_at: now, ends_at: now, payment_state: 'paid' })),
  } as unknown as ScheduleData
  const page = buildGlassesPage(makeState({ screen: 'schedule', schedule, fixtureMode: false, connection: 'connected' }))
  validateGlassesPage(page)
  assert.equal(page.listObject?.[0]?.itemContainer?.itemCount, 20)
})
