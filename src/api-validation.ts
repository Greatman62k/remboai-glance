import type {
  AttentionData,
  CaseData,
  CaseStatusData,
  DraftData,
  InboxData,
  ReplyData,
  ReplyResult,
  ResolveResult,
  ScheduleData,
  SessionData,
} from './types.ts'

/** Runtime guards for data crossing the untrusted HTTP boundary. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown, maxLength = 20_000): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength
}

/** Display-only text may legitimately be empty (media-only message, unnamed staff). */
function isText(value: unknown, maxLength = 20_000): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isNullableString(value: unknown, maxLength = 20_000): value is string | null {
  return value === null || isString(value, maxLength)
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isDateTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64) return false
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12) return false
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (day < 1 || day > daysInMonth[month - 1]) return false

  if (match[4] !== undefined) {
    const hour = Number(match[4])
    const minute = Number(match[5])
    const second = Number(match[6])
    if (hour > 23 || minute > 59 || second > 59) return false
  }
  // Date.parse alone normalizes impossible dates such as February 30. The
  // explicit calendar checks above prevent malformed backend dates being
  // accepted and later displayed as a different appointment day.
  return Number.isFinite(Date.parse(value))
}

/** An expiry must be a full instant: a bare date would silently mean UTC midnight. */
function isInstant(value: unknown): value is string {
  return isDateTime(value) && value.includes('T')
}

function isNullableDateTime(value: unknown): value is string | null {
  return value === null || isDateTime(value)
}

function isChannel(value: unknown): value is 'telegram' | 'whatsapp' {
  return value === 'telegram' || value === 'whatsapp'
}

function isTimeZone(value: unknown): value is string {
  if (!isString(value, 100)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function isReplyState(value: unknown): boolean {
  return ['queued', 'sending', 'submitted', 'delivered', 'failed', 'unknown', 'cancelled'].includes(String(value))
}

function isDeliveryState(value: unknown): boolean {
  return value === 'unsupported' || value === 'unconfirmed' || value === 'confirmed'
}

export function isSessionData(value: unknown): value is SessionData {
  return isRecord(value) && isString(value.access_token, 8_192) && isInstant(value.expires_at) &&
    isRecord(value.salon) && isString(value.salon.name, 200)
}

export function isInboxData(value: unknown): value is InboxData {
  return isRecord(value) && Array.isArray(value.items) && value.items.length <= 100 &&
    value.items.every((item) => isRecord(item) &&
      isString(item.case_id, 128) && isInteger(item.version) && isString(item.status, 32) &&
      isString(item.category, 64) && isDateTime(item.created_at) &&
      isText(item.customer_label, 200) && isChannel(item.channel) && isText(item.preview)) &&
    isInteger(value.open_count) && typeof value.has_more === 'boolean' && isNullableString(value.next_cursor, 500)
}

export function isAttentionData(value: unknown): value is AttentionData {
  return isRecord(value) && Array.isArray(value.items) && value.items.length <= 100 &&
    value.items.every((item) => isRecord(item) &&
      isString(item.attention_id, 128) && isString(item.kind, 64) && isString(item.priority, 32) &&
      isString(item.state, 32) && isString(item.title, 500) && isText(item.summary) &&
      isDateTime(item.created_at) && (item.expires_at === null || isInstant(item.expires_at)) &&
      isNullableString(item.case_id, 128) && isNullableString(item.resource_id, 128) &&
      isString(item.action, 64)) &&
    isInteger(value.count) && typeof value.has_more === 'boolean' && isNullableString(value.next_cursor, 500)
}

export function isScheduleData(value: unknown): value is ScheduleData {
  return isRecord(value) && isDateTime(value.date) && isTimeZone(value.timezone) &&
    Array.isArray(value.items) && value.items.length <= 100 &&
    value.items.every((item) => isRecord(item) &&
      isString(item.booking_id, 128) && isString(item.status, 32) &&
      isText(item.customer_label, 200) && isText(item.service, 500) &&
      isText(item.staff, 200) && isDateTime(item.starts_at) && isDateTime(item.ends_at) &&
      isString(item.payment_state, 40)) &&
    isInteger(value.count) && typeof value.has_more === 'boolean' &&
    (value.next_offset === null || isInteger(value.next_offset))
}

function isLatestReply(value: unknown): boolean {
  return isRecord(value) && isString(value.reply_id, 128) && isReplyState(value.state) &&
    isDateTime(value.updated_at) && isDeliveryState(value.delivery) &&
    isNullableString(value.error_category, 100) && isNullableDateTime(value.submitted_at) &&
    isNullableDateTime(value.delivered_at)
}

export function isCaseData(value: unknown): value is CaseData {
  return isRecord(value) && isString(value.case_id, 128) && isInteger(value.version) &&
    isString(value.status, 32) && isString(value.category, 64) && isChannel(value.channel) &&
    isText(value.customer_label, 200) &&
    (value.latest_reply === null || isLatestReply(value.latest_reply)) &&
    typeof value.has_earlier === 'boolean' && Array.isArray(value.context) && value.context.length <= 100 &&
    value.context.every((message) => isRecord(message) && isInteger(message.sequence) &&
      ['customer', 'assistant', 'owner'].includes(String(message.actor)) &&
      isText(message.text) && isDateTime(message.created_at))
}

export function isCaseStatusData(value: unknown): value is CaseStatusData {
  return isRecord(value) && isString(value.case_id, 128) && isString(value.status, 32) &&
    isInteger(value.version) && (value.latest_reply === null ||
      (isRecord(value.latest_reply) && isString(value.latest_reply.reply_id, 128) &&
        isReplyState(value.latest_reply.state) && isDateTime(value.latest_reply.updated_at))) &&
    isDateTime(value.case_updated_at)
}

export function isDraftData(value: unknown): value is DraftData {
  return isRecord(value) && isString(value.draft_id, 128) && isInteger(value.based_on_version) &&
    isString(value.text) && (value.source === 'ai' || value.source === 'owner') && isInstant(value.expires_at)
}

export function isReplyResult(value: unknown): value is ReplyResult {
  return isRecord(value) && isString(value.reply_id, 128) && value.state === 'queued' &&
    isInteger(value.case_version)
}

export function isReplyData(value: unknown): value is ReplyData {
  return isRecord(value) && isString(value.reply_id, 128) && isString(value.case_id, 128) &&
    isReplyState(value.state) && isDeliveryState(value.delivery) &&
    isNullableString(value.error_category, 100) && isDateTime(value.created_at) &&
    isDateTime(value.updated_at) && isNullableDateTime(value.submitted_at) &&
    isNullableDateTime(value.delivered_at) && isNullableDateTime(value.failed_at)
}

export function isResolveResult(value: unknown): value is ResolveResult {
  return isRecord(value) && isString(value.case_id, 128) && value.status === 'resolved' &&
    isNullableDateTime(value.resolved_at) && isInteger(value.version) &&
    typeof value.unknown_reply_acknowledged === 'boolean' &&
    Array.isArray(value.cancelled_reply_ids) && value.cancelled_reply_ids.length <= 100 &&
    value.cancelled_reply_ids.every((id) => isString(id, 128))
}
