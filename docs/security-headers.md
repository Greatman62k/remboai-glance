# Production browser security policy

The production Vite build injects a restrictive Content Security Policy into the generated `index.html`. The policy is built from the configured API URL after `src/config.ts` validates that URL against the production API host allow-list. It allows scripts and styles only from the app origin, and authenticated connections only to the app origin and the configured API origin. Vite's development server intentionally omits this policy so its local HMR WebSocket can operate; every Vite build receives the production policy, regardless of the selected environment mode.

The policy is a defence-in-depth control, not a substitute for preventing XSS. Keep dynamic text escaped and do not add inline scripts, inline styles, `unsafe-eval`, wildcard sources, or third-party script hosts without a reviewed security change.

## Required hosting header

A CSP delivered through an HTML `<meta>` element cannot enforce `frame-ancestors`. Where the app is served from an HTTP origin, configure this additional response header at the hosting edge:

```http
Content-Security-Policy: frame-ancestors 'none'
```

Multiple CSP policies are enforced together, so this header supplements the policy in the production HTML. If your host requires a single consolidated header, include the exact policy generated into the built `dist/index.html` and append `frame-ancestors 'none'` to that header. Do not guess an API hostname: it must match the production value validated by `src/config.ts` and whitelisted by `app.json`.

The packaged Even Hub WebView still needs acceptance testing against the generated policy. In particular, verify the SDK bridge, G2 microphone workflow, and HTTPS API connection in the packaged app before release. This repository cannot establish native WebView CSP compatibility by unit tests alone.
