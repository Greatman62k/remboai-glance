import { SessionStore } from './session.ts'
import {
  isAttentionData, isCaseData, isCaseStatusData, isDraftData, isInboxData,
  isReplyData, isReplyResult, isResolveResult, isScheduleData, isSessionData,
} from './api-validation.ts'
import type {
  ApiEnvelope,
  ApiErrorEnvelope,
  AttentionData,
  CaseData,
  CaseStatusData,
  DraftData,
  InboxData,
  ReplyData,
  ReplyResult,
  ResolveRequest,
  ResolveResult,
  ScheduleData,
  SessionData,
  TranscriptionData,
} from './types.ts'
import { runtimeMetrics } from './runtime-metrics.ts'

export type FetchLike = typeof fetch

export interface RequestOptions {
  body?: unknown
  rawBody?: BodyInit
  contentType?: string
  idempotencyKey?: string
  signal?: AbortSignal
  timeoutMs?: number
  timeoutCode?: string
  authenticated?: boolean
  polling?: boolean
  /** Send If-None-Match once the server has given an ETag for this path, and reuse the body on 304. */
  conditional?: boolean
}

export interface GlanceApi {
  exchangePairing(code: string, deviceLabel: string, signal?: AbortSignal): Promise<SessionData>
  revokeCurrentSession(signal?: AbortSignal): Promise<void>
  getInbox(signal?: AbortSignal, polling?: boolean): Promise<InboxData>
  getAttention(limit?: number, signal?: AbortSignal, polling?: boolean): Promise<AttentionData>
  getSchedule(limit?: number, offset?: number, signal?: AbortSignal, polling?: boolean): Promise<ScheduleData>
  getCase(caseId: string, signal?: AbortSignal): Promise<CaseData>
  getCaseStatus(caseId: string, signal?: AbortSignal, polling?: boolean): Promise<CaseStatusData>
  createDraft(caseId: string, expectedVersion: number, key: string, signal?: AbortSignal): Promise<DraftData>
  createManualDraft(caseId: string, expectedVersion: number, text: string, key: string, signal?: AbortSignal): Promise<DraftData>
  reviseDraft(caseId: string, draftId: string, expectedVersion: number, instruction: string, key: string, signal?: AbortSignal): Promise<DraftData>
  approveReply(caseId: string, expectedVersion: number, draftId: string, text: string, key: string, signal?: AbortSignal): Promise<ReplyResult>
  getReply(replyId: string, signal?: AbortSignal, polling?: boolean): Promise<ReplyData>
  resolveCase(caseId: string, body: ResolveRequest, signal?: AbortSignal): Promise<ResolveResult>
  transcribeAudio(pcm: Uint8Array, signal?: AbortSignal): Promise<TranscriptionData>
}

const ERROR_COPY: Record<string, string> = {
  invalid_pairing_code: 'That code is invalid, expired, or already used. Request a fresh code in Telegram.',
  rate_limited: 'Too many requests. Wait briefly, then try again.',
  invalid_session: 'Your session is no longer valid. Pair this device again.',
  session_expired: 'Your session expired. Pair this device again.',
  session_revoked: 'This device was revoked. Pair it again if you still have access.',
  owner_not_authorized: 'The owner no longer has access to this salon. Contact the owner or pair again.',
  case_not_found: 'This case is unavailable. Refresh the inbox.',
  reply_not_found: 'This reply is unavailable. Refresh the case.',
  stale_case_version: 'The case changed. Refresh its context before continuing.',
  draft_expired: 'This draft expired. Review the current case and save a new draft.',
  draft_consumed: 'This draft has already been approved.',
  draft_superseded: 'A newer draft replaced this one.',
  draft_rejected: 'The suggestion could not pass safety checks. Write a manual reply instead.',
  draft_timeout: 'The suggestion took too long. You can start a new attempt or write a reply manually.',
  instruction_conflicts_with_record: 'That instruction conflicts with a recorded business fact. Review the case and try a different instruction.',
  invalid_text: 'Check the text length and remove unsupported control characters.',
  invalid_request: 'The request could not be validated. Review the fields and try again.',
  idempotency_conflict: 'This action key was already used for different content. Do not submit a second reply.',
  request_in_progress: 'This action is still processing. Wait, then retry the same action.',
  unresolved_reply_exists: 'A reply is already queued or unresolved for this case. Inspect its status before taking another action.',
  multiple_unresolved_replies: 'The case has conflicting reply records and needs owner review.',
  reply_still_sending: 'The reply is still being submitted. Wait for its outcome before resolving.',
  unknown_reply_requires_acknowledgement: 'The customer may already have received this reply. Review the warning and acknowledge explicitly before resolving.',
  no_unknown_reply: 'There is no uncertain reply to acknowledge. Refresh the case.',
  owner_channel_required: 'Pairing and device revocation are managed through the authenticated Telegram owner channel.',
  not_found: 'This Glance route is currently unavailable.',
  draft_unavailable: 'Draft generation is temporarily unavailable. Your current draft is still available.',
  reply_unavailable: 'The reply was not confirmed. Check the case status before retrying.',
  invalid_content_type: 'The audio format was not accepted. Record a new voice note and try again.',
  empty_audio: 'No audio was captured. Start recording and speak briefly before stopping.',
  invalid_audio: 'The audio could not be read. Record again from the G2 microphone.',
  audio_too_large: 'The recording is longer than the 40-second limit. Record a shorter message.',
  transcription_disabled: 'Voice transcription is currently unavailable for this salon.',
  transcription_unavailable: 'Voice transcription is temporarily unavailable. You can try a new recording later.',
  transcription_timeout: 'Transcription took too long. The audio was cleared; record again when ready.',
  empty_transcript: 'No speech was recognized. Try recording again in a quieter place.',
  network_error: 'Network unavailable. Your current view may be stale.',
  request_timeout: 'The request timed out. Check server state before repeating an action.',
  request_cancelled: 'The request was cancelled.',
  invalid_response: 'The server returned an unreadable response.',
  microphone_unavailable: 'The G2 microphone could not start. Check microphone permission and glasses connection.',
  audio_stream_interrupted: 'The G2 audio stream stopped unexpectedly. Record the message again.',
}

export class ApiError extends Error {
  readonly name = 'ApiError'
  readonly code: string
  readonly status: number
  readonly requestId: string | null
  readonly retryAfterSeconds: number | null
  readonly uncertain: boolean

  constructor(
    code: string,
    status: number,
    message: string,
    requestId: string | null = null,
    retryAfterSeconds: number | null = null,
    uncertain = false,
  ) {
    super(message)
    this.code = code
    this.status = status
    this.requestId = requestId
    this.retryAfterSeconds = retryAfterSeconds
    this.uncertain = uncertain
  }
}

export function userMessageForError(code: string): string {
  return ERROR_COPY[code] ?? 'The request could not be completed. Use the request ID if you need support.'
}

const MAX_RETRY_AFTER_SECONDS = 3_600

export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(seconds))
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp)
    ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, Math.ceil((timestamp - now) / 1000)))
    : null
}

function requestIdFrom(body: ApiErrorEnvelope | null, header: string | null): string | null {
  const value = header || body?.request_id
  return typeof value === 'string' && value.length <= 100 ? value : null
}

const MAX_API_RESPONSE_BYTES = 1_000_000

function abortException(): Error {
  const error = new Error('The request was aborted.')
  error.name = 'AbortError'
  return error
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortException())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortException())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

async function readResponseText(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await abortable(response.text(), signal)
    if (new TextEncoder().encode(text).byteLength > MAX_API_RESPONSE_BYTES) {
      throw new Error('API response exceeded the size limit.')
    }
    return text
  }

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const result = await abortable(reader.read(), signal)
      if (result.done) break
      totalBytes += result.value.byteLength
      if (totalBytes > MAX_API_RESPONSE_BYTES) {
        void reader.cancel()
        throw new Error('API response exceeded the size limit.')
      }
      chunks.push(result.value)
    }
  } catch (error) {
    void reader.cancel()
    throw error
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(body)
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class GlanceApiClient {
  private readonly baseUrl: string
  private readonly sessions: SessionStore
  private readonly fetcher: FetchLike
  private readonly defaultTimeoutMs: number

  constructor(
    baseUrl: string,
    sessions: SessionStore,
    fetcher: FetchLike = fetch,
    defaultTimeoutMs = 8_000,
  ) {
    this.baseUrl = baseUrl
    this.sessions = sessions
    this.fetcher = fetcher
    this.defaultTimeoutMs = defaultTimeoutMs
  }

  exchangePairing(code: string, deviceLabel: string, signal?: AbortSignal): Promise<SessionData> {
    return this.request<SessionData>('POST', '/pairing/exchange', {
      body: { code, device_label: deviceLabel },
      authenticated: false,
      signal,
    }, isSessionData)
  }

  async revokeCurrentSession(signal?: AbortSignal): Promise<void> {
    try {
      await this.request<void>('DELETE', '/sessions/current', { signal })
    } finally {
      this.validators.clear()
    }
    this.sessions.clear()
  }

  getInbox(signal?: AbortSignal, polling = false): Promise<InboxData> {
    return this.request<InboxData>('GET', '/inbox?limit=20', { signal, polling, conditional: true }, isInboxData)
  }

  getAttention(limit = 50, signal?: AbortSignal, polling = false): Promise<AttentionData> {
    const boundedLimit = Math.min(50, Math.max(1, Math.floor(limit)))
    return this.request<AttentionData>('GET', `/attention?limit=${boundedLimit}`, { signal, polling }, isAttentionData)
  }

  getSchedule(limit = 20, offset = 0, signal?: AbortSignal, polling = false): Promise<ScheduleData> {
    const boundedLimit = Math.min(50, Math.max(1, Math.floor(limit)))
    const boundedOffset = Math.min(1000, Math.max(0, Math.floor(offset)))
    return this.request<ScheduleData>(
      'GET',
      `/schedule?limit=${boundedLimit}&offset=${boundedOffset}`,
      { signal, polling, conditional: true },
      isScheduleData,
    )
  }

  getCase(caseId: string, signal?: AbortSignal): Promise<CaseData> {
    return this.request<CaseData>(
      'GET',
      `/cases/${encodeURIComponent(caseId)}`,
      { signal },
      isCaseData,
    )
  }

  getCaseStatus(caseId: string, signal?: AbortSignal, polling = true): Promise<CaseStatusData> {
    return this.request<CaseStatusData>(
      'GET',
      `/cases/${encodeURIComponent(caseId)}/status`,
      { signal, polling },
      isCaseStatusData,
    )
  }

  createDraft(caseId: string, expectedVersion: number, key: string, signal?: AbortSignal): Promise<DraftData> {
    return this.request<DraftData>('POST', `/cases/${encodeURIComponent(caseId)}/drafts`, {
      body: { expected_version: expectedVersion },
      idempotencyKey: key,
      timeoutMs: 15_000,
      signal,
    }, isDraftData)
  }

  createManualDraft(caseId: string, expectedVersion: number, text: string, key: string, signal?: AbortSignal): Promise<DraftData> {
    return this.request<DraftData>('POST', `/cases/${encodeURIComponent(caseId)}/drafts/manual`, {
      body: { expected_version: expectedVersion, text },
      idempotencyKey: key,
      signal,
    }, isDraftData)
  }

  reviseDraft(caseId: string, draftId: string, expectedVersion: number, instruction: string, key: string, signal?: AbortSignal): Promise<DraftData> {
    return this.request<DraftData>(
      'POST',
      `/cases/${encodeURIComponent(caseId)}/drafts/${encodeURIComponent(draftId)}/revise`,
      {
        body: { expected_version: expectedVersion, instruction },
        idempotencyKey: key,
        timeoutMs: 15_000,
        signal,
      },
      isDraftData,
    )
  }

  approveReply(caseId: string, expectedVersion: number, draftId: string, text: string, key: string, signal?: AbortSignal): Promise<ReplyResult> {
    return this.request<ReplyResult>('POST', `/cases/${encodeURIComponent(caseId)}/replies`, {
      body: { expected_version: expectedVersion, draft_id: draftId, text },
      idempotencyKey: key,
      signal,
    }, isReplyResult)
  }

  getReply(replyId: string, signal?: AbortSignal, polling = false): Promise<ReplyData> {
    return this.request<ReplyData>('GET', `/replies/${encodeURIComponent(replyId)}`, { signal, polling }, isReplyData)
  }

  resolveCase(caseId: string, body: ResolveRequest, signal?: AbortSignal): Promise<ResolveResult> {
    return this.request<ResolveResult>('POST', `/cases/${encodeURIComponent(caseId)}/resolve`, {
      body,
      signal,
    }, isResolveResult)
  }

  async transcribeAudio(pcm: Uint8Array, signal?: AbortSignal): Promise<TranscriptionData> {
    if (pcm.byteLength === 0) throw new ApiError('empty_audio', 400, userMessageForError('empty_audio'))
    if (pcm.byteLength % 2 !== 0) throw new ApiError('invalid_audio', 422, userMessageForError('invalid_audio'))
    if (pcm.byteLength > 1_280_000) throw new ApiError('audio_too_large', 413, userMessageForError('audio_too_large'))
    const uploadCopy = new Uint8Array(pcm.byteLength)
    uploadCopy.set(pcm)
    let result: unknown
    try {
      result = await this.request<unknown>('POST', '/transcriptions', {
        rawBody: uploadCopy.buffer as ArrayBuffer,
        contentType: 'application/octet-stream',
        timeoutMs: 20_000,
        timeoutCode: 'transcription_timeout',
        signal,
      })
    } finally {
      uploadCopy.fill(0)
    }
    if (!result || typeof result !== 'object') {
      throw new ApiError('invalid_response', 200, 'The server returned an unreadable response.')
    }
    const value = result as Partial<TranscriptionData>
    if (typeof value.transcript !== 'string' || value.transcript.length === 0 || value.transcript.length > 500 ||
        typeof value.duration_ms !== 'number' || !Number.isFinite(value.duration_ms) || value.duration_ms < 0) {
      throw new ApiError('invalid_response', 200, 'The server returned an unreadable response.')
    }
    return { transcript: value.transcript, duration_ms: value.duration_ms }
  }

  /** Last validated body per conditional GET path, bound to the token that fetched it. */
  private readonly validators = new Map<string, { token: string; etag: string; data: unknown }>()

  /** Drop cached response bodies (they can contain customer messages). */
  forgetCachedResponses(): void { this.validators.clear() }

  private async request<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
    validate?: (value: unknown) => value is T,
  ): Promise<T> {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    try {
      return await this.performRequest<T>(method, path, options, validate)
    } finally {
      const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
      runtimeMetrics.apiRequest(endedAt - startedAt, Boolean(options.polling))
    }
  }

  private async performRequest<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
    validate?: (value: unknown) => value is T,
  ): Promise<T> {
    const authenticated = options.authenticated !== false
    const session = authenticated ? this.sessions.load() : null
    if (authenticated && !session) {
      throw new ApiError('session_expired', 401, userMessageForError('session_expired'))
    }

    const headers = new Headers({ Accept: 'application/json' })
    if (options.body !== undefined) headers.set('Content-Type', 'application/json')
    if (options.rawBody !== undefined && options.contentType) headers.set('Content-Type', options.contentType)
    if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey)
    if (session) headers.set('Authorization', `Bearer ${session.access_token}`)
    const validatorKey = options.conditional && method === 'GET' && session ? path : null
    const cached = validatorKey ? this.validators.get(validatorKey) : undefined
    const usable = cached && session && cached.token === session.access_token ? cached : undefined
    if (usable) headers.set('If-None-Match', usable.etag)

    const controller = new AbortController()
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const abortFromCaller = () => controller.abort()
    if (options.signal?.aborted) controller.abort()
    else options.signal?.addEventListener('abort', abortFromCaller, { once: true })

    try {
      const response = await abortable(
        this.fetcher(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
          method,
          headers,
          body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
          signal: controller.signal,
          cache: 'no-store',
          credentials: 'omit',
        }),
        controller.signal,
      )

      if (response.status === 304 && usable) {
        runtimeMetrics.conditionalHit()
        // The body is unchanged. Hand out a copy: callers mutate what they receive.
        return structuredClone(usable.data) as T
      }

      const requestIdHeader = response.headers.get('X-Request-ID')
      const retryAfter = parseRetryAfter(response.headers.get('Retry-After'))
      let payload: ApiEnvelope<T> | ApiErrorEnvelope | null = null
      if (response.status !== 204) {
        let bodyText: string
        try {
          bodyText = await readResponseText(response, controller.signal)
        } catch (error) {
          if (timedOut || options.signal?.aborted) throw error
          if (response.ok) {
            throw new ApiError(
              'invalid_response', response.status, userMessageForError('invalid_response'),
              requestIdHeader, null, Boolean(options.idempotencyKey),
            )
          }
          bodyText = ''
        }
        if (bodyText) {
          try {
            payload = JSON.parse(bodyText) as ApiEnvelope<T> | ApiErrorEnvelope
          } catch {
            payload = null
          }
        }
      }

      if (!response.ok) {
        const errorPayload = isRecordLike(payload) ? payload as ApiErrorEnvelope : null
        const code = typeof errorPayload?.error?.code === 'string'
          ? errorPayload.error.code
          : `http_${response.status}`
        if (authenticated && (response.status === 401 || response.status === 403)) {
          this.sessions.clear()
          this.validators.clear()
        }
        throw new ApiError(
          code,
          response.status,
          userMessageForError(code),
          requestIdFrom(errorPayload, requestIdHeader),
          retryAfter,
          response.status >= 500,
        )
      }

      if (response.status === 204) {
        if (options.idempotencyKey) {
          throw new ApiError(
            'invalid_response', response.status, userMessageForError('invalid_response'),
            requestIdHeader, null, true,
          )
        }
        return undefined as T
      }

      const envelope = isRecordLike(payload) && Object.prototype.hasOwnProperty.call(payload, 'data')
        ? payload as unknown as ApiEnvelope<unknown>
        : null
      if (!envelope || (validate && !validate(envelope.data))) {
        throw new ApiError(
          'invalid_response', response.status, userMessageForError('invalid_response'),
          requestIdHeader, null, Boolean(options.idempotencyKey),
        )
      }
      if (validatorKey && session) {
        const etag = response.headers.get('ETag')
        if (etag) {
          if (this.validators.size >= 24 && !this.validators.has(validatorKey)) {
            const oldest = this.validators.keys().next().value
            if (oldest !== undefined) this.validators.delete(oldest)
          }
          this.validators.set(validatorKey, { token: session.access_token, etag, data: structuredClone(envelope.data) })
        } else {
          this.validators.delete(validatorKey)
        }
      }
      return envelope.data as T
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (timedOut) {
        const code = options.timeoutCode ?? 'request_timeout'
        throw new ApiError(code, 0, userMessageForError(code), null, null, true)
      }
      if (options.signal?.aborted) {
        throw new ApiError(
          'request_cancelled', 0, 'The request was cancelled.', null, null,
          Boolean(options.idempotencyKey),
        )
      }
      throw new ApiError(
        'network_error', 0, 'Network unavailable. Your current view may be stale.',
        null, null, true,
      )
    } finally {
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', abortFromCaller)
    }
  }
}
