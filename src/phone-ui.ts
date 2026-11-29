import { canUseTranscriptAsInstruction } from './voice-intents.ts'
import {
  caseAttentionCounts,
  caseAttentionLabel,
  caseAttentionTier,
  categoryLabel,
  channelLabel,
  CONTEXT_PAGE_SIZE,
  messagePage,
  moreCaseCount,
  presentReplyState,
  shouldPollReply,
} from './workflow.ts'
import type { CaseData, ResolveReason } from './types.ts'
import type { AppStateView } from './state-view.ts'
import { SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED } from './config.ts'

export interface PhoneUiState extends AppStateView {
  code: string
  manualMode: boolean
  revokeFailed: boolean
  glassesAvailable: boolean
  glassesStatus: string
  voicePhase: 'idle' | 'starting' | 'recording' | 'stopping' | 'transcribing' | 'transcript_ready' | 'error'
  voiceDurationMs: number
  voiceTranscriptionDurationMs: number | null
  voiceTranscript: string
  voiceSimulation: boolean
  voiceError: string
}

export interface PhoneUiOptions {
  demoFixturesEnabled: boolean
  resolveReasons: readonly { value: ResolveReason; label: string }[]
  canRetrySameAction(): boolean
  uncertainNote(scope: string, voiceDerived?: boolean): string
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

function button(label: string, action: string, options: { primary?: boolean; disabled?: boolean } = {}): string {
  const classes = options.primary ? 'button primary' : 'button'
  return `<button class="${classes}" type="button" data-action="${escapeHtml(action)}" ${options.disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>`
}

function formMessage(message: string): string {
  return message ? `<p class="notice" role="status">${escapeHtml(message)}</p>` : ''
}

function dateTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return 'Time unavailable'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function caseStatusText(status: string): string {
  return status === 'resolved' ? 'Resolved' : 'Open'
}

const BRAND_MARK = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="9" fill="#111915"/><rect x="5.5" y="11" width="9" height="10" rx="3.2" fill="none" stroke="#69f59a" stroke-width="1.8"/><rect x="17.5" y="11" width="9" height="10" rx="3.2" fill="none" stroke="#69f59a" stroke-width="1.8"/><path d="M14.5 15h3" stroke="#69f59a" stroke-width="1.8" stroke-linecap="round"/></svg>'

const REPLY_STEPS = ['Case', 'Draft', 'Approve', 'Status'] as const

function stepper(active: number): string {
  return `<ol class="steps" aria-label="Reply progress">${REPLY_STEPS.map((label, index) => {
    const state = index < active ? 'done' : index === active ? 'current' : ''
    return `<li class="step ${state}"${index === active ? ' aria-current="step"' : ''}><span class="step-dot">${index < active ? '✓' : index + 1}</span><span class="step-label">${label}</span></li>`
  }).join('')}</ol>`
}

function wrapText(text: string, width: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    if (!line) line = word
    else if ([...line].length + 1 + [...word].length <= width) line += ` ${word}`
    else { lines.push(line); line = word }
  }
  if (line) lines.push(line)
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = `${[...kept[maxLines - 1]].slice(0, width - 1).join('').trimEnd()}…`
  return kept
}

interface LensLine { text: string; active?: boolean }
interface LensView { title: string; meta: string; lines: LensLine[]; actions: string[]; hint: string }

class PhoneUiRenderer {
  private readonly state: PhoneUiState
  private readonly options: PhoneUiOptions

  constructor(
    state: PhoneUiState,
    options: PhoneUiOptions,
  ) {
    this.state = state
    this.options = options
  }

  renderScreen(): string {
    const fixtureBanner = this.state.fixtureMode
      ? '<div class="fixture-banner" role="note"><strong>Development fixtures · synthetic only</strong><span>No backend request · no customer message can be sent</span></div>'
      : ''
    const header = `<header class="topbar"><div class="brand"><span class="brand-mark">${BRAND_MARK}</span><span><strong>RemboAI</strong><small>Glance</small></span></div><div class="top-meta"><span class="connection ${escapeHtml(this.state.connection)}">${escapeHtml(this.connectionLabel())}</span>${this.state.sessionPresent || this.state.fixtureMode ? `<span class="salon-name">${escapeHtml(this.state.salonName)}</span>` : ''}</div></header>`
    const footer = `<footer class="app-footer"><span>${this.state.glassesAvailable ? 'G2 connected · 576 × 288' : escapeHtml(this.state.glassesStatus)}</span>${this.state.sessionPresent && !this.state.fixtureMode ? (this.state.revokeFailed ? `<span class="warning-inline">Could not reach the server, so this session may still be active.</span>${button('Retry revoke', 'revoke')}${button('Remove from this device anyway', 'forget-device')}` : button('Revoke this device', 'revoke')) : this.state.fixtureMode ? button('Exit demo', 'leave-demo') : ''}</footer>`
    const error = this.state.error ? `<div class="error-card" role="alert"><strong>${escapeHtml(this.state.error)}</strong>${this.state.requestId ? `<small>Request ID: ${escapeHtml(this.state.requestId)}</small>` : ''}${this.state.retryAfter !== null ? `<small>Retry after ${this.state.retryAfter}s</small>` : ''}${this.canRetrySameAction() ? button('Retry the same request', 'retry-write', { primary: true }) : ''}</div>` : ''
    const message = formMessage(this.state.message)
    const screen = this.state.screen === 'pair' ? this.renderPair() :
      this.state.screen === 'inbox' ? this.renderInbox() :
      this.state.screen === 'schedule' ? this.renderSchedule() :
      this.state.screen === 'case' ? this.renderCase() :
      this.state.screen === 'voice' ? this.renderVoice() :
      this.state.screen === 'draft' ? this.renderDraft() :
      this.state.screen === 'approval' ? this.renderApproval() :
      this.state.screen === 'status' ? this.renderStatus() : this.renderResolve()
    return `${fixtureBanner}${header}<main class="layout"><section class="phone-shell"><div class="phone-screen">${screen}${error}${message}</div></section><aside class="glance-hint">${this.renderLens()}<p class="eyebrow">Glasses first</p><h2>Handle escalations on G2.</h2><p>Swipe to browse or page. Click highlights an action; double-click activates it. The inbox opens a selected case on one click.</p><div class="control-key"><span>Swipe</span><b>Browse / page</b></div><div class="control-key"><span>Click</span><b>Choose action</b></div><div class="control-key"><span>Double</span><b>Confirm action</b></div><p class="hint-small">Pairing, recovery and optional full-text editing are available here. The ordinary reply and approval flow stays on the glasses.</p></aside></main>${footer}`
  }

  private renderPair(): string {
    const allowFixtures = this.options.demoFixturesEnabled
    return `<section class="panel pair-panel"><p class="eyebrow">Owner escalation desk</p><h1>Pair your Glance</h1><p class="lead">Open the RemboAI Glance pairing message in your authenticated Telegram owner chat, then enter its 12-character code here.</p><p class="bridge-notice">${this.state.glassesAvailable ? 'Even Hub display connected · 576 × 288' : escapeHtml(this.state.glassesStatus)}</p><form data-form="pair" class="stack"><label for="pair-code">One-time pairing code</label><input id="pair-code" name="code" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" maxlength="12" placeholder="0123456789AB" value="${escapeHtml(this.state.code)}" data-field="code" aria-describedby="pair-help" required><small id="pair-help">Letters use Crockford Base32. Spaces and hyphens are ignored. The code expires in five minutes.</small><button class="button primary wide" type="submit" ${this.state.busy ? 'disabled' : ''}>${this.state.busy ? 'Pairing…' : 'Pair this device'}</button></form><div class="privacy-note"><strong>Revocable bearer session</strong><span>The session token, active draft, and pending action payloads are stored in browser localStorage. Revoke the session here or from the Telegram owner chat. Do not share this device.</span></div>${allowFixtures ? `<div class="demo-entry"><span>For layout and workflow review only</span>${button('Open synthetic development demo', 'start-demo')}</div>` : ''}</section>`
  }

  private renderInbox(): string {
    const inbox = this.state.inbox
    const items = inbox?.items ?? []
    const stale = this.state.inboxStale ? '<div class="stale-strip">Offline · showing stale in-memory cases</div>' : ''
    const list = items.length ? `<div class="case-list">${items.map((item, index) => {
      const tier = caseAttentionTier(item.category)
      return `<article class="case-row priority-${tier} ${index === this.state.selectedIndex ? 'selected' : ''}"><button class="case-open" data-action="open-case" data-case-id="${escapeHtml(item.case_id)}"><span class="case-main"><span class="customer">${escapeHtml(item.customer_label)}</span><span class="case-age">${escapeHtml(this.age(item.created_at))} waiting</span></span><span class="case-subtitle"><span class="priority-badge ${tier}">${escapeHtml(caseAttentionLabel(item.category))}</span><span class="case-category">${escapeHtml(categoryLabel(item.category))}</span><span class="case-channel">${escapeHtml(channelLabel(item.channel))}</span></span><span class="preview">${escapeHtml(item.preview)}</span><span class="open-chevron">Open case →</span></button></article>`
    }).join('')}</div>` : `<div class="empty-state"><div class="empty-icon">✓</div><h2>${this.state.connection === 'loading' ? 'Loading your inbox' : 'You are all caught up'}</h2><p>${this.state.connection === 'loading' ? 'Checking for open owner escalations.' : 'No open cases need your attention right now.'}</p></div>`
    const attention = caseAttentionCounts(items)
    const reviewCount = attention.review ? `${attention.review} ${attention.review === 1 ? 'case needs' : 'cases need'} review` : ''
    const attentionSummary = items.length ? `<div class="case-priority-summary" aria-label="Case priority summary"><strong>Needs attention</strong>${attention.urgent ? `<span class="priority-badge urgent">${attention.urgent} urgent</span>` : ''}${attention.sensitive ? `<span class="priority-badge sensitive">${attention.sensitive} sensitive</span>` : ''}${reviewCount ? `<span class="priority-badge review">${reviewCount}</span>` : ''}<small>${inbox?.has_more ? 'among shown cases' : 'across open cases'}</small></div>` : ''
    const count = inbox ? inbox.open_count : '—'
    const more = inbox?.has_more ? `<p class="more-note">Showing ${items.length} oldest open cases · ${moreCaseCount(inbox.open_count, items.length)} more not shown.</p>` : ''
    return `<section class="panel inbox-panel"><div class="section-heading"><div><p class="eyebrow">${this.state.fixtureMode ? 'Synthetic inbox' : 'Owner inbox'}</p><h1>Open cases</h1></div><div class="count-pill"><strong>${escapeHtml(count)}</strong><span>open</span></div></div>${stale}${attentionSummary}${list}${more}<div class="button-row">${button('Refresh', 'refresh-inbox')}${button('Today\'s schedule', 'show-schedule')}${items.length ? button('Open selected case', 'open-selected', { primary: true }) : ''}</div><p class="poll-note">Inbox checks every 5 seconds while visible. New cases may take time to appear.</p></section>`
  }

  private renderSchedule(): string {
    const schedule = this.state.schedule
    if (!schedule) return this.renderLoading('Loading today\'s schedule')
    const items = schedule.items
    const format = (iso: string): string => {
      const value = new Date(iso)
      if (!Number.isFinite(value.getTime())) return '--:--'
      try {
        return new Intl.DateTimeFormat(undefined, {
          hour: '2-digit', minute: '2-digit', hour12: false, timeZone: schedule.timezone,
        }).format(value)
      } catch {
        return 'Time unavailable'
      }
    }
    const rows = items.map((item) => `<article class="schedule-row"><div><strong>${escapeHtml(format(item.starts_at))} · ${escapeHtml(item.service)}</strong><span>${escapeHtml(item.staff)} · ${escapeHtml(item.customer_label)}</span></div><small>${escapeHtml(item.payment_state.replaceAll('_', ' '))}</small></article>`).join('')
    const page = `${this.state.scheduleOffset / 20 + 1}${schedule.has_more ? '+' : ''}`
    return `<section class="panel schedule-panel"><button class="text-button back-link" data-action="back-inbox">← Inbox</button><div class="section-heading"><div><p class="eyebrow">Owner program · ${escapeHtml(schedule.date)}</p><h1>Today\'s schedule</h1></div><div class="count-pill"><strong>${escapeHtml(schedule.count)}</strong><span>shown</span></div></div>${items.length ? `<div class="schedule-list">${rows}</div>` : '<div class="empty-state"><div class="empty-icon">✓</div><h2>No active bookings</h2><p>Your program is clear for this day.</p></div>'}<div class="button-row">${this.state.scheduleOffset > 0 ? button('Previous', 'schedule-previous') : ''}${schedule.has_more ? button('Next', 'schedule-next') : ''}${button('Back to inbox', 'back-inbox', { primary: true })}</div><p class="poll-note">Read-only schedule · page ${escapeHtml(page)} · payment labels never include amounts or evidence.</p></section>`
  }

  private renderCase(): string {
    const item = this.state.caseData
    if (!item) return this.renderLoading('Loading case')
    const pages = Math.max(1, Math.ceil(item.context.length / CONTEXT_PAGE_SIZE))
    const pageNumber = Number.isFinite(this.state.messagePage)
      ? Math.min(pages - 1, Math.max(0, Math.floor(this.state.messagePage)))
      : 0
    const events = messagePage(item.context, pages - 1 - pageNumber, CONTEXT_PAGE_SIZE)
    const latest = item.latest_reply ? `<div class="latest-reply"><span class="eyebrow">Latest reply</span><strong>${escapeHtml(presentReplyState(item.latest_reply.state, item.channel).label)}</strong><button class="text-button" data-action="open-latest-reply">Inspect status →</button></div>` : ''
    const stale = this.state.stale ? '<div class="stale-strip">Case changed · refresh and create a current draft before approval.</div>' : ''
    const thread = events.map((event) => `<article class="message ${escapeHtml(event.actor)}"><div class="message-meta"><strong>${escapeHtml(event.actor === 'customer' ? item.customer_label : event.actor === 'assistant' ? 'RemboAI' : 'Owner')}</strong><time>${escapeHtml(dateTime(event.created_at))}</time></div><p>${escapeHtml(event.text)}</p></article>`).join('')
    const voiceAction = this.state.fixtureMode
      ? button('Open simulated voice controls', 'open-voice-ready', { disabled: item.status !== 'open' || this.state.busy })
      : button('Record voice correction', 'start-voice', { disabled: item.status !== 'open' || this.state.busy || !this.state.sessionPresent || !this.state.glassesAvailable })
    return `<section class="panel case-panel"><button class="text-button back-link" data-action="back-inbox">← Inbox</button>${stepper(0)}<div class="section-heading"><div><p class="eyebrow">${escapeHtml(caseAttentionLabel(item.category))} · ${escapeHtml(categoryLabel(item.category))} · ${escapeHtml(channelLabel(item.channel))}</p><h1>${escapeHtml(item.customer_label)}</h1></div><span class="status-tag ${item.status === 'resolved' ? 'resolved' : ''}">${escapeHtml(caseStatusText(item.status))} · v${item.version}</span></div>${stale}<p class="issue-summary"><strong>Latest customer message</strong><span>${escapeHtml(this.caseSummary(item))}</span></p><div class="context-label"><span>Customer-visible conversation</span>${item.has_earlier ? '<strong>Earlier messages omitted</strong>' : ''}</div><div class="thread-chunk">${thread || '<p class="subtle">No visible conversation is available.</p>'}</div><div class="chunk-nav">${button('Previous messages', 'page-back', { disabled: pageNumber >= pages - 1 })}<span>Chunk ${pageNumber + 1} of ${pages} · newest first</span>${button('Next messages', 'page-next', { disabled: pageNumber <= 0 })}</div>${latest}<div class="button-row wrap">${button('Generate AI suggestion', 'generate-draft', { primary: true, disabled: item.status !== 'open' || this.state.busy })}${button('Write a reply', 'write-manually', { disabled: item.status !== 'open' || this.state.busy })}${voiceAction}${button('Resolve case', 'resolve', { disabled: item.status !== 'open' || this.state.busy })}${button('Refresh context', 'refresh-case')}</div><p class="poll-note">${this.state.fixtureMode ? 'Simulated transcript · fixture only; no microphone, ASR, backend, or message send.' : 'Voice recording starts only after your action. Drafts remain unsent until you approve exact text.'}</p></section>`
  }

  private renderVoice(): string {
    const phase = this.state.voicePhase
    const item = this.state.caseData
    if (!item) return this.renderLoading('Loading case')
    const duration = this.formatDuration(this.state.voiceDurationMs)
    if (phase === 'recording') {
      const simulated = this.state.voiceSimulation
      const hostAudio = SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED && !simulated
      return `<section class="panel voice-panel"><button class="text-button back-link" data-action="cancel-voice">← Cancel voice workflow</button><p class="eyebrow">${simulated ? 'Simulated capture · mic off' : hostAudio ? 'Simulator host microphone' : 'G2 microphone active'}</p><h1>${simulated ? 'Capture preview' : 'Recording'}</h1><div class="recording-indicator ${simulated ? 'simulated-recording' : ''}"><span class="recording-dot"></span><strong>${simulated ? 'Simulation only' : 'Microphone on'}</strong><span class="voice-duration">${duration}</span></div><p class="lead">${simulated ? 'Fixture-only display preview. No microphone or ASR is running.' : hostAudio ? 'Speak into the laptop microphone. This simulator input is not G2 hardware. Audio stays in memory.' : 'Speak a short message. Stop when you are done. The recording stays in memory and is not saved.'}</p><div class="button-row">${button(simulated ? 'Finish simulated capture' : 'Stop and transcribe', 'stop-voice', { primary: true })}${button('Cancel', 'cancel-voice')}</div><small>${simulated ? 'Synthetic fixture · no audio is captured' : hostAudio ? 'Host microphone · simulator test only' : 'Maximum 40 seconds · G2 microphone only'}</small></section>`
    }
    if (phase === 'transcript_ready') {
      const draft = this.state.draft
      const canInstruction = canUseTranscriptAsInstruction(item, draft, this.state.stale, this.state.editorText, this.state.voiceTranscript)
      const instructionWhy = !draft || draft.source !== 'ai'
        ? 'To use this as an instruction, first create an AI suggestion for this case.'
        : [...this.state.voiceTranscript].length > 300
          ? 'Instructions are limited to 300 characters. Record a shorter instruction.'
          : !canInstruction
            ? 'Refresh the case and keep a current, unedited AI suggestion before using an instruction.'
            : 'This will revise the current AI suggestion only. The transcript is not a customer reply.'
      const transcriptLabel = this.state.voiceSimulation ? 'Simulated transcript · fixture only' : SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED ? 'Host-mic transcript · not sent' : 'Transcript · not sent'
      const transcriptNote = this.state.voiceSimulation ? '<p class="warning-card">Synthetic walkthrough text · no microphone or ASR was used. This demo cannot contact customers.</p>' : ''
      const againAction = this.state.voiceSimulation ? 'start-demo-recording' : 'start-voice'
      const againLabel = this.state.voiceSimulation ? 'Start simulated capture again' : 'Record again'
      return `<section class="panel voice-panel"><button class="text-button back-link" data-action="voice-back-case">← Case</button><p class="eyebrow">${transcriptLabel}</p><h1>Choose what you meant</h1>${transcriptNote}<div class="voice-facts"><span>Captured ${duration}</span><span>${this.state.voiceSimulation ? 'Simulated' : 'Transcription'} ${this.state.voiceTranscriptionDurationMs ?? 0} ms</span></div><label for="voice-transcript">${this.state.voiceSimulation ? 'Synthetic words' : 'Recognized words'}</label><textarea id="voice-transcript" class="transcript-text" rows="6" readonly>${escapeHtml(this.state.voiceTranscript)}</textarea><div class="intent-cards"><div><h2>Use as reply</h2><p>Create an owner-authored draft from these words. Review and approve it on G2; phone editing is optional.</p>${button('Use as reply', 'use-transcript-reply', { primary: true, disabled: this.state.busy || item.status !== 'open' })}</div><div><h2>Use as instruction</h2><p>${escapeHtml(instructionWhy)}</p>${button('Use as instruction', 'use-transcript-instruction', { disabled: this.state.busy || !canInstruction })}</div></div><p class="subtle">Neither choice sends a message. The G2 review and final approval are separate actions.</p>${button(againLabel, againAction)}</section>`
    }
    if (phase === 'starting' || phase === 'stopping' || phase === 'transcribing') {
      const hostAudio = SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED && !this.state.voiceSimulation
      const label = phase === 'starting' ? hostAudio ? 'Starting host microphone' : 'Starting microphone' : phase === 'stopping' ? hostAudio ? 'Stopping host microphone' : 'Stopping microphone' : 'Transcribing'
      return `<section class="panel voice-panel"><button class="text-button back-link" data-action="cancel-voice">← Cancel</button><div class="spinner" aria-hidden="true"></div><p class="eyebrow">${phase === 'transcribing' ? 'Audio in memory only' : hostAudio ? 'Simulator host microphone' : 'G2 microphone'}</p><h1>${label}</h1><p class="subtle">${phase === 'transcribing' ? 'No automatic retry. The audio buffer is cleared when this request ends.' : 'Glance will not start recording in the background.'}</p></section>`
    }
    if (phase === 'error') {
      const retryAction = this.state.voiceSimulation ? 'start-demo-recording' : 'start-voice'
      const retryLabel = this.state.voiceSimulation ? 'Preview recording again' : 'Record again'
      const errorLabel = SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED && !this.state.voiceSimulation ? 'Simulator host mic · off' : 'Voice capture · microphone off'
      return `<section class="panel voice-panel"><button class="text-button back-link" data-action="voice-back-case">← Case</button><p class="eyebrow">${errorLabel}</p><h1>Recording stopped</h1><div class="warning-card">${escapeHtml(this.state.voiceError || 'Voice capture could not continue.')}${this.state.requestId ? `<small>Request ID: ${escapeHtml(this.state.requestId)}</small>` : ''}${this.state.retryAfter !== null ? `<small>Try again after ${this.state.retryAfter}s.</small>` : ''}</div><p class="subtle">No recording is retained. You can try again explicitly.</p>${button(retryLabel, retryAction, { primary: true, disabled: this.state.busy || (!this.state.voiceSimulation && !this.state.glassesAvailable) })}</section>`
    }
    const startAction = this.state.voiceSimulation ? 'start-demo-recording' : 'start-voice'
    const hostAudio = SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED && !this.state.voiceSimulation
    const startLabel = this.state.voiceSimulation ? 'Start simulated capture' : hostAudio ? 'Start simulator host mic' : 'Start G2 recording'
    const heading = this.state.voiceSimulation ? 'Simulated voice preview' : hostAudio ? 'Simulator host audio · not G2' : 'Owner-started voice'
    const instructions = this.state.voiceSimulation ? 'Preview only. No microphone or ASR will run.' : hostAudio ? 'The laptop microphone stays off until Start. Speak briefly, then stop on the glasses. This tests simulator host audio, not G2 hardware.' : 'The G2 microphone stays off until you choose Start. Speak briefly, stop, then choose a reply or revision instruction on the glasses.'
    return `<section class="panel voice-panel"><button class="text-button back-link" data-action="voice-back-case">← Case</button><p class="eyebrow">${heading}</p><h1>Ready to record</h1><p class="lead">${instructions}</p>${button(startLabel, startAction, { primary: true, disabled: this.state.busy || (!this.state.voiceSimulation && !this.state.glassesAvailable) })}</section>`
  }

  private renderDraft(): string {
    const draft = this.state.draft
    if (!this.state.caseData) return this.renderLoading('Loading case')
    if (this.state.manualMode && !draft) {
      return `<section class="panel editor-panel"><button class="text-button back-link" data-action="back-case">← Case</button>${stepper(1)}<p class="eyebrow">Owner-authored reply</p><h1>Write a reply</h1><p class="lead">This text will be saved as a manual draft. It will not be sent until you inspect and approve the exact text.</p><form data-form="manual-draft" class="stack"><label for="reply-editor">Customer-facing text <span class="counter">${[...this.state.editorText].length}/700</span></label><textarea id="reply-editor" data-field="editorText" maxlength="700" rows="8" placeholder="Write the reply you want the customer to receive.">${escapeHtml(this.state.editorText)}</textarea><button class="button primary wide" type="submit" ${this.state.busy ? 'disabled' : ''}>${this.state.busy ? 'Saving draft…' : 'Save manual draft'}</button></form>${this.uncertainNote('manual-draft')}</section>`
    }
    if (!draft) return this.renderLoading(this.state.busy ? 'Creating AI suggestion' : 'No saved draft')
    const expiry = new Date(draft.expires_at)
    const isExpired = !Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now()
    const source = this.state.fixtureMode ? 'Synthetic preview — not AI / not sent' : draft.source === 'ai' ? 'AI suggestion — not sent' : 'Owner-authored draft — not sent'
    const revision = draft.source === 'ai' ? `<form data-form="revise" class="stack revision-form"><label for="revision">Owner correction instruction <span class="counter">${[...this.state.revisionInstruction].length}/300</span></label><textarea id="revision" data-field="revisionInstruction" maxlength="300" rows="3" placeholder="Tell the assistant what to change. This instruction is not the customer reply.">${escapeHtml(this.state.revisionInstruction)}</textarea><button class="button" type="submit" ${this.state.busy ? 'disabled' : ''}>${this.state.busy ? 'Revising…' : 'Create revised draft'}</button></form>` : ''
    return `<section class="panel editor-panel"><button class="text-button back-link" data-action="back-case">← Case</button>${stepper(1)}<p class="eyebrow">${source}</p><h1>Review your draft</h1><div class="draft-meta"><span>Case version ${draft.based_on_version}</span><span>${isExpired ? 'Expired' : `Expires ${escapeHtml(dateTime(draft.expires_at))}`}</span></div>${this.state.stale || draft.based_on_version !== this.state.caseData.version ? '<div class="stale-strip">This draft is stale. Refresh context and create a new draft before approval.</div>' : ''}<label for="draft-editor">Full customer-facing reply <span class="counter">${[...this.state.editorText].length}/700</span></label><textarea id="draft-editor" data-field="editorText" maxlength="700" rows="9" ${isExpired ? 'disabled' : ''}>${escapeHtml(this.state.editorText)}</textarea><p class="subtle">Editing this text changes only the proposed reply. Nothing is sent automatically.</p>${revision}<div class="button-row wrap">${button('Review exact text', 'open-approval', { primary: true, disabled: isExpired || this.state.stale || this.state.busy })}${draft.source === 'ai' ? button('Save as owner-authored draft', 'save-owner-copy', { disabled: isExpired || this.state.busy }) : ''}${button('Back to case', 'back-case')}</div>${this.uncertainNote(draft.source === 'ai' ? 'ai-draft' : 'manual-draft')}</section>`
  }

  private renderApproval(): string {
    const draft = this.state.draft
    if (!draft) return this.renderLoading('No persisted draft')
    const unresolvedWarning = this.state.caseData?.latest_reply && ['queued', 'sending', 'unknown'].includes(this.state.caseData.latest_reply.state)
      ? '<div class="warning-card"><strong>Existing reply needs attention.</strong><span>Inspect its status before approving another message.</span></div>' : ''
    return `<section class="panel approval-panel"><button class="text-button back-link" data-action="back-draft">← Draft</button>${stepper(2)}<p class="eyebrow">Exact text · not sent</p><h1>Inspect the full reply</h1><p class="lead">Read every line below. This exact text will be queued if you approve.</p><label for="approval-editor">Customer-facing message</label><textarea id="approval-editor" data-field="approvalText" maxlength="1000" rows="12">${escapeHtml(this.state.approvalText)}</textarea><label class="check-row"><input type="checkbox" data-field="reviewedExactText" ${this.state.reviewedExactText ? 'checked' : ''}><span>I reviewed the complete exact customer message above.</span></label>${unresolvedWarning}<div class="button-row">${button('Approve and queue', 'approve', { primary: true, disabled: !this.state.reviewedExactText || this.state.busy || Boolean(unresolvedWarning) })}${button('Cancel', 'cancel-approval')}</div><p class="subtle">Approval creates a queued reply. It does not confirm provider acceptance or customer delivery.</p>${this.uncertainNote('approval')}${button('Check if a reply was already queued', 'recover-reply')}</section>`
  }

  private renderStatus(): string {
    const reply = this.state.reply
    const latest = this.state.caseData?.latest_reply
    const channel = this.state.caseData?.channel ?? 'telegram'
    if (!reply && latest) return `<section class="panel status-panel"><button class="text-button back-link" data-action="back-case">← Case</button>${stepper(3)}<p class="eyebrow">Reply recovery</p><h1>Checking latest reply</h1><p class="lead">The case shows a reply. Fetching its current status.</p>${button('Check status', 'open-latest-reply', { primary: true })}</section>`
    if (!reply) return `<section class="panel status-panel"><button class="text-button back-link" data-action="back-case">← Case</button>${stepper(3)}<p class="eyebrow">Reply status</p><h1>No reply status loaded</h1>${button('Recover from case', 'recover-reply', { primary: true })}</section>`
    const presentation = presentReplyState(reply.state, channel)
    const statusClass = reply.state === 'failed' || reply.state === 'unknown' ? 'danger' : reply.state === 'delivered' ? 'success' : ''
    const action = shouldPollReply(reply.state) ? 'Sending is still in progress. Status checks slow down and stop automatically.' : 'No automatic delivery claim is made.'
    return `<section class="panel status-panel"><button class="text-button back-link" data-action="back-case">← Case</button>${stepper(3)}<p class="eyebrow">${this.state.fixtureMode ? 'Synthetic reply' : 'Outbound reply'}</p><h1>Reply status</h1><div class="reply-state ${statusClass}"><span class="state-dot"></span><strong>${escapeHtml(presentation.label)}</strong></div><p class="lead">${escapeHtml(presentation.detail)}</p><dl class="status-facts"><div><dt>Updated</dt><dd>${escapeHtml(dateTime(reply.updated_at))}</dd></div><div><dt>Reply ID</dt><dd class="id-value">${escapeHtml(reply.reply_id)}</dd></div>${reply.error_category ? `<div><dt>Issue</dt><dd>${escapeHtml(reply.error_category.replaceAll('_', ' '))}</dd></div>` : ''}</dl><p class="subtle">${escapeHtml(action)}</p><div class="button-row wrap">${button('Check status', 'check-status', { primary: true })}${button('Resolve case', 'resolve', { disabled: this.state.caseData?.status === 'resolved' })}${button('Inbox', 'back-inbox')}</div></section>`
  }

  private renderResolve(): string {
    const item = this.state.caseData
    if (!item) return this.renderLoading('Loading case')
    const unknown = item.latest_reply?.state === 'unknown'
    const warning = unknown ? `<div class="warning-card strong-warning"><strong>The customer may or may not have received this reply.</strong><span>It will not be resent automatically. Acknowledge this uncertainty only if you want to resolve anyway.</span><label class="check-row"><input type="checkbox" data-field="acknowledgedUnknown" ${this.state.acknowledgedUnknown ? 'checked' : ''}><span>I understand and acknowledge the uncertain send.</span></label></div>` : ''
    const queued = item.latest_reply?.state === 'queued' ? '<p class="subtle">Resolving will cancel the queued reply before dispatch. It will not be sent.</p>' : ''
    const sending = item.latest_reply?.state === 'sending' ? '<div class="warning-card"><strong>Reply is sending.</strong><span>Wait for its outcome before resolving.</span></div>' : ''
    const resolved = item.status === 'resolved'
    return `<section class="panel resolve-panel"><button class="text-button back-link" data-action="back-case">← Case</button><p class="eyebrow">Owner action</p><h1>${resolved ? 'Case resolved' : 'Resolve this case?'}</h1><p class="lead">Resolving records that you have closed this escalation. Sending a reply and resolving the case are separate actions.</p>${warning}${queued}${sending}${resolved ? '<div class="success-card">This case is marked resolved. Payment status is unchanged.</div>' : `<form data-form="resolve" class="stack"><label for="resolve-reason">Reason</label><select id="resolve-reason" data-field="resolveReason">${this.options.resolveReasons.map((reason) => `<option value="${reason.value}" ${reason.value === this.state.resolveReason ? 'selected' : ''}>${reason.label}</option>`).join('')}</select>${this.state.resolveReason === 'other' ? `<label for="resolve-note">Short note (optional)</label><textarea id="resolve-note" data-field="resolveNote" maxlength="200" rows="3">${escapeHtml(this.state.resolveNote)}</textarea>` : ''}<div class="button-row"><button class="button primary" type="submit" ${this.state.busy || Boolean(sending) || (unknown && !this.state.acknowledgedUnknown) ? 'disabled' : ''}>${this.state.busy ? 'Resolving…' : 'Confirm resolution'}</button>${button('Cancel', 'cancel-resolve')}</div></form>`}</section>`
  }

  private renderLoading(title: string): string {
    return `<section class="panel loading-panel"><div class="spinner" aria-hidden="true"></div><h1>${escapeHtml(title)}</h1><p class="subtle">Waiting for the backend response.</p>${this.state.busy ? '' : button('Back to case', 'back-case')}</section>`
  }

  private scheduleTime(iso: string, timeZone: string): string {
    const value = new Date(iso)
    if (!Number.isFinite(value.getTime())) return '--:--'
    try {
      return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(value)
    } catch {
      return '--:--'
    }
  }

  private lensView(): LensView {
    const state = this.state
    const item = state.caseData
    const plain = (text: string, width = 38, max = 4): LensLine[] => wrapText(text, width, max).map((line) => ({ text: line }))
    switch (state.screen) {
      case 'pair':
        return { title: 'Pair device', meta: '', lines: plain('Enter the 12-character code from your Telegram owner chat on the phone.'), actions: [], hint: 'Waiting for the pairing code' }
      case 'inbox': {
        const items = state.inbox?.items ?? []
        const lines = items.length
          ? items.slice(0, 4).map((entry, index): LensLine => {
              const name = [...entry.customer_label].slice(0, 13).join('').padEnd(14)
              const tier = caseAttentionTier(entry.category).padEnd(10)
              const age = this.age(entry.created_at).padStart(4)
              return { text: `${index === state.selectedIndex ? '>' : ' '} ${name}${tier}${age}`, active: index === state.selectedIndex }
            })
          : [{ text: 'All caught up' }]
        return { title: 'Inbox', meta: `${state.inbox?.open_count ?? 0} open`, lines, actions: [], hint: 'Swipe to browse. Click to open.' }
      }
      case 'schedule': {
        const schedule = state.schedule
        const lines = schedule?.items.length
          ? schedule.items.slice(0, 4).map((entry): LensLine => ({ text: `${this.scheduleTime(entry.starts_at, schedule.timezone)}  ${[...entry.service].slice(0, 22).join('')}` }))
          : [{ text: schedule ? 'No active bookings' : 'Loading schedule' }]
        return { title: 'Schedule', meta: schedule?.date ?? '', lines, actions: [], hint: 'Swipe to page. Read-only.' }
      }
      case 'case':
        if (!item) return { title: 'Case', meta: '', lines: [{ text: 'Loading case' }], actions: [], hint: '' }
        return { title: [...item.customer_label].slice(0, 18).join(''), meta: `v${item.version}`, lines: plain(this.caseSummary(item)), actions: ['Suggest', 'Reply', 'Voice', 'Resolve'], hint: '' }
      case 'voice': {
        const phase = state.voicePhase
        if (phase === 'recording') return { title: 'Voice', meta: this.formatDuration(state.voiceDurationMs), lines: [{ text: 'Recording' }], actions: ['Stop', 'Cancel'], hint: '' }
        if (phase === 'transcript_ready') return { title: 'Voice', meta: 'not sent', lines: plain(state.voiceTranscript, 38, 3), actions: ['Reply', 'Instruct'], hint: '' }
        if (phase === 'error') return { title: 'Voice', meta: '', lines: plain(state.voiceError || 'Recording stopped'), actions: [], hint: 'Microphone off' }
        if (phase === 'idle') return { title: 'Voice', meta: '', lines: [{ text: 'Ready to record' }], actions: ['Start'], hint: '' }
        return { title: 'Voice', meta: '', lines: [{ text: phase === 'transcribing' ? 'Transcribing' : 'Working' }], actions: [], hint: 'Microphone off' }
      }
      case 'draft':
        return { title: 'Draft', meta: 'not sent', lines: plain(state.editorText || 'No draft yet'), actions: ['Review', 'Back'], hint: '' }
      case 'approval':
        return { title: 'Exact text', meta: 'not sent', lines: plain(state.approvalText || 'No draft yet'), actions: ['Approve', 'Cancel'], hint: '' }
      case 'status': {
        const reply = state.reply
        return { title: 'Reply status', meta: '', lines: reply ? plain(presentReplyState(reply.state, item?.channel ?? 'telegram').label) : [{ text: 'No status loaded' }], actions: [], hint: 'Click to check status' }
      }
      default:
        return { title: 'Resolve', meta: '', lines: plain('Close this escalation?'), actions: ['Confirm', 'Cancel'], hint: '' }
    }
  }

  private renderLens(): string {
    const view = this.lensView()
    const count = view.actions.length
    const raw = Number.isFinite(this.state.focusedAction) ? Math.floor(this.state.focusedAction) : 0
    const focus = count ? ((raw % count) + count) % count : -1
    const lines = view.lines.map((line) => `<div class="lens-line${line.active ? ' active' : ''}">${escapeHtml(line.text) || '&nbsp;'}</div>`).join('')
    const footer = count
      ? `<div class="lens-actions">${view.actions.map((action, index) => `<span class="lens-action${index === focus ? ' focus' : ''}">${escapeHtml(action)}</span>`).join('')}</div>`
      : `<div class="lens-hint">${escapeHtml(view.hint)}</div>`
    return `<div class="lens-wrap"><div class="lens" role="img" aria-label="${escapeHtml(`Glasses display: ${view.title}`)}"><div class="lens-head"><span>${escapeHtml(view.title)}</span><span>${escapeHtml(view.meta)}</span></div><div class="lens-body">${lines}</div>${footer}</div><p class="lens-caption"><span>Glasses view</span><span>576 × 288, illustrative</span></p></div>`
  }

  private connectionLabel(): string {
    if (this.state.fixtureMode) return 'Development fixture mode'
    if (!this.state.sessionPresent) return 'Not paired'
    if (this.state.connection === 'connected') return 'Connected'
    if (this.state.connection === 'offline') return 'Offline'
    if (this.state.connection === 'loading') return 'Connecting'
    if (this.state.connection === 'reconnecting') return 'Reconnecting'
    return this.state.sessionPresent ? 'Ready' : 'Not paired'
  }

  private age(iso: string): string {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000))
    if (minutes < 1) return 'just now'
    if (minutes < 60) return `${minutes}m`
    if (minutes < 1_440) return `${Math.floor(minutes / 60)}h`
    return `${Math.floor(minutes / 1_440)}d`
  }

  private caseSummary(item: CaseData): string {
    const lastCustomer = [...item.context].reverse().find((message) => message.actor === 'customer')
    return lastCustomer?.text ?? 'A customer request needs your attention.'
  }

  private uncertainNote(scope: string, voiceDerived = false): string {
    return this.options.uncertainNote(scope, voiceDerived)
  }

  private canRetrySameAction(): boolean {
    return this.options.canRetrySameAction()
  }

  private formatDuration(milliseconds: number): string {
    const seconds = Math.min(40, Math.max(0, Math.floor(milliseconds / 1_000)))
    return `00:${String(seconds).padStart(2, '0')}`
  }
}

export function renderPhoneUI(state: PhoneUiState, options: PhoneUiOptions): string {
  return new PhoneUiRenderer(state, options).renderScreen()
}
