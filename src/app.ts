import { EventSourceType } from '@evenrealities/even_hub_sdk'
import { GlanceApiClient, ApiError, userMessageForError, type GlanceApi } from './client.ts'
import { DEMO_FIXTURES_ENABLED, FIXTURES_AVAILABLE, SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED } from './config.ts'
import { DemoFixtures } from './demo-fixtures.ts'
import { PhysicalPressDeduplicator, RING_EVENT_SOURCE, type GlanceInput } from './evenhub-events.ts'
import { AudioCaptureError, G2PcmCapture, type AudioInputControl, type CaptureStopReason, type CaptureStopRequest } from './audio-capture.ts'
import { DEVICE_LABEL, SessionStore, isValidPairingCode, normalizePairingCode } from './session.ts'
import type {
  CaseData,
  InboxData,
  ResolveReason,
} from './types.ts'
import type { GlanceScreen } from './state-view.ts'
import { EMPTY_APP_STATE, type AppState } from './app-state.ts'
import { BODY_LINES, buildGlassesPage, glassesPageText, G2_MENU, hasUncertainApproval, needsGlassesReviewCopy, paginateGlassesApprovalText, paginateGlassesDisplayText, type GlassesPage } from './glasses-ui.ts'
import { runtimeMetrics } from './runtime-metrics.ts'
import { nextPollDelay, POLL_BASE_MS, type PollOutcome } from './polling.ts'
import { WorkspaceStore } from './workspace.ts'
import { renderPhoneUI } from './phone-ui.ts'
import { AppWorkflowController, type AppWorkflowHost } from './app-workflows.ts'
import {
  IdempotencyKeyBook,
  CONTEXT_PAGE_SIZE,
  messagePage,
  prioritizedCaseIndex,
  sortInboxOldestFirst,
} from './workflow.ts'

const REASONS: Array<{ value: ResolveReason; label: string }> = [
  { value: 'handled_in_person', label: 'Handled in person' },
  { value: 'customer_updated', label: 'Customer updated' },
  { value: 'no_action_needed', label: 'No action needed' },
  { value: 'other', label: 'Other' },
]
const AUDIO_INPUT_LABEL = SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED ? 'simulator host microphone' : 'G2 microphone'

function dateTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return 'Time unavailable'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function inboxSignature(inbox: InboxData | null): string {
  if (!inbox) return ''
  return JSON.stringify([inbox.open_count, inbox.items.map((item) => [item.case_id, item.version, item.status, item.category])])
}


const SINGLE_CLICK_SETTLE_MS = 280

export class GlanceAppController {
  readonly state: AppState = structuredClone(EMPTY_APP_STATE)
  readonly sessions: SessionStore
  readonly liveApi: GlanceApiClient
  readonly fixtures: DemoFixtures | null = FIXTURES_AVAILABLE ? new DemoFixtures() : null
  private api: GlanceApi
  private readonly workflows: AppWorkflowController
  private readonly keys = new IdempotencyKeyBook()
  // Explicitly selected voice actions use the same durable, payload-bound keys
  // as other writes so an Android WebView restart cannot mint a second action.
  private readonly voiceKeys = this.keys
  private readonly workspace = new WorkspaceStore()
  private readonly voiceCapture = new G2PcmCapture()
  private readonly root: HTMLElement
  private glassesWriter: ((page: GlassesPage) => void) | null = null
  private readonly physicalPresses = new PhysicalPressDeduplicator()
  private audioControl: AudioInputControl | null = null
  private pageShutdownControl: ((exitMode: number) => Promise<boolean>) | null = null
  private pollTimer: number | null = null
  private foreground = true
  private pollController: AbortController | null = null
  private statusController: AbortController | null = null
  private pendingSingleClickTimer: ReturnType<typeof setTimeout> | null = null
  private pollInProgress = false
  private pollIdleStreak = 0
  private pollErrorStreak = 0
  private pollOutcome: PollOutcome = 'skipped'
  private lastGlassesProgressAt = 0
  private foregroundRefreshInProgress = false
  private statusRefreshInProgress = false
  private approvalSnapshot = ''
  private approvalDraftSnapshot = ''
  private transcriptionController: AbortController | null = null
  private uploadingPcm: Uint8Array | null = null
  private voiceGeneration = 0
  private voiceFinish: Promise<void> | null = null
  private demoCaptureTimer: ReturnType<typeof globalThis.setInterval> | null = null
  private demoCaptureStartedAt = 0
  private voiceDerivedDraftIds = new Set<string>()
  private lastRenderedGlasses = ''
  private renderedScreen: GlanceScreen | null = null
  private readonly visibilityHandler = () => void this.onVisibilityChange()
  private readonly clickHandler = (event: Event) => void this.handleClick(event)
  private readonly inputHandler = (event: Event) => this.handleInput(event)
  private readonly changeHandler = (event: Event) => this.handleChange(event)
  private readonly submitHandler = (event: Event) => void this.handleSubmit(event)
  private disposed = false
  private started = false
  private readonly lifecycleController = new AbortController()

  constructor(root: HTMLElement, apiBase: string) {
    this.root = root
    this.sessions = new SessionStore()
    this.liveApi = new GlanceApiClient(apiBase, this.sessions)
    this.api = this.liveApi
    const app = this
    const host: AppWorkflowHost = {
      get state() { return app.state },
      get api() { return app.api },
      get disposed() { return app.disposed },
      get foreground() { return app.foreground },
      get lifecycleController() { return app.lifecycleController },
      get sessions() { return app.sessions },
      get liveApi() { return app.liveApi },
      get keys() { return app.keys },
      get voiceKeys() { return app.voiceKeys },
      get workspace() { return app.workspace },
      get voiceDerivedDraftIds() { return app.voiceDerivedDraftIds },
      get pollIdleStreak() { return app.pollIdleStreak },
      set pollIdleStreak(value: number) { app.pollIdleStreak = value },
      get pollErrorStreak() { return app.pollErrorStreak },
      set pollErrorStreak(value: number) { app.pollErrorStreak = value },
      get pollOutcome() { return app.pollOutcome },
      set pollOutcome(value) { app.pollOutcome = value },
      get statusController() { return app.statusController },
      set statusController(value) { app.statusController = value },
      get statusRefreshInProgress() { return app.statusRefreshInProgress },
      set statusRefreshInProgress(value: boolean) { app.statusRefreshInProgress = value },
      get approvalSnapshot() { return app.approvalSnapshot },
      set approvalSnapshot(value: string) { app.approvalSnapshot = value },
      get approvalDraftSnapshot() { return app.approvalDraftSnapshot },
      set approvalDraftSnapshot(value: string) { app.approvalDraftSnapshot = value },
      render: () => app.render(),
      clearVoiceWorkflow: (message) => app.clearVoiceWorkflow(message),
      loadInbox: (polling) => app.loadInbox(polling),
      stopDemo: () => app.stopDemo(),
    }
    this.workflows = new AppWorkflowController(host)
  }

  async start(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    this.root.addEventListener('click', this.clickHandler)
    this.root.addEventListener('input', this.inputHandler)
    this.root.addEventListener('change', this.changeHandler)
    this.root.addEventListener('submit', this.submitHandler)
    document.addEventListener('visibilitychange', this.visibilityHandler)

    if (this.state.fixtureMode) {
      this.render()
      return
    }
    // The inbox is the MVP's foreground discovery mechanism. Keep the
    // interval aligned with the backend workflow contract while still
    // pausing all work when the app is backgrounded.
    this.schedulePoll()
    const session = this.sessions.load()
    if (!session) {
      this.render()
      return
    }
    this.state.sessionPresent = true
    this.state.salonName = session.salon.name
    this.state.connection = 'loading'
    this.state.screen = 'inbox'
    this.render()
    await this.loadInbox()
    if (this.disposed) return
    await this.restoreWorkspace()
  }

  setGlassesWriter(writer: (page: GlassesPage) => void): void {
    this.glassesWriter = writer
    this.updateGlasses()
  }

  setPageShutdownControl(shutdown: ((exitMode: number) => Promise<boolean>) | null): void {
    this.pageShutdownControl = shutdown
  }

  setGlassesAvailable(available: boolean): void {
    if (this.state.glassesAvailable === available) return
    this.state.glassesAvailable = available
    if (!available && ['starting', 'recording'].includes(this.voiceCapture.phase)) {
      void this.stopForGlassesDisconnect()
    }
    this.render()
  }

  setAudioControl(control: AudioInputControl): void {
    this.audioControl = control
  }

  enableSyntheticPreview(): void {
    if (!this.fixtures) return
    this.fixtures.startDemo()
    this.api = this.fixtures
    this.state.fixtureMode = true
    this.state.sessionPresent = false
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.state.busy = false
    this.state.busyAction = ''
    // Abort reads on teardown. Mutating requests intentionally keep running:
    // the server may already have committed them, and aborting them would make
    // their result uncertain. Their payload-bound idempotency keys stay durable.
    this.lifecycleController.abort()
    // Request microphone shutdown before any other teardown step so that an
    // exception below can never leave the G2 microphone open. The synchronous
    // part of clearVoiceWorkflow issues the close request; it is awaited last.
    const voiceShutdown = this.clearVoiceWorkflow('')
    try {
      this.root.removeEventListener('click', this.clickHandler)
      this.root.removeEventListener('input', this.inputHandler)
      this.root.removeEventListener('change', this.changeHandler)
      this.root.removeEventListener('submit', this.submitHandler)
      document.removeEventListener('visibilitychange', this.visibilityHandler)
      this.workflows.dispose()
      if (this.pollTimer !== null) window.clearTimeout(this.pollTimer)
      this.pollTimer = null
      if (this.demoCaptureTimer !== null) globalThis.clearInterval(this.demoCaptureTimer)
      this.demoCaptureTimer = null
      this.demoCaptureStartedAt = 0
      this.pollController?.abort()
      this.statusController?.abort()
      this.cancelPendingSingleClick()
      this.transcriptionController?.abort()
      this.voiceDerivedDraftIds.clear()
      this.physicalPresses.clear()
    } finally {
      try { await voiceShutdown } finally {
        this.glassesWriter = null
        this.audioControl = null
      }
    }
  }

  setGlassesStatus(status: string): void {
    if (this.state.glassesStatus === status) return
    this.state.glassesStatus = status
    this.render()
  }

  getGlassText(): string {
    return this.lastRenderedGlasses
  }

  getRuntimeMetrics() { return runtimeMetrics.snapshot() }

  private enterVoiceReady(): void {
    const item = this.state.caseData
    if (!item || item.status !== 'open' || this.state.busy) return
    this.state.focusedAction = 0
    this.state.voicePhase = 'idle'
    this.state.voiceDurationMs = 0
    this.state.voiceTranscriptionDurationMs = null
    this.state.voiceTranscript = ''
    this.state.voiceSimulation = this.state.fixtureMode
    this.state.voiceError = ''
    this.state.screen = 'voice'
    this.state.message = 'Microphone is off. Choose Start when you are ready.'
    this.render()
  }

  private async beginVoiceCapture(): Promise<void> {
    const item = this.state.caseData
    if (this.state.busy || this.state.voicePhase === 'starting' || this.state.voicePhase === 'recording' ||
        this.state.voicePhase === 'stopping' || this.state.voicePhase === 'transcribing') return
    if (!item || item.status !== 'open' || this.state.screen !== 'voice' ||
        !['idle', 'error'].includes(this.state.voicePhase)) return
    if (this.state.fixtureMode || !this.state.sessionPresent || !this.sessions.load()) {
      this.failLocal('Pair this device with a live owner session before using voice transcription.', 'session_expired')
      return
    }
    if (!this.state.glassesAvailable || !this.audioControl) {
      this.failLocal(`The ${AUDIO_INPUT_LABEL} is unavailable until the Even Hub startup page is ready and glasses are connected.`, 'microphone_unavailable')
      return
    }
    if (!this.foreground || document.visibilityState === 'hidden') {
      this.failLocal('Bring Glance to the foreground before recording.', 'microphone_unavailable')
      return
    }

    const generation = ++this.voiceGeneration
    this.state.focusedAction = 0
    this.clearError()
    this.state.voicePhase = 'starting'
    this.state.voiceDurationMs = 0
    this.state.voiceLevels = []
    this.state.voiceTranscriptionDurationMs = null
    this.state.voiceTranscript = ''
    this.state.voiceSimulation = false
    this.state.voiceError = ''
    this.state.message = `Starting the ${AUDIO_INPUT_LABEL}…`
    this.state.screen = 'voice'
    this.render()
    try {
      const opened = await this.voiceCapture.start(
        this.audioControl,
        (reason) => this.onCaptureStopRequested(reason),
        () => {
          this.state.voiceDurationMs = this.voiceCapture.durationMs
          this.state.voiceLevels = this.voiceCapture.levels
          const duration = this.root.querySelector<HTMLElement>('.voice-duration')
          if (duration) duration.textContent = this.formatDuration(this.state.voiceDurationMs)
          // Audio chunks arrive many times a second; the glasses display only needs ~4 updates a second.
          const now = Date.now()
          if (now - this.lastGlassesProgressAt >= 250) {
            this.lastGlassesProgressAt = now
            this.updateGlasses()
          }
        },
      )
      if (generation !== this.voiceGeneration) return
      if (!opened) {
        this.state.voicePhase = 'error'
        this.state.voiceError = userMessageForError('microphone_unavailable')
        this.state.message = ''
      } else {
        this.state.voicePhase = 'recording'
        this.state.voiceError = ''
        this.state.message = `${SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED ? 'Simulator host microphone' : 'G2 microphone'} active. Speak briefly, then stop to transcribe.`
      }
    } catch (error) {
      if (generation !== this.voiceGeneration) return
      const closed = await this.voiceCapture.cancel()
      if (!closed) {
        this.markMicrophoneShutdownUnconfirmed()
        this.render()
        return
      }
      this.state.voicePhase = 'error'
      this.state.voiceError = userMessageForError('microphone_unavailable')
      this.state.message = ''
    }
    this.render()
  }

  private onCaptureStopRequested(reason: CaptureStopRequest): void {
    if (reason === 'stream_interrupted' || reason === 'invalid_audio') {
      void this.stopInvalidCapture(reason)
      return
    }
    void this.stopAndTranscribe(reason)
  }

  private async stopInvalidCapture(reason: 'stream_interrupted' | 'invalid_audio'): Promise<void> {
    if (this.voiceFinish) return this.voiceFinish
    const generation = this.voiceGeneration
    this.state.voicePhase = 'stopping'
    this.state.voiceError = ''
    this.state.message = ''
    this.render()
    const work = (async () => {
      const closed = await this.voiceCapture.cancel()
      if (generation !== this.voiceGeneration) return
      if (!closed) {
        this.markMicrophoneShutdownUnconfirmed()
        this.render()
        return
      }
      this.state.voicePhase = 'error'
      this.state.voiceError = reason === 'invalid_audio'
        ? userMessageForError('invalid_audio')
        : userMessageForError('audio_stream_interrupted')
      this.state.voiceDurationMs = 0
      this.state.message = ''
      this.render()
    })()
    this.voiceFinish = work
    try { await work } finally { if (this.voiceFinish === work) this.voiceFinish = null }
  }

  private async stopAndTranscribe(reason: CaptureStopReason): Promise<void> {
    if (this.voiceFinish) return this.voiceFinish
    if (this.voiceCapture.phase !== 'recording') return
    const generation = this.voiceGeneration
    this.state.voicePhase = 'stopping'
    this.state.message = `Stopping the ${AUDIO_INPUT_LABEL}…`
    this.render()
    const work = (async () => {
      let captured: Awaited<ReturnType<G2PcmCapture['stop']>> = null
      let controller: AbortController | null = null
      let shutdownUnconfirmed = false
      let microphoneStopFailed = false
      try {
        captured = await this.voiceCapture.stop(reason)
        if (!captured || generation !== this.voiceGeneration) return
        this.state.voiceDurationMs = captured.durationMs
        if (!captured.pcm.byteLength) {
          this.state.voicePhase = 'error'
          this.state.voiceError = userMessageForError('empty_audio')
          this.state.message = ''
          return
        }
        this.state.voicePhase = 'transcribing'
        this.state.message = 'Transcribing in memory. The audio is not saved.'
        this.render()
        controller = new AbortController()
        this.transcriptionController = controller
        this.uploadingPcm = captured.pcm
        const result = await this.api.transcribeAudio(captured.pcm, controller.signal)
        if (generation !== this.voiceGeneration) return
        this.state.voiceTranscript = result.transcript
        this.state.voiceSimulation = false
        this.state.voiceTranscriptionDurationMs = result.duration_ms
        this.state.voicePhase = 'transcript_ready'
        this.state.voiceError = ''
        this.state.message = 'Transcript ready for your choice. Nothing has been sent.'
      } catch (error) {
        if (generation !== this.voiceGeneration) return
        if (error instanceof AudioCaptureError && error.code === 'microphone_stop_failed') {
          const closed = await this.voiceCapture.cancel()
          if (!closed) {
            this.markMicrophoneShutdownUnconfirmed()
            shutdownUnconfirmed = true
          } else microphoneStopFailed = true
        }
        if (this.handleLostSession(error)) return
        this.state.voiceTranscript = ''
        this.state.voiceTranscriptionDurationMs = null
        this.state.voicePhase = 'error'
        this.state.voiceError = shutdownUnconfirmed
          ? 'Even Hub did not confirm microphone shutdown. Keep Glance open and reconnect the glasses before recording again.'
          : microphoneStopFailed
          ? `The ${AUDIO_INPUT_LABEL} did not stop on the first attempt. Audio was cleared and not sent. The input is now closed; reconnect the glasses if the issue repeats.`
          : error instanceof ApiError
          ? userMessageForError(error.code)
          : 'Transcription could not be completed. The recording was cleared; start a new recording if you want to try again.'
        this.state.errorCode = error instanceof ApiError ? error.code : null
        this.state.requestId = error instanceof ApiError ? error.requestId : null
        this.state.retryAfter = error instanceof ApiError ? error.retryAfterSeconds : null
        if (error instanceof ApiError && ['network_error', 'request_timeout', 'transcription_timeout'].includes(error.code)) {
          this.state.connection = 'offline'
        }
        this.state.message = ''
      } finally {
        captured?.pcm.fill(0)
        if (this.uploadingPcm === captured?.pcm) this.uploadingPcm = null
        if (controller && this.transcriptionController === controller) this.transcriptionController = null
        if (generation === this.voiceGeneration) this.render()
      }
    })()
    this.voiceFinish = work
    try { await work } finally { if (this.voiceFinish === work) this.voiceFinish = null }
  }



  /** Synthetic-only voice walkthrough. It never opens the microphone or calls the backend. */
  private showDemoTranscript(): void {
    if (!this.state.fixtureMode || !this.state.caseData || this.state.caseData.status !== 'open') return
    this.clearDemoCaptureTimer()
    this.state.voicePhase = 'transcript_ready'
    this.state.focusedAction = 0
    this.state.transcriptPage = 0
    this.state.voiceDurationMs = 6_400
    this.state.voiceTranscriptionDurationMs = 240
    this.state.voiceTranscript = 'Shorten it and mention walk-ins are accepted until five.'
    this.state.voiceSimulation = true
    this.state.voiceError = ''
    this.state.message = 'Simulated transcript · no microphone, ASR, backend, or customer message was used.'
    this.state.screen = 'voice'
    this.render()
  }

  /** Fixture-only recording state for deterministic display review. It never opens a microphone or calls ASR. */
  private async beginDemoRecording(): Promise<void> {
    if (!this.state.fixtureMode || !this.state.caseData || this.state.caseData.status !== 'open') return
    await this.clearVoiceWorkflow('')
    this.state.focusedAction = 0
    this.state.voicePhase = 'recording'
    this.state.voiceSimulation = true
    this.state.voiceDurationMs = 0
    this.state.voiceTranscript = ''
    this.state.message = 'Simulated capture · microphone and ASR are off.'
    this.demoCaptureStartedAt = Date.now()
    this.state.screen = 'voice'
    this.render()
    this.demoCaptureTimer = globalThis.setInterval(() => {
      if (!this.state.fixtureMode || this.state.screen !== 'voice' || this.state.voicePhase !== 'recording') {
        this.clearDemoCaptureTimer()
        return
      }
      this.state.voiceDurationMs = Math.min(40_000, Date.now() - this.demoCaptureStartedAt)
      this.render()
    }, 250)
  }

  private stopDemoRecording(): void {
    if (!this.state.fixtureMode || this.state.voicePhase !== 'recording') return
    this.state.voiceDurationMs = Math.max(1_000, Math.min(40_000, Date.now() - this.demoCaptureStartedAt))
    this.clearDemoCaptureTimer()
    this.state.voicePhase = 'transcript_ready'
    this.state.focusedAction = 0
    this.state.transcriptPage = 0
    this.state.voiceTranscriptionDurationMs = null
    this.state.voiceTranscript = 'Shorten it and mention walk-ins are accepted until five.'
    this.state.voiceSimulation = true
    this.state.voiceError = ''
    this.state.message = 'Simulated transcript · no microphone, ASR, backend, or customer message was used.'
    this.render()
  }

  private clearDemoCaptureTimer(): void {
    if (this.demoCaptureTimer !== null) globalThis.clearInterval(this.demoCaptureTimer)
    this.demoCaptureTimer = null
    this.demoCaptureStartedAt = 0
  }



  private formatDuration(milliseconds: number): string {
    const seconds = Math.floor(milliseconds / 1000)
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  }

  private async stopForBackground(): Promise<void> {
    if (this.state.screen !== 'voice' && this.voiceCapture.phase === 'idle' && !this.transcriptionController) return
    await this.clearVoiceWorkflow('Voice activity stopped because Glance moved to the background. Audio and transcript were cleared.')
    this.state.voicePhase = 'error'
    if (this.state.glassesAvailable) {
      this.state.voiceError = 'Recording stopped in the background. Return to the case and start again when ready.'
    }
    this.render()
  }

  private async stopForGlassesDisconnect(): Promise<void> {
    const closed = await this.clearVoiceWorkflow('')
    this.state.voicePhase = 'error'
    if (closed) {
      this.state.voiceError = 'The Even Hub connection was lost. Recording and transcript were cleared. Reconnect the glasses before recording again.'
    }
    this.state.message = ''
    this.render()
  }

  private async clearVoiceWorkflow(message: string): Promise<boolean> {
    ++this.voiceGeneration
    this.clearDemoCaptureTimer()
    this.transcriptionController?.abort()
    this.transcriptionController = null
    this.uploadingPcm?.fill(0)
    this.uploadingPcm = null
    this.voiceFinish = null
    this.state.voicePhase = 'idle'
    this.state.voiceDurationMs = 0
    this.state.voiceLevels = []
    this.state.voiceTranscriptionDurationMs = null
    this.state.voiceTranscript = ''
    this.state.voiceSimulation = false
    this.state.voiceError = ''
    if (message) this.state.message = message
    const closed = await this.voiceCapture.cancel()
    if (!closed) {
      this.markMicrophoneShutdownUnconfirmed()
      this.render()
    }
    return closed
  }

  private markMicrophoneShutdownUnconfirmed(): void {
    this.state.glassesAvailable = false
    this.state.glassesStatus = `${AUDIO_INPUT_LABEL} shutdown was not confirmed. Keep Glance open and reconnect the glasses before recording again.`
    this.state.voicePhase = 'error'
    this.state.voiceError = `Even Hub did not confirm ${AUDIO_INPUT_LABEL} shutdown. Keep Glance open and reconnect the glasses before recording again.`
  }

  async handleGlassesInput(input: GlanceInput): Promise<void> {
    if (this.disposed) return
    if (input.kind !== 'audio') this.noteActivity()
    if (input.kind === 'foreground_exit') {
      // The SDK uses this event to close its contextual menu as well as to
      // report app exits. Browser visibility is the reliable background signal.
      if (document.visibilityState === 'hidden') {
        this.foreground = false
        this.cancelPendingSingleClick()
        this.clearReplyTimer()
        await this.stopForBackground()
      }
      return
    }
    if (input.kind === 'foreground_enter') {
      this.foreground = true
      await this.onForegroundResume()
      return
    }
    if (input.kind === 'audio') {
      if (this.foreground && document.visibilityState !== 'hidden') {
        const result = this.voiceCapture.receive(input.source, input.pcm)
        if (!result.ignored && result.acceptedBytes === 0 && input.pcm?.byteLength) {
          this.state.voiceError = 'The audio chunk was invalid. Recording stopped; please try again.'
        }
      }
      return
    }
    if (input.kind === 'system_exit' || input.kind === 'abnormal_exit') {
      this.cancelPendingSingleClick()
      await this.clearVoiceWorkflow('')
      return
    }
    if (input.kind === 'menu') {
      this.cancelPendingSingleClick()
      if (input.itemId !== null) await this.activateGlassMenuItem(input.itemId)
      return
    }
    if (input.kind === 'long_press' || input.kind === 'long_press_release') {
      // The OS owns long-press contextual-menu navigation. Never bind a
      // safety-critical action to an unverified sustained-press gesture.
      this.cancelPendingSingleClick()
      return
    }
    if (input.source !== null && input.source !== RING_EVENT_SOURCE &&
        input.source !== EventSourceType.TOUCH_EVENT_FROM_GLASSES_R &&
        input.source !== EventSourceType.TOUCH_EVENT_FROM_GLASSES_L) return
    if (!this.physicalPresses.accept(input)) return
    if (input.kind === 'scroll_up' || input.kind === 'scroll_down') this.cancelPendingSingleClick()

    if (this.state.screen === 'inbox' && 'selectedIndex' in input && input.selectedIndex !== undefined) {
      const count = this.state.inbox?.items.length ?? 0
      if (count > 0 && Number.isInteger(input.selectedIndex) && input.selectedIndex >= 0 && input.selectedIndex < count) {
        this.state.selectedIndex = input.selectedIndex
      }
    } else if (this.state.screen === 'inbox' && 'selectedItemName' in input && input.selectedItemName) {
      const items = this.state.inbox?.items ?? []
      const index = items.findIndex((item) => input.selectedItemName?.startsWith(item.customer_label))
      if (index >= 0) this.state.selectedIndex = index
    }

    // Choice-list selection is authoritative input too. Keep the app state in
    // sync with the native highlight, especially for resolve reasons and the
    // final approval choice. The resolve screen's command is menu-only below:
    // a generic double-click must never resolve a case by inheriting index 0.
    const listIndex = 'selectedIndex' in input ? input.selectedIndex : undefined
    if (this.state.screen === 'resolve') {
      if (Number.isInteger(listIndex) && (listIndex as number) >= 0 && (listIndex as number) < REASONS.length) {
        this.state.resolveReason = REASONS[listIndex as number].value
        this.render()
        if (input.kind === 'click' || input.kind === 'double_click' || input.kind === 'scroll_up' || input.kind === 'scroll_down') return
      }
      if (input.kind === 'click' || input.kind === 'double_click') return
    } else if (this.state.screen === 'approval' && this.state.approvalStage === 'confirm' && Number.isInteger(listIndex)) {
      const count = this.glassActionCount()
      if ((listIndex as number) >= 0 && (listIndex as number) < count) {
        this.state.focusedAction = listIndex as number
        this.render()
        if (input.kind === 'click' || input.kind === 'scroll_up' || input.kind === 'scroll_down') return
      }
    }

    if (input.kind === 'scroll_up' || input.kind === 'scroll_down') {
      const delta = input.kind === 'scroll_down' ? 1 : -1
      if (this.state.screen === 'inbox') {
        const count = this.state.inbox?.items.length ?? 0
        if (count && (!('selectedIndex' in input) || input.selectedIndex === undefined)) {
          this.state.selectedIndex = (this.state.selectedIndex + delta + count) % count
        }
      } else if (this.state.screen === 'case' && this.state.caseData) {
        const context = this.state.caseData.context
        const pageCount = Math.ceil(context.length / CONTEXT_PAGE_SIZE)
        const lastPage = Math.max(0, pageCount - 1)
        const currentPage = Math.min(lastPage, Math.max(0, Math.floor(this.state.messagePage) || 0))
        const chronologicalPage = pageCount > 0 ? pageCount - 1 - currentPage : 0
        const currentMessage = messagePage(context, chronologicalPage, CONTEXT_PAGE_SIZE)[0]
        const messageText = currentMessage
          ? currentMessage.actor === 'customer' ? currentMessage.text
            : `(${currentMessage.actor === 'assistant' ? 'RemboAI' : 'Owner'}) ${currentMessage.text}`
          : ''
        const textPages = paginateGlassesDisplayText(messageText)
        const lastTextPage = Math.max(0, textPages.length - 1)
        const currentTextPage = Math.min(lastTextPage, Math.max(0, Math.floor(this.state.messageTextPage ?? 0)))
        if (input.kind === 'scroll_up') {
          if (currentTextPage < lastTextPage) this.state.messageTextPage = currentTextPage + 1
          else if (currentPage < lastPage) {
            this.state.messagePage = currentPage + 1
            this.state.messageTextPage = 0
          }
        } else if (currentTextPage > 0) {
          this.state.messageTextPage = currentTextPage - 1
        } else if (currentPage > 0) {
          this.state.messagePage = currentPage - 1
          this.state.messageTextPage = 0
        }
      } else if (this.state.screen === 'draft') {
        const pages = paginateGlassesDisplayText(this.state.editorText || this.state.draft?.text || '', BODY_LINES)
        const delta = input.kind === 'scroll_down' ? 1 : -1
        this.state.draftPage = Math.min(pages.length - 1, Math.max(0, this.state.draftPage + delta))
      } else if (this.state.screen === 'voice' && this.state.voicePhase === 'transcript_ready') {
        const pages = paginateGlassesDisplayText(this.state.voiceTranscript, BODY_LINES)
        const delta = input.kind === 'scroll_down' ? 1 : -1
        this.state.transcriptPage = Math.min(pages.length - 1, Math.max(0, this.state.transcriptPage + delta))
      } else if (this.state.screen === 'approval') {
        if (this.state.approvalStage === 'review') {
          if (input.kind === 'scroll_up') {
            this.state.approvalPage = Math.max(0, this.state.approvalPage - 1)
          } else {
            this.advanceApprovalReview()
          }
        } else if (input.kind === 'scroll_up') {
          const pages = paginateGlassesApprovalText(this.state.approvalText)
          this.state.approvalStage = 'review'
          this.state.approvalPage = pages.length - 1
        }
      } else if (this.state.screen === 'resolve') {
        const current = Math.max(0, REASONS.findIndex((reason) => reason.value === this.state.resolveReason))
        const delta = input.kind === 'scroll_down' ? 1 : -1
        this.state.resolveReason = REASONS[(current + delta + REASONS.length) % REASONS.length].value
      } else {
        this.state.focusedAction = this.nextActionIndex(delta)
      }
      this.render()
      return
    }
    if (input.kind === 'click') {
      // Some hosts (including Simulator 0.9.5) report the first tap of a
      // double-click as a separate click. Defer single-click navigation so
      // the following double-click can cancel it and activate exactly once.
      this.scheduleSingleClick(this.state.screen)
      return
    }
    if (input.kind === 'double_click') {
      this.cancelPendingSingleClick()
      await this.activateGlassAction()
    }
  }

  private scheduleSingleClick(screen: GlanceScreen): void {
    this.cancelPendingSingleClick()
    this.pendingSingleClickTimer = setTimeout(() => {
      this.pendingSingleClickTimer = null
      if (this.state.screen !== screen) return
      if (screen === 'inbox') {
        void this.openSelectedInboxCase()
        return
      }
      if (screen === 'approval' && this.state.approvalStage === 'review') {
        this.state.message = 'Read each reply page in order. Scroll down to continue.'
        this.render()
        return
      }
      this.state.focusedAction = this.nextActionIndex(1)
      this.render()
    }, SINGLE_CLICK_SETTLE_MS)
  }

  private cancelPendingSingleClick(): void {
    if (this.pendingSingleClickTimer !== null) clearTimeout(this.pendingSingleClickTimer)
    this.pendingSingleClickTimer = null
  }

  private async handleSubmit(event: Event): Promise<void> {
    const form = (event.target as HTMLElement | null)?.closest<HTMLFormElement>('form[data-form]')
    if (!form) return
    event.preventDefault()
    this.noteActivity()
    const formName = form.dataset.form
    if (formName === 'pair') await this.pair()
    if (formName === 'manual-draft') await this.createManualDraft()
    if (formName === 'revise') await this.reviseDraft()
    if (formName === 'resolve') await this.resolveCase()
  }

  private async handleClick(event: Event): Promise<void> {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')
    if (!target || target.hasAttribute('disabled')) return
    const action = target.dataset.action
    if (!action) return
    this.noteActivity()
    this.clearError()

    if (action === 'start-demo') return this.startDemo()
    if (action === 'simulate-voice') return this.showDemoTranscript()
    if (action === 'start-demo-recording') {
      if (this.state.screen === 'case') return this.enterVoiceReady()
      return this.beginDemoRecording()
    }
    if (action === 'pair') return this.pair()
    if (action === 'refresh-inbox') return this.loadInbox()
    if (action === 'show-schedule' || action === 'refresh-schedule') return this.loadSchedule(0)
    if (action === 'schedule-next') {
      const next = this.state.schedule?.next_offset
      if (next !== null && next !== undefined) return this.loadSchedule(next)
      return
    }
    if (action === 'schedule-previous') return this.loadSchedule(Math.max(0, this.state.scheduleOffset - 20))
    if (action === 'open-case') return this.openCase(target.dataset.caseId ?? '')
    if (action === 'open-selected') {
      const item = this.state.inbox?.items[this.state.selectedIndex]
      if (item) return this.openCase(item.case_id)
    }
    if (action === 'refresh-case') { await this.refreshCase(true); return }
    if (action === 'open-voice-ready') return this.enterVoiceReady()
    if (action === 'start-voice') {
      if (this.state.screen === 'case') return this.enterVoiceReady()
      return this.beginVoiceCapture()
    }
    if (action === 'stop-voice') return this.state.fixtureMode ? this.stopDemoRecording() : this.stopAndTranscribe('owner')
    if (action === 'cancel-voice') {
      await this.clearVoiceWorkflow('Voice recording cancelled. Audio was cleared from memory.')
      this.state.screen = 'case'
      this.render()
      return
    }
    if (action === 'use-transcript-reply') return this.useVoiceTranscriptAsReply()
    if (action === 'use-transcript-instruction') return this.useVoiceTranscriptAsInstruction()
    if (action === 'voice-back-case') {
      await this.clearVoiceWorkflow('Voice transcript cleared.')
      this.state.screen = 'case'
      this.render()
      return
    }
    if (action === 'generate-draft') return this.generateDraft()
    if (action === 'write-manually') return this.beginManualDraft()
    if (action === 'save-manual') return this.createManualDraft()
    if (action === 'save-owner-copy') return this.createManualDraft(this.state.editorText, Boolean(this.state.draft && this.voiceDerivedDraftIds.has(this.state.draft.draft_id)))
    if (action === 'revise') return this.reviseDraft()
    if (action === 'open-approval') return this.openApproval()
    if (action === 'g2-safe-copy') return this.createDisplaySafeCopy()
    if (action === 'approve') return this.approveExactText()
    if (action === 'cancel-approval') {
      this.state.screen = 'draft'
      this.state.reviewedExactText = false
      this.render()
      return
    }
    if (action === 'recover-reply') return this.recoverReply()
    if (action === 'check-status') return this.checkReplyStatus()
    if (action === 'open-latest-reply') return this.openLatestReply()
    if (action === 'resolve') {
      const fresh = await this.refreshCase()
      if (!fresh) return
      this.enterResolveScreen()
      return
    }
    if (action === 'cancel-resolve') {
      this.cancelResolve()
      return
    }
    if (action === 'back-case') {
      this.state.screen = 'case'
      this.render()
      return
    }
    if (action === 'back-inbox') {
      this.returnToInbox()
      return
    }
    if (action === 'back-draft') {
      this.state.screen = 'draft'
      this.render()
      return
    }
    if (action === 'page-back') {
      const pages = Math.max(1, Math.ceil((this.state.caseData?.context.length ?? 0) / CONTEXT_PAGE_SIZE))
      this.state.messagePage = Math.min(pages - 1, Math.max(0, this.state.messagePage + 1))
      this.render()
      return
    }
    if (action === 'page-next') {
      this.state.messagePage = Math.max(0, this.state.messagePage - 1)
      this.render()
      return
    }
    if (action === 'revoke') return this.revokeCurrentDevice()
    if (action === 'forget-device') return this.forgetDeviceLocally()
    if (action === 'leave-demo') {
      return this.stopDemo()
    }
    if (action === 'retry-write') return this.retryUncertainAction()
  }

  private handleInput(event: Event): void {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
    if (!target?.dataset.field) return
    const field = target.dataset.field
    if (field === 'code') {
      const start = target.selectionStart
      const normalized = normalizePairingCode(target.value).slice(0, 12)
      target.value = normalized
      this.state.code = normalized
      if (start !== null && document.activeElement === target) target.setSelectionRange(normalized.length, normalized.length)
      return
    }
    if (field === 'editorText') {
      this.state.editorText = target.value
      this.state.reviewedExactText = false
      const counter = target.closest('label')?.querySelector('.counter')
      if (counter) counter.textContent = `${[...target.value].length}/${target.maxLength}`
      return
    }
    if (field === 'approvalText') {
      this.state.approvalText = target.value
      this.resetApprovalReview()
      const counter = target.closest('label')?.querySelector('.counter')
      if (counter) counter.textContent = `${[...target.value].length}/${target.maxLength}`
      const check = this.root.querySelector<HTMLInputElement>('[data-field="reviewedExactText"]')
      if (check) check.checked = false
      return
    }
    if (field === 'revisionInstruction') {
      this.state.revisionInstruction = target.value
      const counter = target.closest('label')?.querySelector('.counter')
      if (counter) counter.textContent = `${[...target.value].length}/${target.maxLength}`
    }
    if (field === 'resolveNote') this.state.resolveNote = target.value
  }

  private handleChange(event: Event): void {
    const target = event.target as HTMLInputElement | HTMLSelectElement | null
    if (!target?.dataset.field) return
    if (target.dataset.field === 'reviewedExactText' || target.dataset.field === 'acknowledgedUnknown') {
      if (target instanceof HTMLInputElement && target.dataset.field === 'reviewedExactText') this.state.reviewedExactText = target.checked
      if (target instanceof HTMLInputElement && target.dataset.field === 'acknowledgedUnknown') this.state.acknowledgedUnknown = target.checked
      this.render()
    }
    if (target.dataset.field === 'resolveReason') {
      this.state.resolveReason = target.value as ResolveReason
      this.render()
    }
  }

  private async pair(): Promise<void> {
    if (this.state.busy) return
    const code = normalizePairingCode(this.state.code)
    if (!isValidPairingCode(code)) {
      this.failLocal('Enter the complete 12-character code from the Telegram owner chat.', 'invalid_pairing_code')
      return
    }
    try {
      this.sessions.assertCanPersist()
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Session storage is unavailable.', 'storage_unavailable')
      return
    }
    await this.withBusy('pair', async () => {
      const session = await this.liveApi.exchangePairing(code, DEVICE_LABEL)
      // Preserve a confirmed pairing result across pagehide; no later UI state
      // is touched when the controller has already been disposed.
      this.sessions.save(session)
      if (this.disposed) return
      this.state.code = ''
      this.state.fixtureMode = false
      this.state.sessionPresent = true
      this.state.salonName = session.salon.name
      this.state.screen = 'inbox'
      this.state.message = 'This device is paired. Session expires ' + dateTime(session.expires_at) + '.'
      this.state.connection = 'loading'
      await this.loadInbox()
      await this.restoreWorkspace()
    })
  }

  private async startDemo(): Promise<void> {
    if (!DEMO_FIXTURES_ENABLED || !this.fixtures) return
    await this.clearVoiceWorkflow('')
    this.sessions.clear()
    this.fixtures.startDemo()
    this.api = this.fixtures
    this.state.fixtureMode = true
    this.state.sessionPresent = false
    this.state.salonName = 'Safi Salon · synthetic'
    this.state.connection = 'loading'
    this.state.screen = 'inbox'
    this.state.message = 'Development fixtures only. No backend was contacted and no message can be sent.'
    this.state.error = ''
    this.state.inbox = null
    this.state.schedule = null
    this.state.scheduleOffset = 0
    this.state.caseData = null
    this.state.draft = null
    this.state.reply = null
    this.state.replyId = null
    await this.loadInbox()
  }

  private async stopDemo(): Promise<void> {
    await this.clearVoiceWorkflow('')
    this.api = this.liveApi
    this.state.fixtureMode = false
    this.state.sessionPresent = false
    this.state.salonName = ''
    this.state.inbox = null
    this.state.schedule = null
    this.state.scheduleOffset = 0
    this.state.caseData = null
    this.state.draft = null
    this.state.reply = null
    this.state.replyId = null
    this.state.screen = 'pair'
    this.state.connection = 'loading'
    this.state.message = 'Development fixtures closed. Pair through Telegram to use the live backend.'
    this.render()
  }

  private async loadInbox(polling = false): Promise<void> {
    this.pollController?.abort()
    const controller = new AbortController()
    this.pollController = controller
    if (!this.state.inbox) this.state.connection = 'loading'
    this.render()
    try {
      const inbox = await this.api.getInbox(controller.signal, polling)
      if (controller.signal.aborted) return
      const hadInbox = Boolean(this.state.inbox)
      const previousSignature = inboxSignature(this.state.inbox)
      const previousCaseIds = new Set(this.state.inbox?.items.map((item) => item.case_id) ?? [])
      const previousSelectedId = this.state.inbox?.items[this.state.selectedIndex]?.case_id
      const eligibleItems = sortInboxOldestFirst(inbox.items.filter((item) => item.status === 'open'))
      const hasNewVisibleCase = eligibleItems.some((item) => !previousCaseIds.has(item.case_id))
      inbox.items = eligibleItems.slice(0, 20)
      this.pollOutcome = previousSignature === inboxSignature(inbox) ? 'unchanged' : 'changed'
      this.state.inbox = inbox
      this.state.inboxStale = false
      this.state.newCaseAvailable = this.state.newCaseAvailable || (hadInbox && hasNewVisibleCase)
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      const stillSelectedIndex = previousSelectedId
        ? inbox.items.findIndex((item) => item.case_id === previousSelectedId)
        : -1
      this.state.selectedIndex = stillSelectedIndex >= 0
        ? stillSelectedIndex
        : hadInbox
          ? Math.min(this.state.selectedIndex, Math.max(0, inbox.items.length - 1))
          : prioritizedCaseIndex(inbox.items)
      this.state.error = ''
      this.state.message = this.state.fixtureMode
        ? 'Synthetic records · local demo only · no customer message is sent.'
        : ''
    } catch (error) {
      if (controller.signal.aborted) return
      this.pollOutcome = 'error'
      this.state.connection = 'offline'
      this.state.inboxStale = Boolean(this.state.inbox)
      this.captureError(error)
      if (this.handleLostSession(error)) return
    } finally {
      if (this.pollController === controller) this.pollController = null
      this.render()
    }
  }

  private async onVisibilityChange(): Promise<void> {
    this.foreground = document.visibilityState === 'visible'
    if (this.foreground) await this.onForegroundResume()
    else {
      this.cancelPendingSingleClick()
      this.workflows.pauseReplyPolling()
      this.pollController?.abort()
      this.statusController?.abort()
      if (this.state.screen === 'approval') this.resetApprovalReview()
      await this.stopForBackground()
    }
  }

  private async onForegroundResume(): Promise<void> {
    if (!this.foreground || document.visibilityState === 'hidden' || this.foregroundRefreshInProgress) return
    this.foregroundRefreshInProgress = true
    this.noteActivity()
    try {
    const session = this.state.fixtureMode ? null : this.sessions.load()
    if (!this.state.fixtureMode && !session && this.state.sessionPresent) {
      this.expireLocalSession()
      return
    }
    this.restorePendingVoiceIntent()
    if (this.state.screen === 'inbox') await this.loadInbox()
    else if (this.state.screen === 'schedule') await this.loadSchedule(this.state.scheduleOffset)
    else if (this.state.caseData && ['case', 'voice', 'draft', 'approval', 'resolve', 'status'].includes(this.state.screen)) {
      await this.refreshCaseStatus()
      if (this.state.screen === 'status' && this.state.replyId) await this.fetchReply(this.state.replyId, true, true)
    }
    } finally {
      this.foregroundRefreshInProgress = false
    }
  }


  private expireLocalSession(): void {
    this.sessions.clear()
    void this.clearVoiceWorkflow('')
    this.voiceDerivedDraftIds.clear()
    this.state.sessionPresent = false
    this.state.screen = 'pair'
    this.state.salonName = ''
    this.state.message = 'Session expired. Pair this device again through Telegram.'
    this.state.inbox = null
    this.state.schedule = null
    this.state.scheduleOffset = 0
    this.state.caseData = null
    this.state.draft = null
    this.state.editorText = ''
    this.state.reply = null
    this.state.replyId = null
    this.render()
  }

  /**
   * Adaptive foreground polling: 5s while things change, 15s then 30s while nothing does, exponential
   * back-off (and Retry-After) on errors, with jitter. Any owner input snaps it back to 5s.
   */
  private schedulePoll(): void {
    if (this.disposed) return
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer)
    const delay = nextPollDelay({
      idleStreak: this.pollIdleStreak,
      errorStreak: this.pollErrorStreak,
      retryAfterSeconds: this.pollErrorStreak > 0 ? this.state.retryAfter : null,
      maxIdleMs: this.state.screen === 'inbox' ? 30_000 : 15_000,
    })
    this.pollTimer = window.setTimeout(() => void this.runScheduledPoll(), delay)
  }

  private async runScheduledPoll(): Promise<void> {
    this.pollTimer = null
    this.pollOutcome = 'skipped'
    try {
      await this.pollVisibleState()
    } catch {
      this.pollOutcome = 'error'
    } finally {
      // pollVisibleState updates this field asynchronously; read it as the wider type.
      const outcome = this.pollOutcome as PollOutcome
      if (outcome === 'changed') { this.pollIdleStreak = 0; this.pollErrorStreak = 0 }
      else if (outcome === 'error') this.pollErrorStreak += 1
      else {
        this.pollErrorStreak = 0
        if (outcome === 'unchanged') this.pollIdleStreak += 1
      }
      this.schedulePoll()
    }
  }

  /** Owner activity ends any slow-poll phase. Only reschedule when slowed, so taps cannot starve polling. */
  private noteActivity(): void {
    const wasSlowed = this.pollIdleStreak >= 5
    this.pollIdleStreak = 0
    if (wasSlowed && this.pollTimer !== null && !this.disposed) {
      window.clearTimeout(this.pollTimer)
      this.pollTimer = window.setTimeout(() => void this.runScheduledPoll(), POLL_BASE_MS)
    }
  }

  private async pollVisibleState(): Promise<void> {
    if (!this.foreground || document.visibilityState !== 'visible' || this.state.busy || this.pollInProgress || this.pollController) return
    this.pollInProgress = true
    try {
    if (!this.state.fixtureMode && this.state.sessionPresent && !this.sessions.load()) {
      this.expireLocalSession()
      return
    }
    if (this.state.screen === 'inbox' && this.state.sessionPresent || this.state.screen === 'inbox' && this.state.fixtureMode) {
      await this.loadInbox(true)
    } else if (['case', 'voice', 'draft', 'approval', 'resolve', 'status'].includes(this.state.screen) && this.state.caseData) {
      await this.refreshCaseStatus()
    }
    } finally {
      this.pollInProgress = false
    }
  }



  private async activateGlassAction(): Promise<void> {
    const actionCount = this.glassActionCount()
    const selected = Number.isInteger(this.state.focusedAction)
      ? Math.min(actionCount - 1, Math.max(0, this.state.focusedAction))
      : 0
    this.state.focusedAction = selected
    switch (this.state.screen) {
      // Inbox is the root page: single click opens the native selection and
      // double click must always invoke the Even Hub system exit confirmation.
      case 'inbox':
        if (this.pageShutdownControl) {
          try {
            await this.pageShutdownControl(1)
          } catch (error) {
            this.captureError(error)
          }
        }
        return
      case 'schedule': {
        const hasPrevious = this.state.scheduleOffset > 0
        const hasNext = Boolean(this.state.schedule?.has_more)
        if (hasPrevious && selected === 0) return this.loadSchedule(this.state.scheduleOffset - 20)
        const nextIndex = hasPrevious ? 1 : 0
        if (hasNext && selected === nextIndex) {
          const next = this.state.schedule?.next_offset
          if (next !== null && next !== undefined) return this.loadSchedule(next)
        }
        this.returnToInbox()
        return
      }
      case 'case':
        if (this.state.caseData?.status === 'resolved') {
          if (selected === 0 && this.state.caseData.latest_reply) return this.openLatestReply()
          if (selected === 1 || !this.state.caseData.latest_reply) { this.returnToInbox(); return }
          return
        }
        if (selected === 0) return this.generateDraft()
        if (selected === 1) return this.enterVoiceReady()
        if (selected === 2) return this.openLatestReply()
        if (selected === 3) { const fresh = await this.refreshCase(); if (fresh) this.enterResolveScreen(); return }
        if (selected === 4) { this.returnToInbox(); return }
        break
      case 'voice':
        if (this.state.voicePhase === 'recording') {
          if (selected === 0) return this.state.voiceSimulation ? this.stopDemoRecording() : this.stopAndTranscribe('owner')
          if (selected === 1) {
            await this.clearVoiceWorkflow('Voice recording cancelled. Audio was cleared from memory.')
            this.state.screen = 'case'
            this.render()
          }
        } else if (this.state.voicePhase === 'transcript_ready') {
          if (selected === 0) return this.useVoiceTranscriptAsReply()
          if (selected === 1) return this.useVoiceTranscriptAsInstruction()
          if (selected === 2) {
            await this.clearVoiceWorkflow('Transcript discarded. It was not saved or sent.')
            this.state.screen = 'case'
            this.render()
          }
        } else if (this.state.voicePhase === 'error' || this.state.voicePhase === 'idle') {
          if (selected === 0) return this.state.fixtureMode ? this.beginDemoRecording() : this.beginVoiceCapture()
          if (selected === 1) {
            await this.clearVoiceWorkflow('Voice workflow closed.')
            this.state.screen = 'case'
            this.render()
          }
        }
        break
      case 'draft':
        if (selected === 0) return this.openApproval()
        if (selected === 1) return this.enterVoiceReady()
        if (selected === 2) { this.state.screen = 'case'; this.render(); return }
        if (selected === 3) return this.createDisplaySafeCopy()
        break
      case 'approval':
        if (this.state.approvalStage === 'review') {
          this.state.message = 'Read the complete text in order. Swipe down to advance; approval is a separate step.'
          this.render()
          return
        }
        if (hasUncertainApproval(this.state)) {
          if (selected === 0) return this.recoverReply()
          if (selected === 1) return this.retryUncertainAction()
          this.returnToDraft()
          return
        }
        if (this.canApproveFromGlasses() && selected === 0) {
          this.state.reviewedExactText = true
          return this.approveExactText()
        }
        this.returnToDraft()
        break
      case 'status':
        if (selected === 0) return this.checkReplyStatus()
        if (selected === 1) { this.enterResolveScreen(); return }
        if (selected === 2) { this.state.screen = 'case'; this.render(); return }
        break
      case 'resolve':
        // Resolution is activated only by selecting the explicitly labelled
        // native-menu action. A generic double-click on the reason list is not
        // confirmation, even when the first row happens to be highlighted.
        return
      case 'pair': return
    }
  }

  private nextActionIndex(delta: number): number {
    const count = this.glassActionCount()
    const current = Number.isInteger(this.state.focusedAction)
      ? Math.min(count - 1, Math.max(0, this.state.focusedAction))
      : 0
    return (current + delta + count) % count
  }

  private glassActionCount(): number {
    switch (this.state.screen) {
      case 'case': return this.state.caseData?.status === 'resolved' ? (this.state.caseData.latest_reply ? 2 : 1) : 5
      case 'voice': return this.state.voicePhase === 'transcript_ready' ? 3 : 2
      case 'draft': return needsGlassesReviewCopy(this.state.editorText || this.state.draft?.text || '') ? 4 : 3
      case 'approval': return this.state.approvalStage === 'review' ? 1 : hasUncertainApproval(this.state)
        ? 3 : 2
      case 'status': return 3
      case 'resolve': return 2
      case 'schedule': return 1 + (this.state.scheduleOffset > 0 ? 1 : 0) + (this.state.schedule?.has_more ? 1 : 0)
      default: return 1
    }
  }




  private returnToInbox(): void {
    this.state.screen = 'inbox'
    this.state.caseData = null
    this.state.draft = null
    this.state.editorText = ''
    this.state.reply = null
    this.state.replyId = null
    this.workspace.clear()
    this.render()
    void this.loadInbox()
  }

  private returnToDraft(): void {
    this.state.screen = 'draft'
    this.state.reviewedExactText = false
    this.state.approvalStage = 'review'
    this.render()
  }

  private cancelResolve(): void {
    this.state.acknowledgedUnknown = false
    this.state.screen = 'case'
    this.render()
  }

  private async activateGlassMenuItem(itemId: number): Promise<void> {
    if (itemId === G2_MENU.caseRefresh && this.state.screen === 'case') {
      await this.refreshCase(true)
      return
    }
    if (itemId === G2_MENU.scheduleToday && this.state.screen === 'inbox') return this.loadSchedule(0)
    if (itemId === G2_MENU.schedulePrevious && this.state.screen === 'schedule') {
      return this.loadSchedule(Math.max(0, this.state.scheduleOffset - 20))
    }
    if (itemId === G2_MENU.scheduleNext && this.state.screen === 'schedule') {
      const next = this.state.schedule?.next_offset
      if (next !== null && next !== undefined) return this.loadSchedule(next)
      return
    }
    if (itemId === G2_MENU.scheduleInbox && this.state.screen === 'schedule') return this.returnToInbox()
    if (itemId === G2_MENU.inboxOpen) {
      if (this.state.inbox?.items.length) await this.openSelectedInboxCase()
      else await this.loadInbox()
      return
    }
    if (itemId === G2_MENU.aiDraft && this.state.screen === 'case') return this.generateDraft()
    if (itemId === G2_MENU.voiceReply && this.state.screen === 'case') return this.enterVoiceReady()
    if (itemId === G2_MENU.replyStatus && ['case', 'draft'].includes(this.state.screen)) return this.openLatestReply()
    if (itemId === G2_MENU.resolve || itemId === G2_MENU.statusResolve) {
      const fresh = await this.refreshCase()
      if (fresh) this.enterResolveScreen()
      return
    }
    if (itemId === G2_MENU.inbox || itemId === G2_MENU.draftCase || itemId === G2_MENU.statusCase) {
      if (this.state.screen === 'case') this.returnToInbox()
      else { this.state.screen = 'case'; this.render() }
      return
    }
    if (itemId === G2_MENU.draftReview && this.state.screen === 'draft') return this.openApproval()
    if (itemId === G2_MENU.draftVoice && this.state.screen === 'draft') return this.enterVoiceReady()
    if (itemId === G2_MENU.draftSafeCopy && this.state.screen === 'draft') return this.createDisplaySafeCopy()
    if (itemId === G2_MENU.voiceStart && this.state.screen === 'voice') {
      if (this.state.voicePhase === 'error') { this.state.voicePhase = 'idle'; this.state.focusedAction = 0 }
      return this.state.voiceSimulation ? this.beginDemoRecording() : this.beginVoiceCapture()
    }
    if (itemId === G2_MENU.voiceStop && this.state.screen === 'voice') {
      return this.state.voiceSimulation ? this.stopDemoRecording() : this.stopAndTranscribe('owner')
    }
    if (itemId === G2_MENU.voiceCancel && this.state.screen === 'voice') {
      await this.clearVoiceWorkflow('Voice activity cancelled. Audio and unselected transcript were cleared.')
      this.state.screen = 'case'
      this.render()
      return
    }
    if (itemId === G2_MENU.transcriptReply && this.state.screen === 'voice') return this.useVoiceTranscriptAsReply()
    if (itemId === G2_MENU.transcriptInstruction && this.state.screen === 'voice') return this.useVoiceTranscriptAsInstruction()
    if (itemId === G2_MENU.approvalPrevious && this.state.screen === 'approval') {
      this.state.approvalPage = Math.max(0, this.state.approvalPage - 1)
      this.state.approvalStage = 'review'
      this.render()
      return
    }
    if (itemId === G2_MENU.approvalNext && this.state.screen === 'approval') {
      this.advanceApprovalReview()
      this.render()
      return
    }
    if (itemId === G2_MENU.approvalConfirm && this.canApproveFromGlasses()) {
      this.state.reviewedExactText = true
      return this.approveExactText()
    }
    if (itemId === G2_MENU.approvalStatus && this.state.screen === 'approval' && hasUncertainApproval(this.state)) return this.recoverReply()
    if (itemId === G2_MENU.approvalRetry && this.state.screen === 'approval' && hasUncertainApproval(this.state)) return this.retryUncertainAction()
    if (itemId === G2_MENU.approvalCancel && this.state.screen === 'approval') return this.returnToDraft()
    if (itemId === G2_MENU.statusCheck && this.state.screen === 'status') return this.checkReplyStatus()
    if (this.state.screen === 'resolve' && itemId === G2_MENU.reasonHandled) this.state.resolveReason = 'handled_in_person'
    else if (this.state.screen === 'resolve' && itemId === G2_MENU.reasonUpdated) this.state.resolveReason = 'customer_updated'
    else if (this.state.screen === 'resolve' && itemId === G2_MENU.reasonNoAction) this.state.resolveReason = 'no_action_needed'
    else if (this.state.screen === 'resolve' && itemId === G2_MENU.reasonOther) this.state.resolveReason = 'other'
    else if (itemId === G2_MENU.resolveAcknowledge && this.state.screen === 'resolve') {
      this.state.acknowledgedUnknown = true
      this.state.focusedAction = 0
      this.state.message = 'Uncertainty acknowledged. Confirm resolution in a separate action.'
    } else if (itemId === G2_MENU.resolveConfirm && this.state.screen === 'resolve') return this.resolveCase()
    else if (itemId === G2_MENU.resolveCancel && this.state.screen === 'resolve') return this.cancelResolve()
    else return
    this.render()
  }

  private render(): void {
    if (this.disposed) return
    const previousScreen = this.renderedScreen
    this.renderedScreen = this.state.screen
    if (previousScreen === 'voice' && this.state.screen !== 'voice') void this.clearVoiceWorkflow('')
    this.root.innerHTML = renderPhoneUI(this.state, {
      demoFixturesEnabled: DEMO_FIXTURES_ENABLED,
      resolveReasons: REASONS,
      canRetrySameAction: () => this.canRetrySameAction(),
      uncertainNote: (scope, voiceDerived) => this.uncertainNote(scope, voiceDerived),
    })
    this.persistWorkspace()
    this.updateGlasses()
  }



  // Keep app-facing entry points stable while the workflow implementation lives separately.
  private useVoiceTranscriptAsReply(): Promise<void> { return this.workflows.useVoiceTranscriptAsReply() }
  private useVoiceTranscriptAsInstruction(): Promise<void> { return this.workflows.useVoiceTranscriptAsInstruction() }
  private loadSchedule(offset = 0): Promise<void> { return this.workflows.loadSchedule(offset) }
  private restoreWorkspace(): Promise<void> { return this.workflows.restoreWorkspace() }
  private persistWorkspace(): void { this.workflows.persistWorkspace() }
  private openCase(caseId: string): Promise<void> { return this.workflows.openCase(caseId) }
  private openSelectedInboxCase(): Promise<void> { return this.workflows.openSelectedInboxCase() }
  private refreshCase(showFeedback = false): Promise<CaseData | null> { return this.workflows.refreshCase(showFeedback) }
  private generateDraft(): Promise<void> { return this.workflows.generateDraft() }
  private beginManualDraft(): void { this.workflows.beginManualDraft() }
  private createManualDraft(textOverride?: string, voiceDerived = false): Promise<void> { return this.workflows.createManualDraft(textOverride, voiceDerived) }
  private createDisplaySafeCopy(): Promise<void> { return this.workflows.createDisplaySafeCopy() }
  private reviseDraft(): Promise<void> { return this.workflows.reviseDraft() }
  private openApproval(): Promise<void> { return this.workflows.openApproval() }
  private approveExactText(): Promise<void> { return this.workflows.approveExactText() }
  private recoverReply(): Promise<void> { return this.workflows.recoverReply() }
  private openLatestReply(): Promise<void> { return this.workflows.openLatestReply() }
  private checkReplyStatus(): Promise<void> { return this.workflows.checkReplyStatus() }
  private fetchReply(replyId: string, schedule: boolean, polling = false): Promise<void> { return this.workflows.fetchReply(replyId, schedule, polling) }
  private resolveCase(): Promise<void> { return this.workflows.resolveCase() }
  private enterResolveScreen(): void { this.workflows.enterResolveScreen() }
  private revokeCurrentDevice(): Promise<void> { return this.workflows.revokeCurrentDevice() }
  private forgetDeviceLocally(): Promise<void> { return this.workflows.forgetDeviceLocally() }
  private retryUncertainAction(): Promise<void> { return this.workflows.retryUncertainAction() }
  private withBusy(
    action: string,
    operation: () => Promise<void>,
    options: { keepKeyOnFailure?: boolean; keyScope?: string; keyBook?: IdempotencyKeyBook } = {},
  ): Promise<void> { return this.workflows.withBusy(action, operation, options) }
  private captureError(error: unknown): void { this.workflows.captureError(error) }
  private failLocal(message: string, code: string): void { this.workflows.failLocal(message, code) }
  private clearError(): void { this.workflows.clearError() }
  private handleLostSession(error: unknown): boolean { return this.workflows.handleLostSession(error) }
  private restorePendingVoiceIntent(): void { this.workflows.restorePendingVoiceIntent() }
  private refreshCaseStatus(): Promise<void> { return this.workflows.refreshCaseStatus() }
  private clearReplyTimer(): void { this.workflows.clearReplyTimer() }
  private canApproveFromGlasses(): boolean { return this.workflows.canApproveFromGlasses() }
  private advanceApprovalReview(): void { this.workflows.advanceApprovalReview() }
  private resetApprovalReview(): void { this.workflows.resetApprovalReview() }
  private uncertainNote(scope: string, voiceDerived = false): string { return this.workflows.uncertainNote(scope, voiceDerived) }
  private canRetrySameAction(): boolean { return this.workflows.canRetrySameAction() }

  getGlassesPage(): GlassesPage {
    return buildGlassesPage(this.state)
  }

  private updateGlasses(): void {
    const page = this.getGlassesPage()
    this.lastRenderedGlasses = glassesPageText(page)
    this.glassesWriter?.(page)
  }
}
