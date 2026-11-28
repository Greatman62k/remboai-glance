import { ApiError, userMessageForError, type GlanceApi, type GlanceApiClient } from './client.ts'
import { canUseTranscriptAsInstruction, useTranscriptAsInstruction, useTranscriptAsReply } from './voice-intents.ts'
import {
  canCreateDisplaySafeCopy,
  glassesReviewCopy,
  paginateGlassesApprovalText,
} from './glasses-ui.ts'
import type { AppState } from './app-state.ts'
import type { CaseData, DraftData, ResolveRequest } from './types.ts'
import { SessionStore } from './session.ts'
import { WorkspaceStore, type WorkspaceView } from './workspace.ts'
import type { PollOutcome } from './polling.ts'
import {
  CONTEXT_PAGE_SIZE,
  IdempotencyKeyBook,
  normalizeOwnerText,
  replyPollDelay,
  shouldPollReply,
} from './workflow.ts'

export interface AppWorkflowHost {
  readonly state: AppState
  readonly api: GlanceApi
  readonly disposed: boolean
  readonly foreground: boolean
  readonly lifecycleController: AbortController
  readonly sessions: SessionStore
  readonly liveApi: GlanceApiClient
  readonly keys: IdempotencyKeyBook
  readonly voiceKeys: IdempotencyKeyBook
  readonly workspace: WorkspaceStore
  readonly voiceDerivedDraftIds: Set<string>
  pollIdleStreak: number
  pollErrorStreak: number
  pollOutcome: PollOutcome
  statusController: AbortController | null
  statusRefreshInProgress: boolean
  approvalSnapshot: string
  approvalDraftSnapshot: string
  render(): void
  clearVoiceWorkflow(message: string): Promise<boolean>
  loadInbox(polling?: boolean): Promise<void>
  stopDemo(): Promise<void>
}

function dateTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return 'Time unavailable'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/** Coordinates authenticated case, draft, approval, reply and resolution workflows. */
export class AppWorkflowController {
  private replyTimer: number | null = null
  private replyController: AbortController | null = null
  private replyControllerId: string | null = null
  private pendingReplyFetch: { replyId: string; schedule: boolean; polling: boolean } | null = null
  private writeActionInFlight = false
  private readonly host: AppWorkflowHost

  constructor(host: AppWorkflowHost) {
    this.host = host
  }

  private get state() { return this.host.state }
  private get api() { return this.host.api }
  private get disposed() { return this.host.disposed }
  private get foreground() { return this.host.foreground }
  private get lifecycleController() { return this.host.lifecycleController }
  private get sessions() { return this.host.sessions }
  private get liveApi() { return this.host.liveApi }
  private get keys() { return this.host.keys }
  private get voiceKeys() { return this.host.voiceKeys }
  private get workspace() { return this.host.workspace }
  private get voiceDerivedDraftIds() { return this.host.voiceDerivedDraftIds }
  private get pollIdleStreak() { return this.host.pollIdleStreak }
  private set pollIdleStreak(value: number) { this.host.pollIdleStreak = value }
  private get pollErrorStreak() { return this.host.pollErrorStreak }
  private set pollErrorStreak(value: number) { this.host.pollErrorStreak = value }
  private get pollOutcome() { return this.host.pollOutcome }
  private set pollOutcome(value: PollOutcome) { this.host.pollOutcome = value }
  private get statusController() { return this.host.statusController }
  private set statusController(value: AbortController | null) { this.host.statusController = value }
  private get statusRefreshInProgress() { return this.host.statusRefreshInProgress }
  private set statusRefreshInProgress(value: boolean) { this.host.statusRefreshInProgress = value }
  private get approvalSnapshot() { return this.host.approvalSnapshot }
  private set approvalSnapshot(value: string) { this.host.approvalSnapshot = value }
  private get approvalDraftSnapshot() { return this.host.approvalDraftSnapshot }
  private set approvalDraftSnapshot(value: string) { this.host.approvalDraftSnapshot = value }
  private render() { this.host.render() }
  private clearVoiceWorkflow(message: string) { return this.host.clearVoiceWorkflow(message) }
  private loadInbox(polling = false) { return this.host.loadInbox(polling) }
  private stopDemo() { return this.host.stopDemo() }

  dispose(): void {
    this.pauseReplyPolling()
  }

  pauseReplyPolling(): void {
    this.clearReplyTimer()
    this.replyController?.abort()
    this.replyController = null
    this.replyControllerId = null
    this.pendingReplyFetch = null
  }

  public useVoiceTranscriptAsReply(): Promise<void> { return this.exclusive(() => this.useVoiceTranscriptAsReplyImpl()) }

  public async useVoiceTranscriptAsReplyImpl(): Promise<void> {
    const current = this.state.caseData
    if (!current || this.state.voicePhase !== 'transcript_ready' || !this.state.voiceTranscript || this.state.busy) return
    const transcript = this.state.voiceTranscript
    try { normalizeOwnerText(transcript, 700) } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'The transcript cannot be used as a reply.', 'invalid_text')
      return
    }
    const scope = `voice-manual:${current.case_id}`
    const pending = this.voiceKeys.get(scope)
    const pendingPayload = pending?.payload as { expected_version?: unknown; text?: unknown } | undefined
    if (pending && (pendingPayload?.text !== transcript || typeof pendingPayload.expected_version !== 'number')) {
      this.failLocal('A different dictated reply has an uncertain outcome. Retry that exact action first.', 'uncertain_action')
      return
    }
    const fresh = pending ? current : await this.refreshCase()
    if (!fresh || (!pending && (fresh.status !== 'open' || fresh.version !== current.version))) {
      this.state.stale = true
      this.state.message = 'The case changed. Refresh its context before using this transcript.'
      this.render()
      return
    }
    const expectedVersion = pending ? pendingPayload!.expected_version as number : fresh.version
    let key: string
    try { key = this.voiceKeys.acquire(scope, { expected_version: expectedVersion, text: transcript }) } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the same voice action.', 'uncertain_action')
      return
    }
    await this.withBusy('voice-manual-draft', async () => {
      const draft = await useTranscriptAsReply(this.api, fresh.case_id, expectedVersion, transcript, key)
      this.voiceKeys.complete(scope)
      if (this.disposed) return
      this.voiceDerivedDraftIds.add(draft.draft_id)
      await this.clearVoiceWorkflow('')
      if (this.disposed) return
      this.acceptDraft(draft, true)
      this.state.message = 'Owner-authored draft saved. Review every exact-text page on G2 before approval.'
    }, { keepKeyOnFailure: true, keyScope: scope, keyBook: this.voiceKeys })
  }

  public useVoiceTranscriptAsInstruction(): Promise<void> { return this.exclusive(() => this.useVoiceTranscriptAsInstructionImpl()) }

  public async useVoiceTranscriptAsInstructionImpl(): Promise<void> {
    const current = this.state.caseData
    const draft = this.state.draft
    const transcript = this.state.voiceTranscript
    if (!current || this.state.busy || !transcript) return
    if (!draft) {
      this.state.message = 'Create an AI suggestion for this case before using an instruction.'
      this.render()
      return
    }
    const scope = `voice-revise:${current.case_id}:${draft.draft_id}`
    const pending = this.voiceKeys.get(scope)
    const pendingPayload = pending?.payload as { expected_version?: unknown; instruction?: unknown } | undefined
    const replay = Boolean(pending && pendingPayload?.instruction === transcript &&
      typeof pendingPayload.expected_version === 'number')
    if (!replay && !canUseTranscriptAsInstruction(current, draft, this.state.stale, this.state.editorText, transcript)) {
      this.failLocal('Use as instruction requires an unexpired, current AI draft with no unsaved edits and a transcript of 300 characters or fewer.', 'draft_unavailable')
      return
    }
    const fresh = replay ? current : await this.refreshCase()
    if (!fresh || (!replay && !canUseTranscriptAsInstruction(fresh, draft, this.state.stale, this.state.editorText, transcript))) {
      this.state.stale = true
      this.state.message = 'Refresh the case or create a current AI suggestion before using a voice instruction.'
      this.render()
      return
    }
    const expectedVersion = replay ? pendingPayload!.expected_version as number : fresh.version
    let key: string
    try { key = this.voiceKeys.acquire(scope, { expected_version: expectedVersion, instruction: transcript }) } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the same voice action.', 'uncertain_action')
      return
    }
    await this.withBusy('voice-revise', async () => {
      const next = await useTranscriptAsInstruction(this.api, fresh.case_id, draft.draft_id, expectedVersion, transcript, key)
      this.voiceKeys.complete(scope)
      if (this.disposed) return
      this.voiceDerivedDraftIds.add(next.draft_id)
      await this.clearVoiceWorkflow('')
      if (this.disposed) return
      this.acceptDraft(next, false)
      this.state.message = 'Revised AI draft saved. Review every exact-text page on G2 before approval.'
    }, { keepKeyOnFailure: true, keyScope: scope, keyBook: this.voiceKeys })
  }

  public async loadSchedule(offset = 0): Promise<void> {
    if (this.state.busy) return
    const requestedOffset = Math.max(0, Math.min(1000, Math.floor(offset)))
    await this.withBusy('schedule', async () => {
      const schedule = await this.api.getSchedule(20, requestedOffset, this.lifecycleController.signal)
      if (this.disposed) return
      this.state.schedule = schedule
      this.state.scheduleOffset = requestedOffset
      this.state.screen = 'schedule'
      this.state.focusedAction = 0
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      this.clearError()
      this.state.message = this.state.fixtureMode
        ? 'Synthetic schedule · local demo only · no customer message is sent.'
        : ''
    })
  }

  public async restoreWorkspace(): Promise<void> {
    if (this.state.fixtureMode || !this.state.sessionPresent) return
    const saved = this.workspace.load()
    if (!saved) return
    try {
      const fresh = await this.api.getCase(saved.case_id, this.lifecycleController.signal)
      if (this.disposed) return
      this.state.caseData = fresh
      this.state.messagePage = 0
      this.state.messageTextPage = 0
      this.state.draftPage = 0
      this.state.stale = Boolean(saved.draft && saved.draft.based_on_version !== fresh.version)
      // Expired drafts remain available for display and for replaying an
      // already-completed idempotent write; new approvals still fail closed.
      const validDraft = saved.draft
      this.state.draft = validDraft
      this.state.editorText = validDraft?.text ?? ''
      this.state.replyId = fresh.latest_reply?.reply_id ?? null
      this.state.reply = null
      this.state.focusedAction = 0

      const pendingApproval = this.keys.get(`approve:${fresh.case_id}`)
      const approvalPayload = pendingApproval?.payload as { draft_id?: unknown; text?: unknown } | undefined
      const pendingManual = this.keys.get(`manual-draft:${fresh.case_id}`)
      const pendingManualPayload = pendingManual?.payload as { text?: unknown } | undefined
      const pendingRevision = validDraft ? this.keys.get(`revise:${fresh.case_id}:${validDraft.draft_id}`) : null
      const pendingRevisionPayload = pendingRevision?.payload as { instruction?: unknown } | undefined
      const voiceManual = this.voiceKeys.get(`voice-manual:${fresh.case_id}`)
      const manualPayload = voiceManual?.payload as { text?: unknown } | undefined
      const voiceRevision = this.voiceKeys.entries().find((entry) => entry.scope.startsWith(`voice-revise:${fresh.case_id}:`))
      const revisionPayload = voiceRevision?.payload as { instruction?: unknown } | undefined

      if (typeof manualPayload?.text === 'string') {
        this.state.voicePhase = 'transcript_ready'
        this.state.voiceTranscript = manualPayload.text
        this.state.transcriptPage = 0
        this.state.voiceSimulation = false
        this.state.screen = 'voice'
        this.state.message = 'A dictated reply request may have completed. Select Use as reply to retry the same request safely.'
      } else if (typeof revisionPayload?.instruction === 'string') {
        this.state.voicePhase = 'transcript_ready'
        this.state.voiceTranscript = revisionPayload.instruction
        this.state.transcriptPage = 0
        this.state.voiceSimulation = false
        this.state.screen = 'voice'
        this.state.message = 'A revision request may have completed. Select Use as instruction to retry the same request safely.'
      } else if (pendingApproval && typeof approvalPayload?.text === 'string' && validDraft &&
                 approvalPayload.draft_id === validDraft.draft_id) {
        this.state.approvalText = approvalPayload.text
        this.state.screen = 'approval'
        this.resetApprovalReview()
        this.state.message = 'Approval outcome uncertain. Review every page; retry will reuse the original action key.'
      } else if (pendingManual && typeof pendingManualPayload?.text === 'string') {
        this.state.manualMode = true
        this.state.editorText = pendingManualPayload.text
        this.state.screen = 'draft'
        this.state.message = 'A manual draft request may have completed. Save again to replay the same request safely.'
      } else if (pendingRevision && typeof pendingRevisionPayload?.instruction === 'string') {
        this.state.revisionInstruction = pendingRevisionPayload.instruction
        this.state.screen = 'draft'
        this.state.message = 'A revision may have completed. Retrying uses the same action key and instruction.'
      } else if (saved.view === 'status' && fresh.latest_reply) {
        this.state.screen = 'status'
      } else {
        this.state.screen = validDraft ? 'draft' : 'case'
        if (saved.draft && Date.parse(saved.draft.expires_at) <= Date.now()) this.state.message = 'The saved draft expired. Create a new draft before replying.'
        else if (this.state.stale) this.state.message = 'The case changed while Glance was inactive. Refresh context before using the saved draft.'
      }
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      this.render()
    if (this.state.screen === 'status' && fresh.latest_reply) await this.fetchReply(fresh.latest_reply.reply_id, true, true)
    } catch (error) {
      if (this.disposed || this.lifecycleController.signal.aborted) return
      if (this.handleLostSession(error)) return
      this.workspace.clear()
      this.captureError(error)
      this.state.screen = 'inbox'
      this.state.caseData = null
      this.state.draft = null
      this.render()
    }
  }

  public persistWorkspace(): void {
    if (this.state.fixtureMode || !this.state.sessionPresent || !this.state.caseData) return
    if (this.state.caseData.status === 'resolved') {
      this.workspace.clear()
      return
    }
    const saved = this.workspace.load()
    let view: WorkspaceView
    if (this.state.screen === 'status') view = 'status'
    else if (this.state.screen === 'draft' || this.state.screen === 'approval') view = 'draft'
    else if (this.state.screen === 'voice' || this.state.screen === 'resolve') {
      view = saved?.case_id === this.state.caseData.case_id
        ? saved.view
        : this.state.draft ? 'draft' : 'case'
    } else view = 'case'
    this.workspace.save(this.state.caseData.case_id, this.state.draft, view)
  }

  public async openCase(caseId: string): Promise<void> {
    if (!caseId) return
    await this.withBusy('open-case', async () => {
      const data = await this.api.getCase(caseId, this.lifecycleController.signal)
      if (this.disposed) return
      this.state.caseData = data
      this.state.newCaseAvailable = false
      this.state.messagePage = 0
      this.state.messageTextPage = 0
      this.state.draftPage = 0
      this.state.transcriptPage = 0
      this.state.stale = false
      this.state.draft = null
      this.state.editorText = ''
      this.state.reply = null
      this.state.replyId = data.latest_reply?.reply_id ?? null
      this.state.focusedAction = 0
      this.state.screen = 'case'
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      this.clearError()
    })
  }

  public async openSelectedInboxCase(): Promise<void> {
    const items = this.state.inbox?.items ?? []
    if (!items.length) return
    const index = Number.isInteger(this.state.selectedIndex)
      ? Math.min(items.length - 1, Math.max(0, this.state.selectedIndex))
      : 0
    this.state.selectedIndex = index
    const selected = items[index]
    if (selected?.status === 'open') await this.openCase(selected.case_id)
  }

  public async refreshCase(showFeedback = false): Promise<CaseData | null> {
    const current = this.state.caseData
    if (!current) return null
    try {
      const fresh = await this.api.getCase(current.case_id, this.lifecycleController.signal)
      if (this.disposed) return null
      const changed = fresh.version !== current.version
      const latestReplyChanged = JSON.stringify(fresh.latest_reply) !== JSON.stringify(current.latest_reply)
      const previousConnection = this.state.connection
      this.state.caseData = fresh
      const lastPage = Math.max(0, Math.ceil(fresh.context.length / CONTEXT_PAGE_SIZE) - 1)
      const currentPage = Number.isFinite(this.state.messagePage) ? Math.floor(this.state.messagePage) : 0
      this.state.messagePage = Math.min(lastPage, Math.max(0, currentPage))
      this.state.replyId = fresh.latest_reply?.reply_id ?? this.state.replyId
      if (this.state.draft && this.state.draft.based_on_version === fresh.version && Date.parse(this.state.draft.expires_at) > Date.now()) {
        this.state.stale = false
      }
      if (changed && this.state.draft && this.state.draft.based_on_version !== fresh.version) {
        this.state.stale = true
        this.state.message = 'The case changed. Context refreshed; create a new draft before approving.'
        if (this.state.screen === 'approval') this.resetApprovalReview()
      } else if (changed && showFeedback) {
        this.state.message = 'Case context refreshed from the backend.'
      }
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      if (showFeedback) this.clearError()
      if (changed || latestReplyChanged || showFeedback || previousConnection !== this.state.connection) this.render()
      return fresh
    } catch (error) {
      if (this.disposed || this.lifecycleController.signal.aborted) return null
      this.state.connection = 'offline'
      if (current) this.state.stale = true
      this.captureError(error)
      this.handleLostSession(error)
      this.render()
      return null
    }
  }

  public generateDraft(): Promise<void> { return this.exclusive(() => this.generateDraftImpl()) }

  public async generateDraftImpl(): Promise<void> {
    const current = this.state.caseData
    if (!current || this.state.busy || this.state.fixtureMode && current.status !== 'open') return
    const fresh = await this.refreshCase()
    if (!fresh || fresh.status !== 'open') return
    if (fresh.version !== current.version) {
      this.state.stale = true
      this.state.message = 'The case changed. Review the refreshed context, then request a new suggestion.'
      this.render()
      return
    }
    const scope = `ai-draft:${fresh.case_id}`
    const payload = { expected_version: fresh.version }
    let key: string
    try {
      key = this.keys.acquire(scope, payload)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the original request first.', 'uncertain_action')
      return
    }
    await this.withBusy('generate-draft', async () => {
      const draft = await this.api.createDraft(fresh.case_id, fresh.version, key)
      this.keys.complete(scope)
      if (this.disposed) return
      this.acceptDraft(draft, false)
    }, { keepKeyOnFailure: true, keyScope: scope })
  }

  public beginManualDraft(): void {
    const current = this.state.caseData
    if (!current || current.status !== 'open') return
    this.state.manualMode = true
    this.state.draft = null
    this.state.editorText = ''
    this.state.revisionInstruction = ''
    this.state.screen = 'draft'
    this.state.stale = false
    this.render()
  }

  public createManualDraft(textOverride?: string, voiceDerived = false): Promise<void> { return this.exclusive(() => this.createManualDraftImpl(textOverride, voiceDerived)) }

  public async createManualDraftImpl(textOverride?: string, voiceDerived = false): Promise<void> {
    const current = this.state.caseData
    if (!current || current.status !== 'open') return
    let text: string
    try {
      text = normalizeOwnerText(textOverride ?? this.state.editorText, 700)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Review the reply text.', 'invalid_text')
      return
    }
    const fresh = await this.refreshCase()
    if (!fresh || fresh.version !== current.version || fresh.status !== 'open') {
      this.state.stale = true
      this.render()
      return
    }
    const scope = voiceDerived ? `voice-manual:${fresh.case_id}` : `manual-draft:${fresh.case_id}`
    const keyBook = voiceDerived ? this.voiceKeys : this.keys
    const payload = { expected_version: fresh.version, text }
    let key: string
    try {
      key = keyBook.acquire(scope, payload)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the original request first.', 'uncertain_action')
      return
    }
    await this.withBusy('manual-draft', async () => {
      const draft = await this.api.createManualDraft(fresh.case_id, fresh.version, text, key)
      keyBook.complete(scope)
      if (this.disposed) return
      if (voiceDerived) this.voiceDerivedDraftIds.add(draft.draft_id)
      this.acceptDraft(draft, true)
    }, { keepKeyOnFailure: true, keyScope: scope, keyBook })
  }

  public async createDisplaySafeCopy(): Promise<void> {
    const source = this.state.editorText || this.state.draft?.text || ''
    if (!source || !canCreateDisplaySafeCopy(source)) return
    const copy = glassesReviewCopy(source)
    if (!copy || copy === source) return
    await this.createManualDraft(copy)
    if (this.state.draft?.text === copy && this.state.draft.source === 'owner') {
      this.state.message = 'Display-safe owner copy saved. Review every exact page before approval.'
      this.render()
    }
  }

  public reviseDraft(): Promise<void> { return this.exclusive(() => this.reviseDraftImpl()) }

  public async reviseDraftImpl(): Promise<void> {
    const current = this.state.caseData
    const draft = this.state.draft
    if (!current || !draft || this.state.busy) return
    let instruction: string
    try {
      instruction = normalizeOwnerText(this.state.revisionInstruction, 300)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Enter a short revision instruction.', 'invalid_text')
      return
    }
    const fresh = await this.refreshCase()
    if (!fresh || fresh.version !== current.version || draft.based_on_version !== fresh.version) {
      this.state.stale = true
      this.state.message = 'This draft is tied to an older case version. Review the current context and make a new draft.'
      this.render()
      return
    }
    const voiceDerived = this.voiceDerivedDraftIds.has(draft.draft_id)
    const scope = `${voiceDerived ? 'voice-revise' : 'revise'}:${fresh.case_id}:${draft.draft_id}`
    const keyBook = voiceDerived ? this.voiceKeys : this.keys
    const payload = { expected_version: fresh.version, instruction }
    let key: string
    try {
      key = keyBook.acquire(scope, payload)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the original request first.', 'uncertain_action')
      return
    }
    await this.withBusy('revise', async () => {
      const next = await this.api.reviseDraft(fresh.case_id, draft.draft_id, fresh.version, instruction, key)
      keyBook.complete(scope)
      if (this.disposed) return
      if (voiceDerived) this.voiceDerivedDraftIds.add(next.draft_id)
      this.acceptDraft(next, false)
      this.state.message = 'Revised draft persisted. The previous draft was replaced by the backend.'
    }, { keepKeyOnFailure: true, keyScope: scope, keyBook })
  }

  public acceptDraft(draft: DraftData, manual: boolean): void {
    this.state.draft = draft
    this.state.editorText = draft.text
    this.state.manualMode = manual || draft.source === 'owner'
    this.state.revisionInstruction = ''
    this.state.reviewedExactText = false
    this.state.draftPage = 0
    this.state.focusedAction = 0
    this.state.stale = false
    this.state.screen = 'draft'
    this.state.message = `Draft saved · expires ${dateTime(draft.expires_at)} · not sent.`
  }

  public async openApproval(): Promise<void> {
    const current = this.state.caseData
    const draft = this.state.draft
    if (!current || !draft || this.state.busy) return
    if (Date.parse(draft.expires_at) <= Date.now()) {
      this.failLocal('This draft expired. Refresh the case and save a new draft.', 'draft_expired')
      return
    }
    const fresh = await this.refreshCase()
    if (!fresh || fresh.status !== 'open') return
    if (fresh.version !== current.version || draft.based_on_version !== fresh.version || this.state.stale) {
      this.state.stale = true
      this.state.message = 'Refresh the case and create a current draft before approval.'
      this.render()
      return
    }
    try {
      this.state.approvalText = normalizeOwnerText(this.state.editorText, 1000)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Review the exact reply text.', 'invalid_text')
      return
    }
    this.state.approvalPage = 0
    this.state.approvalProgress = 0
    this.state.approvalStage = 'review'
    this.state.screen = 'approval'
    this.resetApprovalReview()
    this.render()
  }

  /** Claims the write slot before validation or refresh so duplicate inputs cannot queue two approvals. */
  public approveExactText(): Promise<void> { return this.exclusive(() => this.approveExactTextImpl()) }

  public async approveExactTextImpl(): Promise<void> {
    const current = this.state.caseData
    const draft = this.state.draft
    if (!current || !draft || !this.state.reviewedExactText || this.state.busy) {
      if (!this.state.reviewedExactText) this.failLocal('Review every exact-text page on G2 or use the optional companion editor.', 'review_required')
      return
    }
    let text: string
    try {
      text = normalizeOwnerText(this.state.approvalText, 1000)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Review the exact reply text.', 'invalid_text')
      return
    }
    if (this.approvalSnapshot !== text || this.approvalDraftSnapshot !== draft.draft_id) {
      this.resetApprovalReview()
      this.failLocal('The reply changed after review. Start the full review again.', 'review_required')
      return
    }
    const scope = `approve:${current.case_id}`
    const pending = this.keys.get(scope)
    const pendingPayload = pending?.payload as { expected_version?: unknown; draft_id?: unknown; text?: unknown } | undefined
    const isReplay = Boolean(pending && pendingPayload &&
      pendingPayload.draft_id === draft.draft_id && pendingPayload.text === text &&
      typeof pendingPayload.expected_version === 'number')
    if (pending && !isReplay) {
      this.failLocal('An earlier approval is uncertain. Reopen and review its exact text before retrying.', 'uncertain_action')
      return
    }
    // A matching durable key must be replayed before mutable case/draft checks:
    // the backend returns a completed result before validating current state.
    const fresh = isReplay ? current : await this.refreshCase()
    if (!fresh || (!isReplay && fresh.status !== 'open')) return
    if (!isReplay && (fresh.version !== current.version || fresh.version !== draft.based_on_version || this.state.stale)) {
      this.state.stale = true
      this.state.screen = 'case'
      this.state.message = 'Approval stopped because the case changed. Review the latest context and create a new draft.'
      this.render()
      return
    }
    const expectedVersion = isReplay ? pendingPayload!.expected_version as number : fresh.version
    const payload = { expected_version: expectedVersion, draft_id: draft.draft_id, text }
    let key: string
    try {
      key = this.keys.acquire(scope, payload)
    } catch (error) {
      this.failLocal(error instanceof Error ? error.message : 'Retry the original approval text.', 'uncertain_action')
      return
    }
    await this.withBusy('approve', async () => {
      const result = await this.api.approveReply(current.case_id, expectedVersion, draft.draft_id, text, key)
      this.keys.complete(scope)
      if (this.disposed) return
      this.state.replyId = result.reply_id
      this.state.reply = {
        reply_id: result.reply_id,
        case_id: fresh.case_id,
        state: 'queued',
        delivery: 'unconfirmed',
        error_category: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        submitted_at: null,
        delivered_at: null,
        failed_at: null,
      }
      this.state.caseData = { ...fresh, version: result.case_version, latest_reply: {
        reply_id: result.reply_id,
        state: 'queued',
        updated_at: new Date().toISOString(),
        delivery: 'unconfirmed',
        error_category: null,
        submitted_at: null,
        delivered_at: null,
      } }
      this.state.screen = 'status'
      this.workspace.save(current.case_id, this.state.draft, 'status')
      this.state.autoPolls = 0
      this.state.message = 'Reply queued. It has not been confirmed delivered.'
      await this.refreshCase()
      if (this.disposed) return
      await this.fetchReply(result.reply_id, true)
    }, { keepKeyOnFailure: true, keyScope: scope, keyBook: this.keys })
  }

  public async recoverReply(): Promise<void> {
    const fresh = await this.refreshCase(true)
    if (!fresh) return
    const replyId = fresh.latest_reply?.reply_id
    if (replyId) {
      this.state.replyId = replyId
      await this.fetchReply(replyId, true)
      this.state.screen = 'status'
      this.render()
      return
    }
    this.state.message = 'No reply is listed yet. If approval timed out, retry the same approval with the same key.'
    this.render()
  }

  public async openLatestReply(): Promise<void> {
    const fresh = await this.refreshCase()
    const replyId = fresh?.latest_reply?.reply_id
    if (!replyId) {
      this.state.message = 'No reply is recorded for this case.'
      this.render()
      return
    }
    this.state.replyId = replyId
    await this.fetchReply(replyId, true)
    this.state.screen = 'status'
    this.render()
  }

  public async checkReplyStatus(): Promise<void> {
    const replyId = this.state.replyId ?? this.state.caseData?.latest_reply?.reply_id
    if (!replyId) return this.recoverReply()
    await this.fetchReply(replyId, true)
  }

  public async fetchReply(replyId: string, schedule: boolean, polling = false): Promise<void> {
    if (this.replyController) {
      if (this.replyControllerId !== replyId) this.pendingReplyFetch = { replyId, schedule, polling }
      return
    }
    this.clearReplyTimer()
    const controller = new AbortController()
    this.replyController = controller
    this.replyControllerId = replyId
    try {
      const reply = await this.api.getReply(replyId, controller.signal, polling)
      this.state.reply = reply
      this.state.replyId = reply.reply_id
      if (this.state.caseData?.case_id === reply.case_id && this.state.caseData.latest_reply?.reply_id === reply.reply_id) {
        this.state.caseData = {
          ...this.state.caseData,
          latest_reply: {
            reply_id: reply.reply_id,
            state: reply.state,
            delivery: reply.delivery,
            error_category: reply.error_category,
            updated_at: reply.updated_at,
            submitted_at: reply.submitted_at,
            delivered_at: reply.delivered_at,
          },
        }
      }
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      if (shouldPollReply(reply.state) && schedule && this.state.autoPolls < 5) {
        const delay = replyPollDelay(this.state.autoPolls)
        this.state.autoPolls += 1
        this.replyTimer = window.setTimeout(() => {
          if (!this.disposed && this.foreground && document.visibilityState === 'visible' && this.state.screen === 'status') {
            void this.fetchReply(replyId, true, true)
          }
        }, delay)
      } else if (shouldPollReply(reply.state) && this.state.autoPolls >= 5) {
        this.state.message = 'Automatic status checks paused. Select Check status when you are ready.'
      } else if (reply.state === 'submitted' && reply.delivery !== 'confirmed' && this.state.caseData?.channel === 'telegram') {
        this.state.message = 'Telegram accepted the message. Delivery is not confirmed.'
      }
      this.render()
    } catch (error) {
      if (controller.signal.aborted) return
      this.state.connection = 'offline'
      this.captureError(error)
      this.handleLostSession(error)
      this.render()
    } finally {
      if (this.replyController === controller) {
        this.replyController = null
        this.replyControllerId = null
      }
      const pending = this.pendingReplyFetch
      this.pendingReplyFetch = null
      if (pending && !this.disposed && this.foreground && document.visibilityState === 'visible') {
        void this.fetchReply(pending.replyId, pending.schedule, pending.polling)
      }
    }
  }

  public resolveCase(): Promise<void> { return this.exclusive(() => this.resolveCaseImpl()) }

  public async resolveCaseImpl(): Promise<void> {
    const current = this.state.caseData
    if (!current || this.state.busy || current.status === 'resolved') return
    const fresh = await this.refreshCase()
    if (!fresh) return
    if (fresh.version !== current.version) {
      this.state.stale = true
      this.state.message = 'The case changed. Review the updated context before resolving.'
      this.render()
      return
    }
    const unknown = fresh.latest_reply?.state === 'unknown'
    if (unknown && !this.state.acknowledgedUnknown) {
      this.failLocal('Confirm the uncertainty warning before resolving.', 'acknowledgement_required')
      return
    }
    const body: ResolveRequest = {
      expected_version: fresh.version,
      reason: this.state.resolveReason,
      acknowledge_unknown_reply: unknown && this.state.acknowledgedUnknown,
    }
    if (this.state.resolveReason === 'other' && this.state.resolveNote.trim()) {
      try {
        body.note = normalizeOwnerText(this.state.resolveNote, 200)
      } catch (error) {
        this.failLocal(error instanceof Error ? error.message : 'Check the note text.', 'invalid_text')
        return
      }
    }
    await this.withBusy('resolve', async () => {
      const result = await this.api.resolveCase(fresh.case_id, body)
      if (this.disposed) return
      const latestReply = fresh.latest_reply && result.cancelled_reply_ids.includes(fresh.latest_reply.reply_id)
        ? { ...fresh.latest_reply, state: 'cancelled' as const, updated_at: new Date().toISOString() }
        : fresh.latest_reply
      this.state.caseData = { ...fresh, status: 'resolved', version: result.version, latest_reply: latestReply }
      this.state.screen = 'case'
      this.state.acknowledgedUnknown = false
      let feedback: string
      if (result.cancelled_reply_ids.length) {
        feedback = 'Case resolved. The queued reply was cancelled before dispatch and was not sent.'
      } else if (result.unknown_reply_acknowledged) {
        feedback = 'Case resolved with your uncertainty acknowledgement. The customer may or may not have received the reply.'
      } else {
        feedback = 'Case marked resolved. This does not change payment state.'
      }
      await this.loadInbox()
      if (this.disposed) return
      this.workspace.clear()
      this.state.message = feedback
      this.render()
    })
  }

  public enterResolveScreen(): void {
    this.state.focusedAction = 0
    this.state.acknowledgedUnknown = false
    this.state.resolveReason = 'handled_in_person'
    this.state.screen = 'resolve'
    this.render()
  }

  public async revokeCurrentDevice(): Promise<void> {
    if (this.state.fixtureMode) {
      this.stopDemo()
      return
    }
    if (!this.sessions.load()) return
    await this.withBusy('revoke-session', async () => {
      await this.clearVoiceWorkflow('')
      if (this.disposed) return
      try {
        await this.liveApi.revokeCurrentSession()
      } catch (error) {
        // Only a failure to reach the server leaves the session possibly alive; offer local removal then.
        if (error instanceof ApiError &&
            (['network_error', 'request_timeout'].includes(error.code) || error.status >= 500)) {
          this.state.revokeFailed = true
        }
        throw error
      }
      if (this.disposed) return
      // An explicit, server-confirmed revoke wipes the device: pending-action
      // payloads hold customer-facing reply text and must not outlive it.
      this.wipeDeviceState('This device session was revoked. For a lost device, revoke it from the Telegram owner chat.')
    })
  }

  /**
   * Removes owner data locally without a server round trip. The server session remains valid until
   * expiry, so an offline owner must revoke it separately from the Telegram owner chat.
   */
  public async forgetDeviceLocally(): Promise<void> {
    if (this.state.fixtureMode || !this.state.revokeFailed || this.state.busy) return
    await this.clearVoiceWorkflow('')
    if (this.disposed) return
    const hadPending = this.keys.entries().length > 0
    this.sessions.clear()
    this.wipeDeviceState(
      'Removed from this device. The server session was NOT revoked and stays valid until it expires: ' +
      'revoke it from the Telegram owner chat.' +
      (hadPending ? ' An unconfirmed send was discarded here, so check the case before re-sending.' : ''),
    )
  }

  public wipeDeviceState(message: string): void {
    this.liveApi.forgetCachedResponses()
    this.voiceDerivedDraftIds.clear()
    this.workspace.clear()
    this.keys.clear()
    this.pollIdleStreak = 0
    this.pollErrorStreak = 0
    this.state.revokeFailed = false
    this.state.sessionPresent = false
    this.state.screen = 'pair'
    this.state.salonName = ''
    this.state.inbox = null
    this.state.schedule = null
    this.state.caseData = null
    this.state.draft = null
    this.state.editorText = ''
    this.state.reply = null
    this.state.replyId = null
    this.state.error = ''
    this.state.errorCode = null
    this.state.message = message
  }

  public async retryUncertainAction(): Promise<void> {
    if (this.state.screen === 'voice' && this.state.caseData) {
      const caseId = this.state.caseData.case_id
      if (this.voiceKeys.has(`voice-manual:${caseId}`)) return this.useVoiceTranscriptAsReply()
      const draftId = this.state.draft?.draft_id
      if (draftId && this.voiceKeys.has(`voice-revise:${caseId}:${draftId}`)) return this.useVoiceTranscriptAsInstruction()
    }
    if (this.state.screen === 'approval') return this.approveExactText()
    if (this.state.screen === 'draft' && this.state.manualMode) return this.createManualDraft(this.state.editorText, Boolean(this.state.draft && this.voiceDerivedDraftIds.has(this.state.draft.draft_id)))
    if (this.state.screen === 'draft' && this.state.revisionInstruction) return this.reviseDraft()
    if (this.state.screen === 'case') return this.generateDraft()
  }

  /**
   * Claims synchronously because actions may await a refresh before setting `busy`; touch/ring
   * echoes in the same tick must not start duplicate writes.
   */
  public async exclusive(action: () => Promise<void>): Promise<void> {
    if (this.writeActionInFlight) return
    this.writeActionInFlight = true
    try { await action() } finally { this.writeActionInFlight = false }
  }

  public async withBusy(
    action: string,
    operation: () => Promise<void>,
    options: { keepKeyOnFailure?: boolean; keyScope?: string; keyBook?: IdempotencyKeyBook } = {},
  ): Promise<void> {
    if (this.state.busy) return
    this.state.busy = true
    this.state.busyAction = action
    const keyBook = options.keyBook ?? this.keys
    this.state.error = ''
    this.state.errorCode = null
    this.render()
    try {
      await operation()
    } catch (error) {
      if (this.disposed) return
      this.captureError(error)
      if (error instanceof ApiError) {
        if (action === 'pair' && error.uncertain) {
          this.state.code = ''
          this.state.message = 'Pairing outcome is unclear. Request a fresh Telegram code and revoke any session from this attempt in the owner chat before pairing again.'
        }
        if (this.handleLostSession(error)) return
        const definitiveDraftFailure = ['draft_timeout', 'draft_unavailable'].includes(error.code)
        const retryableSameKey = (!definitiveDraftFailure && error.uncertain) || error.code === 'request_in_progress'
        if (options.keyScope && !retryableSameKey) keyBook.complete(options.keyScope)
        if (error.code === 'unresolved_reply_exists' || error.code === 'multiple_unresolved_replies') {
          const current = await this.refreshCase()
          if (current?.latest_reply?.reply_id) {
            this.state.replyId = current.latest_reply.reply_id
            await this.fetchReply(current.latest_reply.reply_id, true)
            this.state.screen = 'status'
            this.state.message = userMessageForError(error.code)
          }
        } else if (error.code === 'stale_case_version') {
          await this.refreshCase()
        }
      } else if (options.keyScope && !options.keepKeyOnFailure) {
        keyBook.complete(options.keyScope)
      }
    } finally {
      if (!this.disposed) {
        this.state.busy = false
        this.state.busyAction = ''
        this.render()
      }
    }
  }

  public captureError(error: unknown): void {
    if (error instanceof ApiError) {
      this.state.error = userMessageForError(error.code)
      this.state.errorCode = error.code
      this.state.requestId = error.requestId
      this.state.retryAfter = error.retryAfterSeconds
      if (error.code === 'network_error' || error.code === 'request_timeout') this.state.connection = 'offline'
      return
    }
    this.state.error = error instanceof Error ? error.message : 'The action could not be completed.'
    this.state.errorCode = null
    this.state.requestId = null
    this.state.retryAfter = null
  }

  public failLocal(message: string, code: string): void {
    this.state.error = message
    this.state.errorCode = code
    this.state.requestId = null
    this.state.retryAfter = null
    this.render()
  }

  public clearError(): void {
    this.state.error = ''
    this.state.errorCode = null
    this.state.requestId = null
    this.state.retryAfter = null
  }

  public handleLostSession(error: unknown): boolean {
    if (!(error instanceof ApiError) || !['invalid_session', 'session_expired', 'session_revoked', 'owner_not_authorized'].includes(error.code)) return false
    this.sessions.clear()
    void this.clearVoiceWorkflow('')
    this.voiceDerivedDraftIds.clear()
    this.state.sessionPresent = false
    this.state.screen = 'pair'
    this.state.salonName = ''
    this.state.message = 'Session ended. Pair this device again through Telegram.'
    this.state.inbox = null
    this.state.schedule = null
    this.state.scheduleOffset = 0
    this.state.caseData = null
    this.state.draft = null
    this.state.editorText = ''
    this.state.reply = null
    this.state.replyId = null
    // Keep pending idempotency records so an uncertain write retains its
    // original key and payload for reconciliation after re-pairing.
    this.render()
    return true
  }

  public restorePendingVoiceIntent(): void {
    if (this.state.busy || !this.state.caseData) return
    const caseId = this.state.caseData.case_id
    const manual = this.voiceKeys.get(`voice-manual:${caseId}`)?.payload as { text?: unknown } | undefined
    if (typeof manual?.text === 'string') {
      this.state.voicePhase = 'transcript_ready'
      this.state.voiceTranscript = manual.text
      this.state.transcriptPage = 0
      this.state.voiceSimulation = false
      this.state.screen = 'voice'
      this.state.message = 'A dictated reply request may have completed. Select Use as reply to retry the same request safely.'
      this.render()
      return
    }
    const revision = this.voiceKeys.entries().find((entry) => entry.scope.startsWith(`voice-revise:${caseId}:`))
    const instruction = (revision?.payload as { instruction?: unknown } | undefined)?.instruction
    if (typeof instruction === 'string') {
      this.state.voicePhase = 'transcript_ready'
      this.state.voiceTranscript = instruction
      this.state.transcriptPage = 0
      this.state.voiceSimulation = false
      this.state.screen = 'voice'
      this.state.message = 'A revision request may have completed. Select Use as instruction to replay it safely.'
      this.render()
    }
  }

  public async refreshCaseStatus(): Promise<void> {
    const current = this.state.caseData
    if (!current || this.statusRefreshInProgress) return
    this.statusRefreshInProgress = true
    const controller = new AbortController()
    this.statusController = controller
    try {
      const status = await this.api.getCaseStatus(current.case_id, controller.signal, true)
      if (this.state.caseData?.case_id !== current.case_id) return
      this.pollOutcome = 'unchanged'
      if (status.version !== current.version || status.status !== current.status) {
        this.pollOutcome = 'changed'
        await this.refreshCase()
        if (this.state.screen === 'status' && this.state.replyId) await this.fetchReply(this.state.replyId, true, true)
        return
      }

      const previous = current.latest_reply
      const latest = status.latest_reply
      if (!latest) {
        if (previous) { this.pollOutcome = 'changed'; await this.refreshCase() }
        return
      }
      if (previous && previous.reply_id === latest.reply_id && previous.state === latest.state &&
          previous.updated_at === latest.updated_at) return
      this.pollOutcome = 'changed'
      if (this.state.screen === 'status') {
        await this.fetchReply(latest.reply_id, true, true)
        return
      }

      const reply = await this.api.getReply(latest.reply_id, controller.signal, true)
      if (this.state.caseData?.case_id !== current.case_id) return
      this.state.reply = reply
      this.state.replyId = reply.reply_id
      this.state.caseData = {
        ...this.state.caseData,
        latest_reply: {
          reply_id: reply.reply_id,
          state: reply.state,
          delivery: reply.delivery,
          error_category: reply.error_category,
          updated_at: reply.updated_at,
          submitted_at: reply.submitted_at,
          delivered_at: reply.delivered_at,
        },
      }
      this.state.connection = this.state.fixtureMode ? 'development-fixtures' : 'connected'
      this.render()
    } catch (error) {
      if (controller.signal.aborted) return
      this.pollOutcome = 'error'
      this.state.connection = 'offline'
      this.captureError(error)
      this.handleLostSession(error)
      this.render()
    } finally {
      if (this.statusController === controller) this.statusController = null
      this.statusRefreshInProgress = false
    }
  }

  public clearReplyTimer(): void {
    if (this.replyTimer !== null) window.clearTimeout(this.replyTimer)
    this.replyTimer = null
  }

  public canApproveFromGlasses(): boolean {
    const item = this.state.caseData
    const draft = this.state.draft
    const pages = paginateGlassesApprovalText(this.state.approvalText)
    const pending = item ? this.keys.get(`approve:${item.case_id}`) : null
    const payload = pending?.payload as { expected_version?: unknown; draft_id?: unknown; text?: unknown } | undefined
    const replay = Boolean(payload && typeof payload.expected_version === 'number' &&
      payload.draft_id === draft?.draft_id && payload.text === this.state.approvalText)
    const currentDraft = Boolean(item && draft && item.status === 'open' && !this.state.stale &&
      draft.based_on_version === item.version && Date.parse(draft.expires_at) > Date.now())
    return this.state.screen === 'approval' && this.state.approvalStage === 'confirm' &&
      this.state.approvalProgress >= pages.length - 1 && Boolean(item && draft && (currentDraft || replay) &&
        /^[\x20-\x7e\n]+$/.test(this.state.approvalText) &&
        this.approvalSnapshot === this.state.approvalText && this.approvalDraftSnapshot === draft.draft_id)
  }

  public advanceApprovalReview(): void {
    const pages = paginateGlassesApprovalText(this.state.approvalText)
    const last = pages.length - 1
    if (this.state.approvalPage < last) {
      this.state.approvalPage += 1
      this.state.approvalProgress = Math.max(this.state.approvalProgress, this.state.approvalPage)
    } else if (this.state.approvalProgress >= last) {
      this.state.approvalStage = 'confirm'
      this.state.focusedAction = 0
      this.state.message = 'Review complete. Choose Approve & Queue, then confirm separately.'
    }
  }

  public resetApprovalReview(): void {
    this.state.approvalPage = 0
    this.state.approvalProgress = 0
    this.state.approvalStage = 'review'
    this.state.reviewedExactText = false
    this.approvalSnapshot = this.state.approvalText
    this.approvalDraftSnapshot = this.state.draft?.draft_id ?? ''
  }

  public uncertainNote(scope: string, voiceDerived = false): string {
    if (!(voiceDerived ? this.voiceKeys : this.keys).has(scope)) return ''
    return '<p class="warning-inline">The request outcome is uncertain. Keep the same text and retry with the same action key.</p>'
  }

  public canRetrySameAction(): boolean {
    if (!['request_in_progress', 'request_timeout', 'network_error', 'reply_unavailable'].includes(this.state.errorCode ?? '')) return false
    const draftIsVoiceDerived = Boolean(this.state.draft && this.voiceDerivedDraftIds.has(this.state.draft.draft_id))
    const retryKeys = draftIsVoiceDerived ? this.voiceKeys : this.keys
    if (this.state.screen === 'voice' && this.state.caseData) {
      const caseId = this.state.caseData.case_id
      if (this.voiceKeys.has(`voice-manual:${caseId}`)) return true
      const draftId = this.state.draft?.draft_id
      if (draftId && this.voiceKeys.has(`voice-revise:${caseId}:${draftId}`)) return true
    }
    if (this.state.screen === 'approval' && retryKeys.has(`approve:${this.state.caseData?.case_id}`)) return true
    if (this.state.screen === 'draft' && this.state.manualMode && retryKeys.has(`${draftIsVoiceDerived ? 'voice-manual' : 'manual-draft'}:${this.state.caseData?.case_id}`)) return true
    if (this.state.screen === 'draft' && this.state.draft && retryKeys.has(`${draftIsVoiceDerived ? 'voice-revise' : 'revise'}:${this.state.caseData?.case_id}:${this.state.draft.draft_id}`)) return true
    if (this.state.screen === 'case' && this.state.caseData && this.keys.has(`ai-draft:${this.state.caseData.case_id}`)) return true
    return false
  }

}
