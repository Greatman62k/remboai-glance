/** CSP belongs on built artifacts; Vite's dev server needs its own HMR WebSocket. */
export function shouldApplyProductionCsp(command: 'serve' | 'build'): boolean {
  return command === 'build'
}

/** Build a restrictive CSP for the configured, pre-validated API endpoint. */
export function createContentSecurityPolicy(apiBase: string): string {
  let apiUrl: URL
  try {
    apiUrl = new URL(apiBase)
  } catch {
    throw new Error('The CSP API endpoint must be an absolute URL.')
  }
  if (apiUrl.protocol !== 'https:' || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
    throw new Error('The CSP API endpoint must be a credential-free HTTPS URL.')
  }

  return [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiUrl.origin}`,
    "media-src 'self' blob:",
    "frame-src 'none'",
    "form-action 'self'",
  ].join('; ')
}


/** Inject CSP at the start of <head>, before any scripts, styles, or preload links. */
export function injectContentSecurityPolicy(html: string, apiBase: string): string {
  if (/http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(html)) {
    throw new Error('HTML already contains a Content Security Policy.')
  }
  const headTag = /<head(?:\s[^>]*)?>/i
  if (!headTag.test(html)) throw new Error('HTML document is missing its head element.')
  const policy = createContentSecurityPolicy(apiBase)
  return html.replace(headTag, (head) => `${head}\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`)
}
