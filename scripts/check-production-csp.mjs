import { readFile } from 'node:fs/promises'

const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')
const match = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content="([^"]+)"\s*\/?\s*>/i)
if (!match) throw new Error('Production dist/index.html is missing its Content Security Policy meta element.')

const policy = match[1]
const required = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "frame-src 'none'",
  "form-action 'self'",
]
for (const directive of required) {
  if (!policy.includes(directive)) throw new Error(`Production CSP is missing required directive: ${directive}`)
}
const connectDirective = policy.split(';').map((item) => item.trim()).find((item) => item.startsWith('connect-src '))
const connectSources = connectDirective?.split(/\s+/).slice(1) ?? []
if (connectSources.length !== 2 || connectSources[0] !== "'self'") {
  throw new Error('Production CSP must allow only the app origin and one API origin in connect-src.')
}
try {
  const apiOrigin = new URL(connectSources[1])
  if (apiOrigin.protocol !== 'https:' || apiOrigin.origin !== connectSources[1] || apiOrigin.username || apiOrigin.password) {
    throw new Error('The production CSP API source must be one HTTPS origin.')
  }
} catch {
  throw new Error('The production CSP API source must be one HTTPS origin.')
}
if (/unsafe-inline|unsafe-eval|\*/.test(policy)) {
  throw new Error('Production CSP contains an unsafe or wildcard source expression.')
}
if (policy.includes('frame-ancestors')) {
  throw new Error('frame-ancestors must be delivered as an HTTP response header, not a meta policy.')
}
console.log('Production CSP verified.')
