import { runtimeMetrics } from './runtime-metrics.ts'

export interface DisplayWriterOptions {
  /** Consecutive transient failures retried before the writer gives up. Default 0 (fail immediately). */
  maxRetries?: number
  retryDelayMs?: number
  /** Errors that retrying cannot fix (for example a page that violates native limits). */
  isPermanent?: (error: unknown) => boolean
  /** Called before each retry so the caller can force a full page rebuild. */
  onRetry?: (error: unknown) => void
}

/** Keeps one write in flight and at most one replaceable pending page. */
export class LatestOnlyDisplayWriter<T> {
  private pending: T | null = null
  private active: T | null = null
  private lastWritten: T | null = null
  private draining = false
  private failure: unknown = null
  private disposed = false
  /** Bumped by invalidate(); a write that straddles it must not be recorded as the device state. */
  private epoch = 0
  private failures = 0
  private idleWaiters: Array<() => void> = []
  private readonly write: (value: T) => Promise<void>
  private readonly equals: (left: T, right: T) => boolean
  private readonly onError: (error: unknown) => void
  private readonly options: DisplayWriterOptions

  constructor(
    write: (value: T) => Promise<void>,
    equals: (left: T, right: T) => boolean,
    onError: (error: unknown) => void,
    initialWritten?: T,
    options: DisplayWriterOptions = {},
  ) {
    this.options = options
    this.write = write
    this.equals = equals
    this.onError = onError
    this.lastWritten = initialWritten ?? null
  }

  invalidate(): void {
    this.lastWritten = null
    this.epoch++
  }

  /** Stop queued/future writes during page teardown. An active native call cannot be cancelled. */
  dispose(): void {
    this.disposed = true
    this.pending = null
  }

  /** Resume writes after a device reconnect or transient bridge failure. */
  recover(): void {
    if (this.disposed) return
    this.failure = null
    this.failures = 0
    this.lastWritten = null
    this.epoch++
    if (this.pending && !this.draining) void this.drain()
  }

  enqueue(value: T): void {
    if (this.disposed || this.failure !== null) return
    if (this.pending && this.equals(this.pending, value)) {
      runtimeMetrics.duplicateUpdate()
      return
    }
    if (!this.pending && this.lastWritten && this.equals(this.lastWritten, value)) {
      runtimeMetrics.duplicateUpdate()
      return
    }
    if (this.pending) runtimeMetrics.coalescedUpdate()
    else if (this.draining && this.active && this.equals(this.active, value)) {
      runtimeMetrics.duplicateUpdate()
      return
    }
    this.pending = value
    runtimeMetrics.queuedBridgeWrites(1)
    if (!this.draining) void this.drain()
  }

  async idle(): Promise<void> {
    if (!this.draining && !this.pending) return
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve))
  }

  private async drain(): Promise<void> {
    this.draining = true
    try {
      while (!this.disposed && this.pending && this.failure === null) {
        const value = this.pending
        this.pending = null
        if (this.lastWritten && this.equals(this.lastWritten, value)) {
          runtimeMetrics.duplicateUpdate()
          continue
        }
        this.active = value
        const epoch = this.epoch
        const started = typeof performance !== 'undefined' ? performance.now() : Date.now()
        await this.write(value)
        if (this.disposed) break
        const ended = typeof performance !== 'undefined' ? performance.now() : Date.now()
        runtimeMetrics.displayUpdate(ended - started)
        if (epoch === this.epoch) this.lastWritten = value
        this.failures = 0
        this.active = null
      }
    } catch (error) {
      const failed = this.active
      const retryable = !this.disposed && this.failures < (this.options.maxRetries ?? 0) &&
        this.options.isPermanent?.(error) !== true
      if (retryable) {
        this.failures++
        this.lastWritten = null
        this.epoch++
        try { this.options.onRetry?.(error) } catch { /* A retry hook must not break recovery. */ }
        // Retry the page that failed unless something newer is already waiting.
        if (!this.pending && failed !== null) this.pending = failed
        this.active = null
        const delay = this.options.retryDelayMs ?? 0
        if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
      } else {
        this.failure = error
        this.pending = null
        this.active = null
        if (!this.disposed) this.onError(error)
      }
    } finally {
      this.active = null
      this.draining = false
      // More work is queued (a newer page, or a retry): the writer is not idle yet, so idle()
      // waiters stay parked until the follow-up drain finishes.
      if (!this.disposed && this.pending && this.failure === null) {
        void this.drain()
        return
      }
      const waiters = this.idleWaiters.splice(0)
      for (const resolve of waiters) resolve()
    }
  }
}
