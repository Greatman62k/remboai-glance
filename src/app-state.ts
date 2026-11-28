import type { AppStateView } from './state-view.ts'

export interface AppState extends AppStateView {
  code: string
  manualMode: boolean
  inboxStale: boolean
  newCaseAvailable: boolean
  busyAction: string
  replyId: string | null
  autoPolls: number
  acknowledgedUnknown: boolean
  reviewedExactText: boolean
  approvalPage: number
  approvalProgress: number
  approvalStage: 'review' | 'confirm'
  glassesAvailable: boolean
  glassesStatus: string
  voicePhase: 'idle' | 'starting' | 'recording' | 'stopping' | 'transcribing' | 'transcript_ready' | 'error'
  voiceDurationMs: number
  voiceLevels: number[]
  /** The last revoke could not reach the server, so the device offers a local-only removal. */
  revokeFailed: boolean
  voiceTranscriptionDurationMs: number | null
  voiceTranscript: string
  voiceSimulation: boolean
  voiceError: string
}
/** A pristine value that each controller instance clones for its own mutable state. */
export const EMPTY_APP_STATE: AppState = {
  screen: 'pair',
  fixtureMode: false,
  connection: 'loading',
  sessionPresent: false,
  salonName: '',
  inbox: null,
  schedule: null,
  scheduleOffset: 0,
  inboxStale: false,
  newCaseAvailable: false,
  selectedIndex: 0,
  caseData: null,
  stale: false,
  messagePage: 0,
  messageTextPage: 0,
  draft: null,
  editorText: '',
  revisionInstruction: '',
  approvalText: '',
  reviewedExactText: false,
  approvalPage: 0,
  approvalProgress: 0,
  approvalStage: 'review',
  draftPage: 0,
  transcriptPage: 0,
  reply: null,
  busy: false,
  busyAction: '',
  error: '',
  errorCode: null,
  requestId: null,
  retryAfter: null,
  message: '',
  resolveReason: 'handled_in_person',
  resolveNote: '',
  acknowledgedUnknown: false,
  focusedAction: 0,
  code: '',
  manualMode: false,
  replyId: null,
  autoPolls: 0,
  glassesAvailable: false,
  glassesStatus: 'Connecting to the Even Hub bridge…',
  voicePhase: 'idle',
  voiceDurationMs: 0,
  voiceLevels: [],
  revokeFailed: false,
  voiceTranscriptionDurationMs: null,
  voiceTranscript: '',
  voiceSimulation: false,
  voiceError: '',
}
