# Glance backend compatibility and verification

This document records the backend behavior required by the v3 Glance client and the
remaining deployment checks. It is based on the RemboAI backend source, not a generic
FastAPI template.

## Backend status

| Capability | Status | Implementation |
|---|---|---|
| Conditional `GET /inbox` and `GET /schedule` | Implemented in this merge | `app/glance_api.py` |
| CORS for `If-None-Match` and readable `ETag` | Implemented in this merge | `GlanceTransportMiddleware` in `app/glance_api.py` |
| Per-session read quota and `Retry-After` | Implemented; default is 30 requests/minute | `app/glance_sessions.py`, `app/config.py` |
| Telegram device listing and remote revocation | Already implemented | `app/glance_owner.py`, `app/glance_sessions.py` |
| Current-device revocation | Already implemented; returns 204 idempotently | `DELETE /sessions/current` in `app/glance_api.py` |
| Authenticated raw-PCM transcription | Already implemented | `POST /transcriptions` in `app/glance_api.py` |

The client remains compatible with servers that do not send an `ETag`: it continues
using ordinary 200 responses. The current backend also retains `Cache-Control:
no-store` for all Glance responses. Conditional validation is performed by the
client in memory; neither browser nor shared HTTP caches are authoritative.

## Conditional reads

`GET /api/v1/glance/inbox` and `GET /api/v1/glance/schedule` return a deterministic
ETag for their serialized `data` envelope. An unchanged request with a matching
`If-None-Match` receives `304 Not Modified`, the same ETag, and an empty body. The
matcher accepts entity-tag lists, weak tags (`W/`) and `*`.

Authentication, current owner-to-salon validation, salon scoping and the per-session
read quota all run before the 304 decision. An unauthenticated or revoked caller
cannot use a conditional request to bypass those checks. ETags are only used on the
inbox and schedule routes; case, status and write routes are unchanged.

The Glance client binds its in-memory response validator to the session token and
clears it on revocation, session errors and local sign-out. It sends
`If-None-Match` only after the server has supplied an ETag.

## CORS and transport behavior

The backend's Glance transport middleware handles preflight without bearer
authentication, but CORS never authorizes the actual API request. The actual route
still requires a valid bearer session. Configured exact origins are preferred. The
optional wildcard fallback applies only to authenticated bearer routes; pairing
exchange continues to require an exact configured origin.

The middleware permits `If-None-Match` and exposes `ETag`, `Retry-After` and
`X-Request-ID`. It preserves `Cache-Control: no-store`, and varies exact-origin
responses by `Origin` and `Authorization`. The packaged Even Hub WebView origin
still needs live verification against the deployed HTTPS service.

## Read quotas and client polling

Authenticated GET requests use a per-session quota, not an IP-wide lockout. The
default is **30 requests per minute**, configurable with
`GLANCE_READ_LIMIT_PER_MINUTE`. A limit rejection returns the standard `rate_limited`
error and `Retry-After`. The same GET quota applies to a 304 because validation still
requires authentication and database access.

Draft writes use their own 20/minute default and transcription has a separate
6/minute default. The client polls every 5 seconds while active, then backs off to
15 and 30 seconds when unchanged. Errors use bounded backoff and honor
`Retry-After`; polling pauses when the app is not visible.

## Device recovery and transcription

The authenticated Telegram owner can use `/glance devices` to list sessions and
revoke a selected device. The action is scoped to the verified owner and salon.
`DELETE /api/v1/glance/sessions/current` revokes the current session and responds
with 204, including when it was already revoked. The database stores token hashes,
not bearer tokens.

`POST /api/v1/glance/transcriptions` accepts authenticated raw
`application/octet-stream` PCM: mono, signed 16-bit little-endian, 16 kHz, at most
1,280,000 bytes. The server uses the existing ASR service with a Glance-specific
15-second deadline and returns `data.transcript` plus `data.duration_ms`. Audio and
transcript are request-scoped and are not persisted. Provider credentials and
diagnostics are not returned to the client.

## Verification against a deployed service

Set `API` to the full Glance base (`https://host/api/v1/glance`) and `TOKEN` to a
short-lived test session. Use synthetic salon data only.

```bash
# First response should be 200 with ETag.
curl -si -H "Authorization: Bearer $TOKEN" "$API/inbox?limit=20" | grep -i '^HTTP\|^etag\|^cache-control'

# Revalidate with the exact ETag from the first response; expect 304 and no body.
curl -si -H "Authorization: Bearer $TOKEN" -H 'If-None-Match: "PASTE_ETAG_HERE"' \
  "$API/inbox?limit=20" | head -n 12

# A validator must not bypass authentication; expect 401.
curl -si -H 'If-None-Match: "PASTE_ETAG_HERE"' "$API/inbox?limit=20" | head -n 1

# Browser preflight must allow the validator header.
curl -si -X OPTIONS "$API/inbox?limit=20" \
  -H 'Origin: <observed-packaged-webview-origin>' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization,if-none-match'
```

Verify the 200 and 304 paths through the actual Caddy deployment, including its
gzip behavior. Then test preflight and authenticated requests from the packaged
Even Hub WebView. Curl confirms server headers only; it does not prove browser CORS
enforcement or packaged-origin acceptance.

## Still outstanding

- Confirm the real packaged WebView origin and complete CORS acceptance against an
  isolated HTTPS staging deployment.
- Confirm ETag revalidation through Caddy with compression enabled.
- Run the locked-phone lifecycle and physical G2 microphone/ring checks on hardware.
- Never use production customer records or real recipient destinations for these
  checks.
