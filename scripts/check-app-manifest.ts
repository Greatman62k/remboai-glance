import { readFileSync } from 'node:fs'
import { PRODUCTION_API_HOSTS } from '../src/config.ts'

/**
 * app.json's network whitelist and src/config.ts's host allow-list must change
 * together. A mismatch either blocks every request in the packaged app or
 * lets the client attach its bearer token to a host the platform never vetted.
 */
const manifest = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')) as {
  min_sdk_version?: string
  permissions?: Array<{ name: string; whitelist?: string[] }>
}
const sdk = JSON.parse(readFileSync(new URL('../node_modules/@evenrealities/even_hub_sdk/package.json', import.meta.url), 'utf8')) as { version: string }

const network = manifest.permissions?.find((permission) => permission.name === 'network')
const whitelist = (network?.whitelist ?? []).map((entry) => new URL(entry))
const problems: string[] = []

for (const url of whitelist) {
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.port) {
    problems.push(`app.json whitelist entry must be a bare https origin: ${url.href}`)
  }
}
const manifestHosts = new Set(whitelist.map((url) => url.hostname))
for (const host of PRODUCTION_API_HOSTS) {
  if (!manifestHosts.has(host)) problems.push(`src/config.ts allows ${host} but app.json does not whitelist it`)
}
for (const host of manifestHosts) {
  if (!PRODUCTION_API_HOSTS.has(host)) problems.push(`app.json whitelists ${host} but src/config.ts does not allow it`)
}
if (manifest.min_sdk_version !== sdk.version) {
  problems.push(`app.json min_sdk_version (${manifest.min_sdk_version}) differs from installed SDK ${sdk.version}`)
}

if (problems.length) {
  for (const problem of problems) console.error(`✗ ${problem}`)
  process.exit(1)
}
console.log('app.json network whitelist and SDK version are consistent with src/config.ts.')
