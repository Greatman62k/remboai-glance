import assert from 'node:assert/strict'
import test from 'node:test'
import { GlanceAppController } from '../src/app.ts'

class ListenerRoot {
  innerHTML = ''
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return
    const values = this.listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>()
    values.add(listener)
    this.listeners.set(type, values)
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return
    this.listeners.get(type)?.delete(listener)
  }
}

test('app start is idempotent and dispose removes delegated listeners', async () => {
  const previousDocument = globalThis.document
  const documentStub = new EventTarget() as Document
  Object.defineProperty(documentStub, 'visibilityState', { configurable: true, value: 'visible' })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentStub })

  try {
    const root = new ListenerRoot()
    const app = new GlanceAppController(root as unknown as HTMLElement, 'https://api.example/api/v1/glance')
    app.enableSyntheticPreview()
    await app.start()
    const countsAfterStart = [...root.listeners.values()].map((listeners) => listeners.size)
    assert.deepEqual(countsAfterStart, [1, 1, 1, 1])

    await app.start()
    assert.deepEqual([...root.listeners.values()].map((listeners) => listeners.size), [1, 1, 1, 1])

    await app.dispose()
    await app.dispose()
    assert.equal([...root.listeners.values()].every((listeners) => listeners.size === 0), true)
    assert.equal(root.innerHTML.length > 0, true)
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('dispose aborts an in-flight read and prevents its late result changing app state', async () => {
  const previousDocument = globalThis.document
  const documentStub = new EventTarget() as Document
  Object.defineProperty(documentStub, 'visibilityState', { configurable: true, value: 'visible' })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentStub })

  try {
    const root = new ListenerRoot()
    const app = new GlanceAppController(root as unknown as HTMLElement, 'https://api.example/api/v1/glance')
    app.enableSyntheticPreview()

    let requestSignal: AbortSignal | undefined
    let resolveCase: ((value: {
      case_id: string; version: number; status: string; category: string; channel: 'telegram'
      customer_label: string; latest_reply: null; has_earlier: false; context: []
    }) => void) | undefined
    const internals = app as unknown as {
      api: { getCase: (caseId: string, signal?: AbortSignal) => Promise<unknown> }
      openCase: (caseId: string) => Promise<void>
    }
    internals.api = {
      getCase: (_caseId: string, signal?: AbortSignal) => {
        requestSignal = signal
        return new Promise((resolve) => { resolveCase = resolve })
      },
    }

    const pendingOpen = internals.openCase('case-1')
    assert.ok(requestSignal)
    assert.equal(requestSignal.aborted, false)

    await app.dispose()
    assert.equal(requestSignal.aborted, true)

    resolveCase?.({
      case_id: 'case-1', version: 1, status: 'open', category: 'complaint', channel: 'telegram',
      customer_label: 'Customer', latest_reply: null, has_earlier: false, context: [],
    })
    await pendingOpen
    assert.equal(app.state.caseData, null)
    assert.equal(app.state.busy, false)
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
    else Reflect.deleteProperty(globalThis, 'document')
  }
})
