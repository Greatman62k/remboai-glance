import assert from 'node:assert/strict'
import test from 'node:test'
import { AudioInputSource, EventSourceType, OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { ApiError, type GlanceApi } from '../src/client.ts'
import { GlanceAppController } from '../src/app.ts'
import { DemoFixtures, FIXTURE_CASE_ID } from '../src/demo-fixtures.ts'
import { parseEvenHubEvent } from '../src/evenhub-events.ts'
import { G2_MENU } from '../src/glasses-ui.ts'
import { renderPhoneUI } from '../src/phone-ui.ts'
import type { CaseData, DraftData } from '../src/types.ts'

class MemoryStorage {
  readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

function putGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
}

async function settleSingleClick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300))
}

function menuLabels(app: GlanceAppController): string[] {
  return (app.getGlassesPage().menuObject?.menuItems ?? []).map((item) => item.itemName ?? '')
}

const caseData: CaseData = {
  case_id: 'case-voice', version: 5, status: 'open', category: 'human_request', channel: 'telegram',
  customer_label: 'Synthetic owner case', latest_reply: null, has_earlier: false, context: [],
}
const aiDraft: DraftData = {
  draft_id: 'ai-draft', based_on_version: 5, text: 'I will check and update you shortly.', source: 'ai',
  expires_at: new Date(Date.now() + 60_000).toISOString(),
}

function makeApp(api: GlanceApi) {
  const local = new MemoryStorage()
  const session = new MemoryStorage()
  const documentMock = {
    visibilityState: 'visible',
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null },
  }
  const restoreLocal = putGlobal('localStorage', local)
  const restoreSession = putGlobal('sessionStorage', session)
  const restoreDocument = putGlobal('document', documentMock)
  const root = {
    innerHTML: '',
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null },
  }
  const app = new GlanceAppController(root as unknown as HTMLElement, 'https://api.example/api/v1/glance')
  app.sessions.save({
    access_token: 'token-for-test',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    salon: { name: 'Synthetic Salon' },
  })
  app.state.sessionPresent = true
  app.state.salonName = 'Synthetic Salon'
  app.state.caseData = { ...caseData }
  ;(app as unknown as { api: GlanceApi }).api = api
  return {
    app,
    local,
    session,
    documentMock,
    restore() { restoreDocument(); restoreSession(); restoreLocal() },
  }
}

async function startVoiceThroughG2(app: GlanceAppController): Promise<void> {
  app.state.screen = 'case'
  app.state.focusedAction = 1
  await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
  assert.equal(app.state.screen, 'voice')
  assert.equal(app.state.voicePhase, 'idle')
  await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
}

test('G2 voice-ready stays microphone-off until START and duplicate event paths create one capture', async () => {
  const { app, restore } = makeApp({ getCase: async () => ({ ...caseData }) } as unknown as GlanceApi)
  let finishOpen!: (opened: boolean) => void
  const audioCalls: boolean[] = []
  app.setGlassesAvailable(true)
  app.setAudioControl((open) => {
    audioCalls.push(open)
    return open ? new Promise<boolean>((resolve) => { finishOpen = resolve }) : Promise.resolve(true)
  })

  try {
    app.state.screen = 'case'
    app.state.focusedAction = 1
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'voice')
    assert.equal(app.state.voicePhase, 'idle')
    assert.match(app.getGlassText(), /Mic off/)
    assert.deepEqual(menuLabels(app), ['Start recording', 'Back to case'])
    assert.deepEqual(audioCalls, [])

    const activating = app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    await Promise.resolve()
    assert.equal(app.state.voicePhase, 'starting')
    assert.deepEqual(audioCalls, [true])

    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'textEvent' })
    assert.deepEqual(audioCalls, [true])
    finishOpen(true)
    await activating
    assert.equal(app.state.voicePhase, 'recording')
    assert.match(app.getGlassText(), /Recording/)
    assert.deepEqual(menuLabels(app), ['Stop and review', 'Cancel recording'])
  } finally {
    await app.dispose()
    restore()
  }
})

test('G2 voice-ready BACK returns to case without opening the microphone', async () => {
  const { app, restore } = makeApp({ getCase: async () => ({ ...caseData }) } as unknown as GlanceApi)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.screen = 'case'
    app.state.focusedAction = 1
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.deepEqual(menuLabels(app), ['Start recording', 'Back to case'])
    await app.handleGlassesInput({ kind: 'scroll_down', source: null })
    assert.equal(app.state.focusedAction, 1)
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'case')
    assert.deepEqual(audioCalls, [])
  } finally {
    await app.dispose()
    restore()
  }
})

test('a click echo preceding double-click activates only the selected G2 action once', async () => {
  const { app, restore } = makeApp({ getCase: async () => ({ ...caseData }) } as unknown as GlanceApi)
  const audioCalls: boolean[] = []
  app.setGlassesAvailable(true)
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.screen = 'voice'
    app.state.voicePhase = 'idle'
    const firstTap = parseEvenHubEvent({ textEvent: { containerID: 2, containerName: 'g2-main' } })
    assert.equal(firstTap?.kind, 'click')
    if (firstTap) await app.handleGlassesInput(firstTap)
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.voicePhase, 'recording')
    assert.deepEqual(audioCalls, [true])
  } finally {
    await app.dispose()
    restore()
  }
})

test('long press and release are not mistaken for microphone activation', async () => {
  const { app, restore } = makeApp({ getCase: async () => ({ ...caseData }) } as unknown as GlanceApi)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.screen = 'case'
    app.state.focusedAction = 1
    const longPress = parseEvenHubEvent({ sysEvent: {
      eventType: OsEventTypeList.LONG_PRESS_EVENT,
      eventSource: EventSourceType.TOUCH_EVENT_FROM_RING,
    } })
    const release = parseEvenHubEvent({ sysEvent: {
      eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT,
      eventSource: EventSourceType.TOUCH_EVENT_FROM_RING,
    } })
    assert.equal(longPress?.kind, 'long_press')
    assert.equal(release?.kind, 'long_press_release')
    if (longPress) await app.handleGlassesInput(longPress)
    if (release) await app.handleGlassesInput(release)
    assert.equal(app.state.screen, 'case')
    assert.equal(app.state.voicePhase, 'idle')
    assert.deepEqual(audioCalls, [])

    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'voice')
    assert.deepEqual(audioCalls, [])
    if (longPress) await app.handleGlassesInput(longPress)
    if (release) await app.handleGlassesInput(release)
    assert.equal(app.state.voicePhase, 'idle')
    assert.deepEqual(audioCalls, [])
  } finally {
    await app.dispose()
    restore()
  }
})

test('failed G2 microphone activation stays stopped and never renders an active recording state', async () => {
  const { app, restore } = makeApp({ getCase: async () => ({ ...caseData }) } as unknown as GlanceApi)
  const audioCalls: boolean[] = []
  app.setGlassesAvailable(true)
  app.setAudioControl(async (open) => { audioCalls.push(open); return false })
  try {
    app.state.screen = 'case'
    app.state.focusedAction = 1
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })

    assert.deepEqual(audioCalls, [true])
    assert.equal(app.state.voicePhase, 'error')
    assert.equal((app as unknown as { voiceCapture: { phase: string; byteLength: number } }).voiceCapture.phase, 'idle')
    assert.equal((app as unknown as { voiceCapture: { phase: string; byteLength: number } }).voiceCapture.byteLength, 0)
    assert.match(app.getGlassText(), /Voice stopped/)
    assert.match(app.getGlassText(), /Mic off/)
    assert.doesNotMatch(app.getGlassText(), /G2 mic active/)
  } finally {
    await app.dispose()
    restore()
  }
})

test('resolve requires explicit menu confirmation and native reason selection stays synchronized', async () => {
  const calls: Array<{ method: string; body?: unknown }> = []
  const api = {
    getCase: async () => { calls.push({ method: 'getCase' }); return { ...caseData } },
    resolveCase: async (_caseId: string, body: unknown) => {
      calls.push({ method: 'resolveCase', body })
      return {
        case_id: caseData.case_id, status: 'resolved' as const, resolved_at: new Date().toISOString(),
        version: caseData.version + 1, unknown_reply_acknowledged: false, cancelled_reply_ids: [],
      }
    },
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  ;(app as unknown as { loadInbox(): Promise<void> }).loadInbox = async () => {}

  try {
    app.state.screen = 'case'
    app.state.focusedAction = 3
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'resolve')
    assert.equal(app.state.focusedAction, 0)
    assert.deepEqual(menuLabels(app).slice(-2), ['Confirm resolve', 'Cancel'])
    assert.equal(calls.some((call) => call.method === 'resolveCase'), false)

    await app.handleGlassesInput({ kind: 'click', source: null, envelope: 'listEvent', selectedIndex: 2 })
    assert.equal(app.state.resolveReason, 'no_action_needed')
    assert.match(app.getGlassText(), /Reason 3\/4/)

    // A generic double-click while the reason list is open is not a resolve confirmation.
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'resolve')
    assert.equal(calls.some((call) => call.method === 'resolveCase'), false)

    await app.handleGlassesInput({ kind: 'menu', itemId: G2_MENU.resolveCancel, source: null })
    assert.equal(app.state.screen, 'case')
    assert.equal(calls.some((call) => call.method === 'resolveCase'), false)

    app.state.screen = 'case'
    app.state.focusedAction = 3
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.focusedAction, 0)
    await app.handleGlassesInput({ kind: 'menu', itemId: G2_MENU.resolveConfirm, source: null })
    assert.equal(calls.filter((call) => call.method === 'resolveCase').length, 1)
    assert.equal(app.state.caseData?.status, 'resolved')
  } finally {
    await app.dispose()
    restore()
  }
})

test('invalid resolve action is visibly rejected and cannot resolve a case', async () => {
  let resolves = 0
  const api = {
    resolveCase: async () => {
      resolves += 1
      return {
        case_id: caseData.case_id, status: 'resolved' as const, resolved_at: null,
        version: caseData.version + 1, unknown_reply_acknowledged: false, cancelled_reply_ids: [],
      }
    },
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    app.state.screen = 'resolve'
    app.state.focusedAction = 99
    ;(app as unknown as { render(): void }).render()
    assert.deepEqual(menuLabels(app).slice(-2), ['Confirm resolve', 'Cancel'])
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.focusedAction, 99)
    assert.equal(app.state.screen, 'resolve')
    assert.equal(resolves, 0)
    await app.handleGlassesInput({ kind: 'menu', itemId: G2_MENU.resolveCancel, source: null })
    assert.equal(app.state.screen, 'case')
  } finally {
    await app.dispose()
    restore()
  }
})

test('approval choice-list selection controls the final action instead of a stale focus index', async () => {
  let approvals = 0
  const { app, restore } = makeApp({
    approveReply: async () => {
      approvals += 1
      return { reply_id: 'reply-test', state: 'queued' as const, case_version: caseData.version + 1 }
    },
  } as unknown as GlanceApi)
  try {
    app.state.screen = 'approval'
    app.state.draft = { ...aiDraft }
    app.state.approvalText = aiDraft.text
    app.state.approvalStage = 'confirm'
    app.state.focusedAction = 0
    ;(app as unknown as { render(): void }).render()

    await app.handleGlassesInput({ kind: 'click', source: null, envelope: 'listEvent', selectedIndex: 1 })
    assert.equal(app.state.focusedAction, 1)
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(approvals, 0)
    assert.equal(app.state.screen, 'draft')
  } finally {
    await app.dispose()
    restore()
  }
})

test('single inbox click opens the selected case, root double-click exits to Even Hub, and audio never navigates', async () => {
  const fixtures = new DemoFixtures()
  fixtures.startDemo()
  const calls: string[] = []
  const api = {
    getCase: async (caseId: string) => { calls.push(caseId); return fixtures.getCase(caseId) },
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  const exitModes: number[] = []
  app.setPageShutdownControl(async (exitMode) => { exitModes.push(exitMode); return true })
  try {
    app.state.fixtureMode = true
    app.state.connection = 'development-fixtures'
    app.state.screen = 'inbox'
    app.state.inbox = await fixtures.getInbox()
    app.state.selectedIndex = 0

    const omittedZero = parseEvenHubEvent({ listEvent: { containerID: 2 } })
    assert.equal(omittedZero?.kind, 'click')
    if (!omittedZero) throw new Error('Expected a native list click.')
    await app.handleGlassesInput(omittedZero)
    await settleSingleClick()
    assert.equal(app.state.caseData?.customer_label, 'Amina')
    assert.deepEqual(calls, [app.state.inbox!.items[0].case_id])

    app.state.screen = 'inbox'
    app.state.selectedIndex = 0
    const selectedKendi = parseEvenHubEvent({ listEvent: { containerID: 2, currentSelectItemIndex: 2 } })
    assert.equal(selectedKendi?.kind, 'click')
    if (!selectedKendi) throw new Error('Expected the selected native list item click.')
    await app.handleGlassesInput(selectedKendi)
    await settleSingleClick()
    assert.equal(app.state.caseData?.customer_label, 'Kendi')
    assert.equal(calls.at(-1), app.state.inbox!.items[2].case_id)

    const callsBeforeEcho = calls.length
    const echo = parseEvenHubEvent({ sysEvent: { eventSource: 1 } })
    if (echo) await app.handleGlassesInput(echo)
    assert.equal(calls.length, callsBeforeEcho)

    app.state.screen = 'inbox'
    app.state.focusedAction = 0
    app.state.selectedIndex = 0
    const rootCalls = calls.length
    const rootTap = parseEvenHubEvent({ listEvent: { containerID: 2 } })
    if (rootTap) await app.handleGlassesInput(rootTap)
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'inbox')
    assert.equal(calls.length, rootCalls)
    assert.deepEqual(exitModes, [1])

    const audio = parseEvenHubEvent({ audioEvent: { source: AudioInputSource.Glasses, audioPcm: new Uint8Array([1, 2]) } })
    assert.equal(audio?.kind, 'audio')
    if (audio) await app.handleGlassesInput(audio)
    assert.equal(app.state.screen, 'inbox')
    assert.equal(calls.length, rootCalls)
  } finally {
    await app.dispose()
    restore()
  }
})

test('first inbox load selects the highest-priority case while preserving oldest-first row order', async () => {
  const fixtures = new DemoFixtures()
  fixtures.startDemo()
  const baseInbox = await fixtures.getInbox()
  const priorityInbox = {
    ...baseInbox,
    items: baseInbox.items.map((item, index) => ({
      ...item,
      category: index === 1 ? 'emergency' : index === 2 ? 'complaint' : 'human_request',
    })),
  }
  const api = { getInbox: async () => structuredClone(priorityInbox) } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    app.state.screen = 'inbox'
    app.state.inbox = null
    await (app as unknown as { loadInbox(): Promise<void> }).loadInbox()
    assert.deepEqual(app.state.inbox?.items.map((item) => item.case_id), baseInbox.items.map((item) => item.case_id))
    assert.equal(app.state.selectedIndex, 1)
    assert.match(app.getGlassText(), /Urgent \| Telegram/)
    assert.match(JSON.stringify(app.getGlassesPage().listObject), /Nia \| Emergency/)

    app.state.selectedIndex = 2
    await (app as unknown as { loadInbox(): Promise<void> }).loadInbox()
    assert.equal(app.state.selectedIndex, 2)
  } finally {
    await app.dispose()
    restore()
  }
})

test('voice intent selection uses only its explicit draft endpoint and never sends', async () => {
  const calls: Array<{ method: string; content?: string }> = []
  let replyDraft = false
  let nextRevision = false
  const api = {
    getCase: async () => { calls.push({ method: 'getCase' }); return { ...caseData } },
    createManualDraft: async (_caseId: string, _version: number, text: string) => {
      calls.push({ method: 'manual', content: text })
      replyDraft = true
      return { ...aiDraft, draft_id: 'owner-draft', text, source: 'owner' as const }
    },
    reviseDraft: async (_caseId: string, _draftId: string, _version: number, instruction: string) => {
      calls.push({ method: 'revise', content: instruction })
      nextRevision = true
      return { ...aiDraft, draft_id: 'revised-draft' }
    },
    approveReply: async () => { calls.push({ method: 'approve' }); return { reply_id: 'reply', state: 'queued' as const, case_version: 6 } },
  } as unknown as GlanceApi
  const { app, local, session, restore } = makeApp(api)
  try {
    app.state.screen = 'voice'
    app.state.voicePhase = 'transcript_ready'
    app.state.voiceTranscript = 'Please let me check and update you shortly.'
    ;(app as unknown as { renderedScreen: string }).renderedScreen = 'voice'
    await (app as unknown as { useVoiceTranscriptAsReply(): Promise<void> }).useVoiceTranscriptAsReply()
    assert.equal(replyDraft, true)
    assert.deepEqual(calls.map((call) => call.method), ['getCase', 'manual'])
    assert.equal(app.state.draft?.source, 'owner')
    assert.equal(app.state.draft?.text, 'Please let me check and update you shortly.')
    assert.equal(app.state.screen, 'draft')
    assert.equal(app.state.voiceTranscript, '')

    calls.length = 0
    app.state.screen = 'voice'
    app.state.voicePhase = 'transcript_ready'
    app.state.voiceTranscript = 'Make it shorter and warmer.'
    app.state.draft = { ...aiDraft }
    app.state.editorText = aiDraft.text
    app.state.stale = false
    ;(app as unknown as { renderedScreen: string }).renderedScreen = 'voice'
    await (app as unknown as { useVoiceTranscriptAsInstruction(): Promise<void> }).useVoiceTranscriptAsInstruction()
    assert.equal(nextRevision, true)
    assert.deepEqual(calls.map((call) => call.method), ['getCase', 'revise'])
    assert.equal(calls[1].content, 'Make it shorter and warmer.')
    assert.equal(app.state.draft?.draft_id, 'revised-draft')
    assert.equal(app.state.screen, 'draft')
    assert.equal(app.state.voiceTranscript, '')

    assert.equal(calls.some((call) => call.method === 'approve'), false)
    assert.equal([...local.values.values()].some((value) => value.includes('Please let me check') || value.includes('Make it shorter')), false)
    assert.equal([...session.values.values()].some((value) => value.includes('Please let me check') || value.includes('Make it shorter')), false)
  } finally {
    await app.dispose()
    restore()
  }
})

test('G2 capture is owner-started and microphone closes on backgrounding; session loss clears transient transcript', async () => {
  const api = {
    getCase: async () => ({ ...caseData }),
    transcribeAudio: async () => ({ transcript: 'private spoken words', duration_ms: 321 }),
  } as unknown as GlanceApi
  const { app, documentMock, restore } = makeApp(api)
  const audioCalls: Array<{ open: boolean; source?: AudioInputSource }> = []
  app.setAudioControl(async (open, source) => {
    audioCalls.push({ open, source })
    return true
  })
  try {
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    assert.deepEqual(audioCalls[0], { open: true, source: AudioInputSource.Glasses })
    assert.equal(app.state.voicePhase, 'recording')
    await app.handleGlassesInput({ kind: 'audio', source: AudioInputSource.Glasses, pcm: new Uint8Array([1, 2, 3, 4]) })
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 4)

    documentMock.visibilityState = 'hidden'
    await (app as unknown as { onVisibilityChange(): Promise<void> }).onVisibilityChange()
    assert.equal(audioCalls.at(-1)?.open, false)
    assert.equal(app.state.voicePhase, 'error')
    assert.equal(app.state.voiceTranscript, '')
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)

    app.state.voicePhase = 'transcript_ready'
    app.state.voiceTranscript = 'temporary transcript'
    const pendingKey = (app as unknown as { keys: { acquire(scope: string, payload: unknown, create?: () => string): string; get(scope: string): { key: string } | null } }).keys
      .acquire('approve:case-voice', { expected_version: 5, draft_id: 'ai-draft', text: 'Exact pending reply' }, () => 'pending-key')
    const lost = (app as unknown as { handleLostSession(error: unknown): boolean }).handleLostSession(
      new ApiError('session_revoked', 401, 'safe'),
    )
    assert.equal(lost, true)
    assert.equal(app.state.screen, 'pair')
    assert.equal(app.state.voiceTranscript, '')
    assert.equal(app.state.caseData, null)
    assert.equal(app.sessions.load(), null)
    assert.equal((app as unknown as { keys: { get(scope: string): { key: string } | null } }).keys.get('approve:case-voice')?.key, pendingKey)
  } finally {
    await app.dispose()
    restore()
  }
})

test('voice cancellation and leaving transcript review clear transient speech and close recording', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, local, session, restore } = makeApp(api)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  const click = async (action: string) => {
    const target = { hasAttribute: () => false, dataset: { action } }
    await (app as unknown as { handleClick(event: Event): Promise<void> }).handleClick({
      target: { closest: () => target },
    } as unknown as Event)
  }

  try {
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    await app.handleGlassesInput({ kind: 'audio', source: AudioInputSource.Glasses, pcm: new Uint8Array([1, 2, 3, 4]) })
    await click('cancel-voice')
    assert.deepEqual(audioCalls, [true, false])
    assert.equal(app.state.screen, 'case')
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)

    app.state.screen = 'voice'
    app.state.voicePhase = 'transcript_ready'
    app.state.voiceTranscript = 'temporary recognized words'
    await click('voice-back-case')
    assert.equal(app.state.voiceTranscript, '')
    assert.equal(app.state.screen, 'case')
    assert.equal([...local.values.values(), ...session.values.values()].some((value) => value.includes('temporary recognized words')), false)
  } finally {
    await app.dispose()
    restore()
  }
})

test('losing the glasses connection while recording closes the microphone and clears PCM', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    await app.handleGlassesInput({ kind: 'audio', source: AudioInputSource.Glasses, pcm: new Uint8Array([1, 2, 3, 4]) })

    app.setGlassesAvailable(false)
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.deepEqual(audioCalls, [true, false])
    assert.equal(app.state.voicePhase, 'error')
    assert.match(app.state.voiceError, /connection was lost/i)
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)
  } finally {
    await app.dispose()
    restore()
  }
})

test('disposing the app requests microphone shutdown before the page exit handler returns', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    const disposing = app.dispose()
    assert.deepEqual(audioCalls, [true, false])
    await disposing
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)
  } finally {
    await app.dispose()
    restore()
  }
})

test('G2 fixture screens are glanceable and support glasses-only reply review', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  const render = () => (app as unknown as { render(): void }).render()
  const screenText = () => app.getGlassText()
  try {
    const access = app as unknown as { api: GlanceApi; activateGlassAction(): Promise<void> }
    app.fixtures.startDemo()
    access.api = app.fixtures
    app.state.fixtureMode = true
    app.state.connection = 'development-fixtures'

    app.state.screen = 'pair'
    render()
    assert.match(screenText(), /Pair/)
    assert.match(screenText(), /Pair this device with Telegram/)

    app.state.screen = 'inbox'
    app.state.inbox = await app.fixtures.getInbox()
    render()
    assert.match(screenText(), /Glance demo/)
    assert.match(screenText(), /▶ 1\/3 \| Needs review \| Telegram/)
    assert.match(JSON.stringify(app.getGlassesPage().listObject), /Amina \| Owner request/)
    assert.match(JSON.stringify(app.getGlassesPage().listObject), /Nia \| Deposit question/)
    assert.match(JSON.stringify(app.getGlassesPage().menuObject), /Open selected case/)

    await app.handleGlassesInput({ kind: 'click', source: null, envelope: 'listEvent', selectedIndex: 0 })
    await settleSingleClick()
    assert.equal(app.state.screen, 'case')
    assert.match(screenText(), /Needs review \| Amina \| Owner request/)
    assert.match(screenText(), /Message 1\/10/)
    assert.match(screenText(), /The owner is checking the request/i)
    const firstContextPage = screenText()
    await app.handleGlassesInput({ kind: 'scroll_up', source: null })
    assert.match(screenText(), /Message 2\/10/)
    assert.match(screenText(), /I am nearby now/i)
    assert.notEqual(screenText(), firstContextPage)
    await app.handleGlassesInput({ kind: 'scroll_down', source: null })
    assert.equal(screenText(), firstContextPage)

    app.state.focusedAction = 0
    render()
    await access.activateGlassAction()
    assert.equal(app.state.screen, 'draft')
    assert.match(screenText(), /AI draft \| Not sent/)
    assert.match(screenText(), /Not sent/)

    app.state.screen = 'approval'
    app.state.approvalText = 'Sensitive exact outgoing reply must be reviewed on G2.'
    app.state.reply = null
    render()
    assert.match(screenText(), /Sensitive exact outgoing reply/)
    assert.match(screenText(), /Exact reply 1\/1 \| Not sent/)
    await access.activateGlassAction()
    assert.equal(app.state.screen, 'approval')
    assert.equal(app.state.reply, null)

    app.state.screen = 'status'
    app.state.reply = {
      reply_id: 'synthetic-status', case_id: FIXTURE_CASE_ID, state: 'queued', delivery: 'unconfirmed',
      error_category: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      submitted_at: null, delivered_at: null, failed_at: null,
    }
    render()
    assert.match(screenText(), /Queued/)
    assert.match(screenText(), /Not sent yet/)
    assert.doesNotMatch(screenText(), /Delivered/)
    assert.doesNotMatch(screenText(), /DELIVERED/)

    app.state.screen = 'resolve'
    app.state.caseData = { ...app.state.caseData!, latest_reply: { ...app.state.reply, state: 'queued' } }
    render()
    assert.match(screenText(), /Queued reply will be cancelled and not sent/)

    app.state.screen = 'case'
    app.state.focusedAction = 4
    await access.activateGlassAction()
    assert.equal(app.state.screen, 'inbox')

    app.state.caseData = await app.fixtures.getCase(FIXTURE_CASE_ID)
    app.state.screen = 'case'
    app.state.focusedAction = 1
    const audioControlCalls: boolean[] = []
    app.setAudioControl(async (open) => { audioControlCalls.push(open); return true })
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.voicePhase, 'idle')
    assert.deepEqual(audioControlCalls, [])
    await app.handleGlassesInput({ kind: 'double_click', source: null, envelope: 'sysEvent' })
    assert.equal(app.state.screen, 'voice')
    assert.match(screenText(), /Voice input \| ○ Simulation/)
    assert.match(screenText(), /Simulation only/)
    assert.match(screenText(), /No audio buffered/)
    assert.deepEqual(menuLabels(app), ['Stop and review', 'Cancel recording'])
    assert.match(screenText(), /00:00 \/ 00:40/)
    assert.match(screenText(), /No audio buffered/)
    assert.doesNotMatch(screenText(), /Audio buffered in memory/)
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)
    assert.deepEqual(audioControlCalls, [])

    await access.activateGlassAction()
    assert.equal(app.state.voicePhase, 'transcript_ready')
    assert.match(screenText(), /Transcript \| Simulated/)
    assert.deepEqual(menuLabels(app), ['Use as reply', 'Draft needed', 'Cancel'])
    assert.equal(audioControlCalls.length, 0)

    app.state.screen = 'inbox'
    app.state.inbox = { items: [], open_count: 0, has_more: false, next_cursor: null }
    app.state.connection = 'loading'
    render()
    assert.match(screenText(), /Checking open cases/)
    app.state.connection = 'connected'
    render()
    assert.match(screenText(), /No open escalations/)
    app.state.connection = 'offline'
    render()
    assert.match(screenText(), /Inbox unavailable/)

    app.state.screen = 'voice'
    app.state.voicePhase = 'error'
    app.state.voiceError = 'Synthetic bounded error.'
    render()
    assert.match(screenText(), /Voice stopped/)
    assert.match(screenText(), /Synthetic bounded error/)
  } finally {
    await app.dispose()
    restore()
  }
})

test('native inbox list selection survives omitted index zero and opens the selected case', async () => {
  const { app, restore } = makeApp({} as GlanceApi)
  try {
    app.fixtures.startDemo()
    ;(app as unknown as { api: GlanceApi }).api = app.fixtures
    app.state.fixtureMode = true
    app.state.connection = 'development-fixtures'
    app.state.screen = 'inbox'
    app.state.inbox = await app.fixtures.getInbox()

    await app.handleGlassesInput({
      kind: 'scroll_down', source: null, envelope: 'listEvent', selectedIndex: 2,
    })
    assert.equal(app.state.selectedIndex, 2)
    await app.handleGlassesInput({ kind: 'click', source: null, envelope: 'listEvent' })
    await settleSingleClick()
    assert.equal(app.state.screen, 'case')
    assert.equal(app.state.caseData?.customer_label, 'Kendi')

    app.state.screen = 'inbox'
    app.state.selectedIndex = 2
    await app.handleGlassesInput({
      kind: 'click', source: null, envelope: 'listEvent', selectedIndex: 0,
    })
    await settleSingleClick()
    assert.equal(app.state.screen, 'case')
    assert.equal(app.state.caseData?.customer_label, 'Amina')
  } finally {
    await app.dispose()
    restore()
  }
})

test('lightweight status polling refreshes context only for case changes and renders reply-only changes', async () => {
  const current: CaseData = { ...caseData, version: 4 }
  const updated: CaseData = { ...current, version: 5, context: [{
    sequence: 1, actor: 'customer', text: 'Updated synthetic question.', created_at: new Date().toISOString(),
  }] }
  let status: Awaited<ReturnType<GlanceApi['getCaseStatus']>> = {
    case_id: current.case_id, status: 'open', version: 4, latest_reply: null, case_updated_at: new Date().toISOString(),
  }
  const calls: string[] = []
  const reply = {
    reply_id: 'reply-status-only', case_id: current.case_id, state: 'queued' as const,
    delivery: 'unconfirmed' as const, error_category: null, created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(), submitted_at: null, delivered_at: null, failed_at: null,
  }
  const api = {
    getCaseStatus: async () => { calls.push('status'); return { ...status } },
    getCase: async () => { calls.push('context'); return { ...updated } },
    getReply: async () => { calls.push('reply'); return { ...reply } },
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    app.state.caseData = current
    app.state.screen = 'case'
    await (app as unknown as { refreshCaseStatus(): Promise<void> }).refreshCaseStatus()
    assert.deepEqual(calls, ['status'])
    assert.equal(app.state.caseData?.version, 4)

    status = { ...status, version: 5 }
    await (app as unknown as { refreshCaseStatus(): Promise<void> }).refreshCaseStatus()
    assert.deepEqual(calls, ['status', 'status', 'context'])
    assert.equal(app.state.caseData?.version, 5)
    assert.equal(app.state.caseData?.context[0]?.text, 'Updated synthetic question.')

    status = { ...status, latest_reply: { reply_id: reply.reply_id, state: 'queued', updated_at: reply.updated_at } }
    await (app as unknown as { refreshCaseStatus(): Promise<void> }).refreshCaseStatus()
    assert.deepEqual(calls, ['status', 'status', 'context', 'status', 'reply'])
    assert.equal(app.state.reply?.reply_id, reply.reply_id)
    assert.equal(app.state.caseData?.latest_reply?.state, 'queued')
  } finally {
    await app.dispose()
    restore()
  }
})

test('G2 recording and transcript screens show bounded state and explicit on-glasses intent choices', async () => {
  const api = {} as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    app.state.screen = 'voice'
    app.state.voicePhase = 'recording'
    app.state.voiceDurationMs = 8_000
    ;(app as unknown as { render(): void }).render()
    const recording = app.getGlassText()
    assert.match(recording, /Voice input \| ● Recording/)
    assert.match(recording, /00:08 \/ 00:40/)
    assert.deepEqual(menuLabels(app), ['Stop and review', 'Cancel recording'])

    app.state.voicePhase = 'transcript_ready'
    app.state.voiceTranscript = 'The complete recognized sentence can be reviewed on G2.'
    ;(app as unknown as { render(): void }).render()
    const transcript = app.getGlassText()
    assert.match(transcript, /Not sent/)
    assert.match(transcript, /The complete recognized sentence can be reviewed on\s+G2\./)
    assert.deepEqual(menuLabels(app), ['Use as reply', 'Draft needed', 'Cancel'])
  } finally {
    await app.dispose()
    restore()
  }
})

test('development demo labels voice as simulated and keeps explicit choices on fixture APIs', async () => {
  const api = {} as GlanceApi
  const { app, local, session, restore } = makeApp(api)
  try {
    app.fixtures.startDemo()
    ;(app as unknown as { api: GlanceApi }).api = app.fixtures
    app.sessions.clear()
    app.state.fixtureMode = true
    app.state.sessionPresent = false
    app.state.caseData = await app.fixtures.getCase(FIXTURE_CASE_ID)
    app.state.screen = 'case'
    ;(app as unknown as { showDemoTranscript(): void }).showDemoTranscript()
    assert.equal(app.state.voiceSimulation, true)
    const transcriptScreen = renderPhoneUI(app.state, {
      demoFixturesEnabled: false,
      resolveReasons: [],
      canRetrySameAction: () => false,
      uncertainNote: () => '',
    })
    assert.match(transcriptScreen, /Simulated transcript · fixture only/)
    assert.match(transcriptScreen, /no microphone or ASR was used/i)

    const ai = await app.fixtures.createDraft(app.state.caseData!.case_id, app.state.caseData!.version, 'fixture-ai')
    app.state.draft = ai
    app.state.editorText = ai.text
    await (app as unknown as { useVoiceTranscriptAsInstruction(): Promise<void> }).useVoiceTranscriptAsInstruction()
    assert.equal(app.state.draft?.source, 'ai')
    assert.equal(app.state.screen, 'draft')

    app.state.screen = 'case'
    app.state.caseData = await app.fixtures.getCase(app.state.caseData!.case_id)
    ;(app as unknown as { showDemoTranscript(): void }).showDemoTranscript()
    await (app as unknown as { useVoiceTranscriptAsReply(): Promise<void> }).useVoiceTranscriptAsReply()
    assert.equal(app.state.draft?.source, 'owner')
    assert.equal(app.state.screen, 'draft')
    assert.equal(app.state.draft?.text, 'Shorten it and mention walk-ins are accepted until five.')
    assert.equal([...local.values.values(), ...session.values.values()].some((value) => value.includes('walk-ins may be available')), false)
    assert.equal(app.sessions.load(), null)
    assert.equal(app.state.fixtureMode, true)
  } finally {
    await app.dispose()
    restore()
  }
})

test('failed transcription releases captured PCM after the microphone has closed', async () => {
  const sequence: string[] = []
  const api = {
    getCase: async () => ({ ...caseData }),
    transcribeAudio: async () => {
      sequence.push('transcribe')
      throw new ApiError('transcription_timeout', 504, 'safe timeout', null, null, true)
    },
  } as unknown as GlanceApi
  const { app, local, session, restore } = makeApp(api)
  app.setAudioControl(async (open) => {
    sequence.push(open ? 'microphone_open' : 'microphone_closed')
    return true
  })

  try {
    app.state.screen = 'case'
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    await app.handleGlassesInput({ kind: 'audio', source: AudioInputSource.Glasses, pcm: new Uint8Array([9, 8, 7, 6]) })
    await (app as unknown as { stopAndTranscribe(reason: 'owner'): Promise<void> }).stopAndTranscribe('owner')

    assert.deepEqual(sequence, ['microphone_open', 'microphone_closed', 'transcribe'])
    assert.equal(app.state.voicePhase, 'error')
    assert.equal(app.state.voiceTranscript, '')
    assert.equal((app as unknown as { voiceCapture: { byteLength: number } }).voiceCapture.byteLength, 0)
    assert.equal([...local.values.values(), ...session.values.values()].some((value) => value.includes('9876')), false)
  } finally {
    await app.dispose()
    restore()
  }
})

test('a throwing teardown step cannot skip microphone shutdown during dispose', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  const audioCalls: boolean[] = []
  app.setAudioControl(async (open) => { audioCalls.push(open); return true })
  try {
    app.state.glassesAvailable = true
    await startVoiceThroughG2(app)
    ;(app as unknown as { root: { removeEventListener(): void } }).root.removeEventListener = () => {
      throw new Error('simulated teardown failure')
    }
    await assert.rejects(app.dispose(), /simulated teardown failure/)
    assert.deepEqual(audioCalls, [true, false])
  } finally {
    restore()
  }
})

test('explicit revoke wipes pending-action payloads, workspace and session from storage', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, local, restore } = makeApp(api)
  try {
    const internals = app as unknown as {
      keys: { acquire(scope: string, payload: unknown): string }
      liveApi: { revokeCurrentSession(): Promise<void>; forgetCachedResponses(): void }
      revokeCurrentDevice(): Promise<void>
    }
    internals.keys.acquire('approve:case-1', { text: 'private customer-facing reply' })
    assert.ok(local.getItem('remboai-glance.pending-actions.v1')?.includes('private customer-facing reply'))
    internals.liveApi = { revokeCurrentSession: async () => { app.sessions.clear() }, forgetCachedResponses() {} }
    await internals.revokeCurrentDevice()
    assert.equal(local.getItem('remboai-glance.pending-actions.v1'), null)
    assert.equal(local.getItem('remboai-glance.session.v1'), null)
    assert.equal(app.state.sessionPresent, false)
  } finally {
    await app.dispose()
    restore()
  }
})

test('two approval inputs in the same tick send at most one approval request', async () => {
  const now = new Date().toISOString()
  let approvals = 0
  let getCaseCalls = 0
  const api = {
    getCase: async () => {
      // The second caller's refresh resolves only after the first approval has fully completed.
      if (++getCaseCalls === 2) await new Promise((resolve) => setTimeout(resolve, 40))
      return { ...caseData }
    },
    approveReply: async () => { approvals++; return { reply_id: 'reply-1', case_version: 6 } },
    getReply: async () => ({ reply_id: 'reply-1', case_id: caseData.case_id, state: 'queued', delivery: 'unconfirmed',
      error_category: null, created_at: now, updated_at: now, submitted_at: null, delivered_at: null, failed_at: null }),
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    const internals = app as unknown as {
      approvalSnapshot: string; approvalDraftSnapshot: string; approveExactText(): Promise<void>
    }
    app.state.caseData = { ...caseData }
    app.state.draft = { draft_id: 'draft-1', based_on_version: caseData.version, text: 'Hello there', source: 'ai', expires_at: new Date(Date.now() + 60_000).toISOString() } as DraftData
    app.state.approvalText = 'Hello there'
    app.state.reviewedExactText = true
    internals.approvalSnapshot = 'Hello there'
    internals.approvalDraftSnapshot = 'draft-1'
    await Promise.all([internals.approveExactText(), internals.approveExactText()])
    assert.equal(approvals, 1)
  } finally {
    await app.dispose()
    restore()
  }
})

test('two draft requests in the same tick create one draft', async () => {
  const now = new Date().toISOString()
  let creates = 0
  let getCaseCalls = 0
  const api = {
    getCase: async () => {
      if (++getCaseCalls === 2) await new Promise((resolve) => setTimeout(resolve, 40))
      return { ...caseData }
    },
    createDraft: async () => {
      creates++
      return { draft_id: `draft-${creates}`, based_on_version: caseData.version, text: 'Hello', source: 'ai', expires_at: new Date(Date.now() + 60_000).toISOString() }
    },
  } as unknown as GlanceApi
  const { app, restore } = makeApp(api)
  try {
    app.state.caseData = { ...caseData }
    const generate = () => (app as unknown as { generateDraft(): Promise<void> }).generateDraft()
    await Promise.all([generate(), generate()])
    assert.equal(creates, 1)
    void now
  } finally {
    await app.dispose()
    restore()
  }
})

test('a revoke that cannot reach the server offers local removal; a definitive refusal does not', async () => {
  for (const [code, status, expectOffer] of [['network_error', 0, true], ['request_timeout', 0, true], ['http_503', 503, true], ['forbidden', 403, false]] as const) {
    const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
    const { app, restore } = makeApp(api)
    try {
      const internals = app as unknown as {
        liveApi: { revokeCurrentSession(): Promise<void>; forgetCachedResponses(): void }
        revokeCurrentDevice(): Promise<void>
      }
      internals.liveApi = {
        revokeCurrentSession: async () => { throw new ApiError(code, status, 'x', null, null, true) },
        forgetCachedResponses() {},
      }
      await internals.revokeCurrentDevice()
      assert.equal(app.state.revokeFailed, expectOffer, `${code}`)
      assert.equal(app.state.sessionPresent, true, 'a failed revoke must keep the session until the owner chooses')
    } finally {
      await app.dispose()
      restore()
    }
  }
})

test('forget-device wipes the session, workspace, pending payloads and cached bodies, and says the server session is still valid', async () => {
  const api = { getCase: async () => ({ ...caseData }) } as unknown as GlanceApi
  const { app, local, restore } = makeApp(api)
  try {
    let cacheCleared = 0
    const internals = app as unknown as {
      keys: { acquire(scope: string, payload: unknown): string }
      liveApi: { revokeCurrentSession(): Promise<void>; forgetCachedResponses(): void }
      forgetDeviceLocally(): Promise<void>
    }
    internals.liveApi = { revokeCurrentSession: async () => {}, forgetCachedResponses: () => { cacheCleared++ } }
    internals.keys.acquire('approve:case-1', { text: 'private customer-facing reply' })
    // Not offered unless a revoke actually failed to reach the server.
    await internals.forgetDeviceLocally()
    assert.equal(app.state.sessionPresent, true)

    app.state.revokeFailed = true
    await internals.forgetDeviceLocally()
    assert.equal(app.state.sessionPresent, false)
    assert.equal(app.state.revokeFailed, false)
    assert.equal(local.getItem('remboai-glance.session.v1'), null)
    assert.equal(local.getItem('remboai-glance.pending-actions.v1'), null)
    assert.equal(cacheCleared, 1)
    assert.match(app.state.message, /NOT revoked/)
    assert.match(app.state.message, /check the case before re-sending/i)
  } finally {
    await app.dispose()
    restore()
  }
})
