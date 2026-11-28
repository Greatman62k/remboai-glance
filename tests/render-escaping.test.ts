import assert from 'node:assert/strict'
import test from 'node:test'
import { GlanceAppController } from '../src/app.ts'
import type { GlanceScreen } from '../src/state-view.ts'

/**
 * Adversarial render test: every server- or user-controlled string is replaced
 * with markup/attribute-breakout payloads, every screen is rendered, and the
 * resulting HTML must contain only the elements and attributes the app itself emits.
 */

const HOSTILE = `"><img src=x onerror=alert(1)>'</textarea><script>alert(2)</script><svg onload=alert(3)>`
const BENIGN = 'Plain text 123'
const FORBIDDEN_ATTRS = /^(on\w+|style|src|srcdoc|href|formaction|xlink:href)$/i

class MemoryStorage {
  readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

function putGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
}

/** Minimal tokenizer: quoted attribute values may contain anything except their own quote. */
function inspectMarkup(html: string): { tags: Set<string>; attrs: Array<{ tag: string; name: string }> } {
  const tags = new Set<string>()
  const attrs: Array<{ tag: string; name: string }> = []
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g
  let lastIndex = 0
  for (const match of html.matchAll(tagPattern)) {
    // Any '<' that is not the start of a well-formed tag is stray markup that escaping should have removed.
    const gap = html.slice(lastIndex, match.index)
    assert.ok(!gap.includes('<'), `unescaped '<' outside a well-formed tag: ${gap.slice(0, 80)}`)
    lastIndex = (match.index ?? 0) + match[0].length
    tags.add(match[1].toLowerCase())
    // Drop quoted/unquoted values first so words inside a value are never mistaken for attribute names.
    const names = match[2].replace(/=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/g, '')
    for (const attr of names.matchAll(/\s+([^\s"'<>\/=]+)/g)) attrs.push({ tag: match[1], name: attr[1] })
  }
  assert.ok(!html.slice(lastIndex).includes('<'), 'unescaped trailing markup')
  return { tags, attrs }
}

async function renderEveryScreen(payload: string): Promise<Array<{ label: string; html: string }>> {
  const restores = [
    putGlobal('localStorage', new MemoryStorage()),
    putGlobal('sessionStorage', new MemoryStorage()),
    putGlobal('document', { visibilityState: 'visible', activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null } }),
  ]
  const root = { innerHTML: '', addEventListener() {}, removeEventListener() {}, querySelector() { return null } }
  const app = new GlanceAppController(root as unknown as HTMLElement, 'https://api.example/api/v1/glance')
  const now = new Date().toISOString()
  const reply = {
    reply_id: payload, case_id: payload, state: 'unknown' as const, delivery: 'unconfirmed' as const,
    error_category: payload, created_at: now, updated_at: now, submitted_at: now, delivered_at: null, failed_at: null,
  }
  const draft = { draft_id: payload, based_on_version: 1, text: payload, source: 'ai' as const, expires_at: new Date(Date.now() + 60_000).toISOString() }
  Object.assign(app.state, {
    sessionPresent: true, salonName: payload, connection: 'connected', glassesStatus: payload,
    error: payload, requestId: payload, message: payload, code: payload,
    editorText: payload, approvalText: payload, revisionInstruction: payload, resolveNote: payload,
    voiceTranscript: payload, voiceError: payload, reply, draft, replyId: reply.reply_id,
    inbox: {
      items: [{ case_id: payload, version: 1, status: 'open', category: payload, created_at: now, customer_label: payload, channel: 'telegram', preview: payload }],
      open_count: 1, has_more: false, next_cursor: null,
    },
    schedule: {
      date: now.slice(0, 10), timezone: 'UTC', count: 1, has_more: false, next_offset: null,
      items: [{ booking_id: payload, status: 'confirmed', customer_label: payload, service: payload, staff: payload, starts_at: now, ends_at: now, payment_state: payload }],
    },
    caseData: {
      case_id: payload, version: 1, status: 'open', category: payload, channel: 'whatsapp', customer_label: payload,
      latest_reply: { reply_id: payload, state: 'unknown', delivery: 'unconfirmed', error_category: payload, updated_at: now, submitted_at: now, delivered_at: null },
      has_earlier: false,
      context: [
        { sequence: 1, actor: 'customer', text: payload, created_at: now },
        { sequence: 2, actor: 'owner', text: payload, created_at: now },
      ],
    },
  })
  try {
    const screens: GlanceScreen[] = ['pair', 'inbox', 'schedule', 'case', 'voice', 'draft', 'approval', 'status', 'resolve']
    const output: Array<{ label: string; html: string }> = []
    for (const screen of screens) {
      for (const voicePhase of screen === 'voice' ? ['idle', 'transcript_ready', 'error'] as const : ['idle'] as const) {
        app.state.screen = screen
        app.state.voicePhase = voicePhase
        ;(app as unknown as { render(): void }).render()
        output.push({ label: `${screen}/${voicePhase}`, html: root.innerHTML })
      }
    }
    return output
  } finally {
    await app.dispose()
    for (const restore of restores.reverse()) restore()
  }
}

test('every screen escapes hostile server and owner text in element and attribute contexts', async () => {
  // The allow-list is whatever the app emits for harmless text: hostile text may add nothing to it.
  const allowedTags = new Set<string>()
  const allowedAttrs = new Set<string>()
  for (const { html } of await renderEveryScreen(BENIGN)) {
    const { tags, attrs } = inspectMarkup(html)
    tags.forEach((tag) => allowedTags.add(tag))
    attrs.forEach((attr) => allowedAttrs.add(`${attr.tag}:${attr.name}`))
  }
  assert.ok(allowedTags.size > 10, 'baseline render produced too few elements to be meaningful')
  for (const { label, html } of await renderEveryScreen(HOSTILE)) {
    const { tags, attrs } = inspectMarkup(html)
    for (const tag of tags) assert.ok(allowedTags.has(tag), `${label}: unexpected <${tag}> element`)
    for (const attr of attrs) {
      assert.ok(!FORBIDDEN_ATTRS.test(attr.name), `${label}: forbidden attribute ${attr.name} on <${attr.tag}>`)
      assert.ok(allowedAttrs.has(`${attr.tag}:${attr.name}`), `${label}: new attribute ${attr.name} on <${attr.tag}>`)
    }
  }
})
