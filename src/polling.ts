/** Foreground poll cadence. Fast while something is happening, slow while nothing changes. */
export const POLL_BASE_MS = 5_000
const POLL_MEDIUM_MS = 15_000
const POLL_SLOW_MS = 30_000
const POLL_ERROR_MAX_MS = 60_000
/** Consecutive unchanged polls before slowing down, and before slowing down further. */
const MEDIUM_AFTER = 5
const SLOW_AFTER = 10

export type PollOutcome = 'changed' | 'unchanged' | 'error' | 'skipped'

export interface PollDelayInput {
  /** Consecutive polls that found nothing new. */
  idleStreak: number
  /** Consecutive failed polls. */
  errorStreak: number
  /** Retry-After from the last failure, if the server sent one. */
  retryAfterSeconds?: number | null
  /** Longest delay allowed while idle (case screens stay more responsive than the inbox). */
  maxIdleMs?: number
  random?: () => number
}

/** Delay before the next poll: idle back-off, error back-off, Retry-After, then +/-20% jitter. */
export function nextPollDelay(input: PollDelayInput): number {
  const random = input.random ?? Math.random
  const maxIdle = input.maxIdleMs ?? POLL_SLOW_MS
  let delay: number
  if (input.errorStreak > 0) {
    delay = Math.min(POLL_ERROR_MAX_MS, POLL_BASE_MS * 2 ** Math.min(input.errorStreak, 4))
    if (input.retryAfterSeconds && input.retryAfterSeconds > 0) {
      delay = Math.max(delay, Math.min(3_600, input.retryAfterSeconds) * 1_000)
    }
  } else {
    const idle = Math.max(0, input.idleStreak)
    delay = idle < MEDIUM_AFTER ? POLL_BASE_MS : idle < SLOW_AFTER ? POLL_MEDIUM_MS : POLL_SLOW_MS
    delay = Math.min(delay, Math.max(POLL_BASE_MS, maxIdle))
  }
  // Jitter stops many devices from polling in lockstep; Retry-After is a floor, so only add upward then.
  const jitter = input.errorStreak > 0 && input.retryAfterSeconds ? 1 + 0.2 * random() : 0.8 + 0.4 * random()
  return Math.round(delay * jitter)
}
