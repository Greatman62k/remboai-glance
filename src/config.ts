const viteEnv = (import.meta as ImportMeta & {
  env?: {
    DEV?: boolean
    VITE_GLANCE_API_BASE?: string
    VITE_GLANCE_DEMO_FIXTURES?: string
    VITE_GLANCE_SIMULATOR_AUDIO_CLOSE_FALLBACK?: string
    VITE_GLANCE_SIMULATOR_AUDIO_SOURCE_FALLBACK?: string
  }
}).env

export const DEFAULT_API_BASE = 'https://remboai.duckdns.org/api/v1/glance'
export const PRODUCTION_API_HOSTS: ReadonlySet<string> = new Set(['remboai.duckdns.org'])
const LOCAL_DEVELOPMENT_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '10.0.2.2'])

/**
 * Validate the API endpoint before the client can attach its bearer token.
 * For a custom production host, update this allow-list and app.json's network
 * whitelist together in the same reviewed change.
 */
export function validateApiBase(value: string, development = false): string {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('VITE_GLANCE_API_BASE must be an absolute API URL.')
  }

  const path = url.pathname.replace(/\/+$/, '')
  if (!value.trim() || url.username || url.password || url.search || url.hash || path !== '/api/v1/glance') {
    throw new Error('VITE_GLANCE_API_BASE must be the API root without credentials, query, or fragment.')
  }

  const localDevelopment = development && LOCAL_DEVELOPMENT_HOSTS.has(url.hostname)
  if (localDevelopment) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Local development API URLs must use HTTP or HTTPS.')
    }
  } else if (url.protocol !== 'https:' || !PRODUCTION_API_HOSTS.has(url.hostname) || url.port) {
    throw new Error('The production API URL must use HTTPS and an explicitly allow-listed host.')
  }

  return `${url.origin}${path}`
}

export const DEMO_FIXTURES_ENABLED = viteEnv?.VITE_GLANCE_DEMO_FIXTURES === 'true'
export const DEVELOPMENT_BUILD = viteEnv?.DEV === true
export const SIMULATOR_AUDIO_CLOSE_FALLBACK_ENABLED = DEVELOPMENT_BUILD &&
  viteEnv?.VITE_GLANCE_SIMULATOR_AUDIO_CLOSE_FALLBACK === 'true'
/** Maps source-less simulator 0.9.5 PCM to the explicitly requested glasses input in local dev only. */
export const SIMULATOR_AUDIO_SOURCE_FALLBACK_ENABLED = DEVELOPMENT_BUILD &&
  viteEnv?.VITE_GLANCE_SIMULATOR_AUDIO_SOURCE_FALLBACK === 'true'
/** Production Vite builds drop the synthetic fixtures; the dev server, tests and the explicit flag keep them. */
// Written with direct `import.meta.env.X` reads so Vite statically replaces them and the
// production bundler can drop the fixtures. Outside Vite (unit tests) `env` is undefined.
export const FIXTURES_AVAILABLE: boolean =
  typeof (import.meta as ImportMeta & { env?: unknown }).env === 'undefined' ||
  (import.meta as ImportMeta & { env: { DEV?: boolean } }).env.DEV === true ||
  (import.meta as ImportMeta & { env: { VITE_GLANCE_DEMO_FIXTURES?: string } }).env.VITE_GLANCE_DEMO_FIXTURES === 'true'
export const API_BASE = validateApiBase(
  viteEnv?.VITE_GLANCE_API_BASE || DEFAULT_API_BASE,
  DEVELOPMENT_BUILD,
)
