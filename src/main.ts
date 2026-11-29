import {
  AudioInputSource,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import {
  API_BASE,
  SIMULATOR_AUDIO_CLOSE_FALLBACK_ENABLED,
  SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED,
} from './config.ts'
import { GlanceAppController } from './app.ts'
import { LatestOnlyDisplayWriter } from './display-writer.ts'
import { parseEvenHubEvent } from './evenhub-events.ts'
import { glassesPageToPayload, glassesPagesHaveSameLayout, type GlassesPage } from './glasses-ui.ts'
import { PermanentDisplayError, validateGlassesPage } from './page-validation.ts'
import { runtimeMetrics } from './runtime-metrics.ts'
import { SimulatorAudioCloseFallback } from './simulator-audio-close.ts'
import { resolveSimulatorAudioSource } from './simulator-audio-source.ts'
import './style.css'

const appElement = document.querySelector<HTMLElement>('#app')
if (!appElement) throw new Error('Glance app root is missing.')

const app = new GlanceAppController(appElement, API_BASE)
let performanceReportTimer: number | null = null
let pageHidden = false
let disposeDisplayWriter: (() => void) | null = null
const bridgeUnsubscribers: Array<() => void> = []

function disposePage(): void {
  if (pageHidden) return
  pageHidden = true
  if (performanceReportTimer !== null) window.clearTimeout(performanceReportTimer)
  performanceReportTimer = null
  disposeDisplayWriter?.()
  disposeDisplayWriter = null
  // Keep the audio observer attached until dispose() has requested and
  // confirmed microphone shutdown. Other bridge events are ignored once hidden.
  void app.dispose().finally(() => {
    for (const unsubscribe of bridgeUnsubscribers.splice(0)) {
      try { unsubscribe() } catch { /* Native bridge teardown is best-effort during pagehide. */ }
    }
  })
}

// Register before any asynchronous SDK startup so every startup path is covered.
window.addEventListener('pagehide', disposePage, { once: true })

function schedulePerformanceReport(): void {
  if (!import.meta.env.DEV || performanceReportTimer !== null) return
  performanceReportTimer = window.setTimeout(() => {
    performanceReportTimer = null
    // Counters contain only aggregate numbers; never report page or request content.
    console.info('[Glance performance]', app.getRuntimeMetrics())
  }, 1_000)
}

async function connectGlasses(): Promise<void> {
  app.setGlassesStatus('Waiting for Even Hub bridge…')
  try {
    const bridge = await waitForEvenAppBridge()
    if (pageHidden) return
    app.setGlassesStatus('Even Hub bridge ready · creating G2 page…')

    const initialPage = app.getGlassesPage()
    validateGlassesPage(initialPage)
    const initialPayload = glassesPageToPayload(initialPage)
    const startupStarted = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const rawResult = await bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer(initialPayload),
    )
    if (pageHidden) return
    const startupFinished = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const result = StartUpPageCreateResult.normalize(rawResult)
    if (result === StartUpPageCreateResult.success) runtimeMetrics.pageCreate(startupFinished - startupStarted)
    if (import.meta.env.DEV) console.info('[G2] bridge ready; startup page result', result)

    let pageReady = result === StartUpPageCreateResult.success
    if (!pageReady && result === StartUpPageCreateResult.invalid) {
      // A WebView reload can retain a native page. Rebuild that page in place.
      pageReady = await bridge.rebuildPageContainer(new RebuildPageContainer(initialPayload))
      if (pageHidden) return
      if (pageReady) runtimeMetrics.pageRebuild()
      if (import.meta.env.DEV) console.info('[G2] retained startup page rebuild result', pageReady)
    }
    if (!pageReady) {
      app.setGlassesStatus(`G2 rejected the startup page (${result}).`)
      app.setGlassesAvailable(false)
      return
    }

    app.setPageShutdownControl((exitMode) => bridge.shutDownPageContainer(exitMode))

    let currentPage = initialPage
    let writeFailed = false
    let deviceConnected = true
    let rebuildRequested = false
    // Bumped on every disconnect/reconnect so a write that straddles one cannot clear the rebuild flag.
    let connectionEpoch = 0
    const failDisplay = (error: unknown) => {
      if (writeFailed) return
      writeFailed = true
      const detail = error instanceof Error ? error.name : 'bridge error'
      app.setGlassesAvailable(false)
      app.setGlassesStatus(`G2 display update failed (${detail}).`)
    }
    const displayWriter = new LatestOnlyDisplayWriter<GlassesPage>(async (page) => {
      if (pageHidden || writeFailed || !deviceConnected) return
      const writeEpoch = connectionEpoch
      validateGlassesPage(page)
      if (rebuildRequested || !glassesPagesHaveSameLayout(currentPage, page)) {
        const updated = await bridge.rebuildPageContainer(new RebuildPageContainer(glassesPageToPayload(page)))
        if (pageHidden) return
        if (!updated) throw new Error('G2 page rebuild was rejected.')
        runtimeMetrics.pageRebuild()
        if (writeEpoch === connectionEpoch) rebuildRequested = false
      } else {
        for (const container of page.textObject) {
          if (pageHidden) return
          const previous = currentPage.textObject.find((candidate) =>
            candidate.containerID === container.containerID && candidate.containerName === container.containerName)
          if (previous && previous.content === container.content && previous.textColor === container.textColor) continue
          const updated = await bridge.textContainerUpgrade(new TextContainerUpgrade({
            containerID: container.containerID,
            containerName: container.containerName,
            content: container.content ?? '',
            textColor: container.textColor,
          }))
          if (pageHidden) return
          if (!updated) throw new Error('G2 text update was rejected.')
          runtimeMetrics.textUpdate()
        }
      }
      if (pageHidden) return
      // A disconnect during this write means the glasses may no longer show `page`.
      if (writeEpoch === connectionEpoch) currentPage = page
      schedulePerformanceReport()
    }, (left, right) => {
      if (!glassesPagesHaveSameLayout(left, right)) return false
      return JSON.stringify({
        text: left.textObject.map((entry) => [entry.containerID, entry.content, entry.textColor]),
        list: (left.listObject ?? []).map((entry) => entry.itemContainer?.itemName ?? []),
        menu: left.menuObject?.menuItems ?? [],
      }) === JSON.stringify({
        text: right.textObject.map((entry) => [entry.containerID, entry.content, entry.textColor]),
        list: (right.listObject ?? []).map((entry) => entry.itemContainer?.itemName ?? []),
        menu: right.menuObject?.menuItems ?? [],
      })
    }, failDisplay, initialPage, {
      // One transient bridge rejection should not permanently blank the glasses.
      maxRetries: 2,
      retryDelayMs: 400,
      isPermanent: (error) => error instanceof PermanentDisplayError,
      onRetry: () => { rebuildRequested = true },
    })
    disposeDisplayWriter = () => {
      deviceConnected = false
      writeFailed = true
      displayWriter.dispose()
    }
    const writePage = (page: GlassesPage) => displayWriter.enqueue(page)

    const simulatorAudioClose = new SimulatorAudioCloseFallback({
      enabled: SIMULATOR_AUDIO_CLOSE_FALLBACK_ENABLED,
    })
    app.setAudioControl(async (open, source) => {
      if (open) {
        simulatorAudioClose.beginOpen()
        try {
          const opened = await bridge.audioControl(true, source ?? AudioInputSource.Glasses)
          simulatorAudioClose.finishOpen(opened)
          return opened
        } catch (error) {
          simulatorAudioClose.finishOpen(false)
          throw error
        }
      }

      simulatorAudioClose.beginClose()
      try {
        const closed = await bridge.audioControl(false)
        return await simulatorAudioClose.finishClose(closed)
      } catch (error) {
        simulatorAudioClose.abortClose()
        throw error
      }
    })
    app.setGlassesAvailable(true)
    app.setGlassesWriter(writePage)
    schedulePerformanceReport()

    const unsubscribeDeviceStatus = bridge.onDeviceStatusChanged((status) => {
      if (pageHidden) return
      if (status.isDisconnected() || status.isConnectionFailed()) {
        deviceConnected = false
        connectionEpoch++
        rebuildRequested = true
        displayWriter.invalidate()
        app.setGlassesAvailable(false)
        app.setGlassesStatus('G2 disconnected. Reconnect the glasses to continue.')
        return
      }
      if (status.isConnected() && !deviceConnected) {
        deviceConnected = true
        connectionEpoch++
        writeFailed = false
        rebuildRequested = true
        displayWriter.recover()
        app.setGlassesAvailable(true)
        app.setGlassesStatus('G2 reconnected; restoring the display…')
        app.setGlassesWriter(writePage)
      }
    })
    bridgeUnsubscribers.push(unsubscribeDeviceStatus)

    // Keep one shared handler for sys/text/list/audio events. The parser
    // handles omitted CLICK_EVENT=0 and the controller deduplicates echoes.
    const unsubscribe = bridge.onEvenHubEvent((event) => {
      const parsed = parseEvenHubEvent(event)
      const input = parsed?.kind === 'audio'
        ? { ...parsed, source: resolveSimulatorAudioSource(parsed.source, SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED) }
        : parsed
      if (input?.kind === 'audio') simulatorAudioClose.observeAudio(input.source)
      if (pageHidden) return
      if (input) void app.handleGlassesInput(input)
    })
    bridgeUnsubscribers.push(unsubscribe)
  } catch (error) {
    if (pageHidden) return
    const detail = error instanceof Error ? error.name : 'bridge error'
    app.setGlassesStatus(`Even Hub display unavailable (${detail}).`)
    app.setGlassesAvailable(false)
  }
}

async function start(): Promise<void> {
  if (pageHidden) return
  if (import.meta.env.DEV) {
    const preview = await import('./g2-preview.ts')
    if (pageHidden) return
    const route = preview.readG2PreviewName(window.location.search)
    if (route) {
      await preview.prepareG2Preview(app, route)
      if (pageHidden) return
      await app.start()
      if (pageHidden) return
      await connectGlasses()
      return
    }
  }
  if (pageHidden) return
  void app.start()
  await connectGlasses()
}

void start()
