import { AudioInputSource } from '@evenrealities/even_hub_sdk'

export interface SimulatorAudioCloseOptions {
  enabled: boolean
  quietMs?: number
  timeoutMs?: number
  pollMs?: number
  maxEventGapMs?: number
  now?: () => number
  sleep?: (milliseconds: number) => Promise<void>
}

/**
 * Development-only compatibility for simulator 0.9.5, whose audioControl(false)
 * can return false after its host input stream has actually stopped. Production
 * callers leave this disabled and continue to require the native true result.
 */
export class SimulatorAudioCloseFallback {
  private readonly enabled: boolean
  private readonly quietMs: number
  private readonly timeoutMs: number
  private readonly pollMs: number
  private readonly maxEventGapMs: number
  private readonly now: () => number
  private readonly sleep: (milliseconds: number) => Promise<void>
  private active = false
  private sawAudio = false
  private closeStartedAt: number | null = null
  private lastAudioAt = 0
  private closeStartedWhileAudioWasFlowing = false

  constructor(options: SimulatorAudioCloseOptions) {
    this.enabled = options.enabled
    this.quietMs = options.quietMs ?? 700
    this.timeoutMs = options.timeoutMs ?? 2_500
    this.pollMs = options.pollMs ?? 50
    this.maxEventGapMs = options.maxEventGapMs ?? 350
    this.now = options.now ?? (() => Date.now())
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
  }

  beginOpen(): void {
    this.reset()
    this.active = true
  }

  finishOpen(opened: boolean): void {
    if (!opened) this.reset()
  }

  observeAudio(source: AudioInputSource | null): void {
    if (!this.active || source !== AudioInputSource.Glasses) return
    this.sawAudio = true
    this.lastAudioAt = this.now()
  }

  beginClose(): void {
    if (!this.active) return
    this.closeStartedAt = this.now()
    // Simulator 0.9.5 emits regular 100 ms PCM frames but may report false
    // after it has actually stopped its host input. Only consider the
    // development fallback if frames were arriving immediately before Stop.
    this.closeStartedWhileAudioWasFlowing = this.sawAudio &&
      this.closeStartedAt - this.lastAudioAt <= this.maxEventGapMs
  }

  async finishClose(nativeResult: boolean): Promise<boolean> {
    if (nativeResult) {
      this.reset()
      return true
    }
    if (!this.enabled || !this.active || !this.sawAudio || this.closeStartedAt === null ||
        !this.closeStartedWhileAudioWasFlowing) {
      this.reset()
      return false
    }

    const deadline = this.now() + this.timeoutMs
    while (this.now() < deadline) {
      const lastActivity = Math.max(this.closeStartedAt, this.lastAudioAt)
      const quietFor = this.now() - lastActivity
      if (quietFor >= this.quietMs) {
        this.reset()
        return true
      }
      await this.sleep(Math.min(this.pollMs, this.quietMs - quietFor, deadline - this.now()))
    }

    this.reset()
    return false
  }

  abortClose(): void {
    this.reset()
  }

  private reset(): void {
    this.active = false
    this.sawAudio = false
    this.closeStartedAt = null
    this.lastAudioAt = 0
    this.closeStartedWhileAudioWasFlowing = false
  }
}
