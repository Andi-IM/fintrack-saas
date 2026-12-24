# ADR-098: Security response headers and per-request nonce CSP

## Status

Proposed

## Supersedes

None. Complements ADR-097 (server-only E2E mode); see ADR-097 for the fake-boundary contract.

## Context

Issue #92 finding 1 requires baseline browser hardening headers on every
response and a Content-Security-Policy that does not rely on `unsafe-eval`.
The app is a Next.js 16 App Router deployment that talks to Supabase (REST,
Realtime, Storage, auth redirect), renders charts (Recharts), and previews PDF
files through a frame. The browser extension sync endpoint uses CORS and must
keep working unchanged.

## Decision

1. **Static headers for every path** in `next.config.ts` `headers()`:
   `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
   `Referrer-Policy: same-origin`,
   `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.
   `Strict-Transport-Security: max-age=31536000` is added only on production
   builds (HTTPS deployments). No `includeSubDomains` or `preload` without proof
   that every subdomain is HTTPS.
2. **Per-request nonce production CSP** built in `frontend/proxy.ts` with a
   fresh random nonce, forwarded to Next on the request (`x-nonce` and
   `content-security-policy`) so framework inline scripts receive the nonce, and
   sent on the response. Auth session refresh in the proxy is preserved.
3. **Policy**: `default-src 'self'; script-src 'self' 'nonce-<nonce>'
   'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:
   blob: <supabase>; font-src 'self'; connect-src 'self' <supabase>;
   object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors
   'none'; frame-src 'self' blob: <supabase>; worker-src 'self' blob:`. The
   Supabase origin is parsed from `NEXT_PUBLIC_SUPABASE_URL`, never from
   request headers.
4. **Rollout**: responses use `Content-Security-Policy-Report-Only` until
   violations are reviewed in deployment; `FINTRACK_CSP_ENFORCE=true` switches
   the header to `Content-Security-Policy`. Development receives no production
   CSP.
5. **No CORS change.** Extension sync keeps `lib/cors.ts`; the new headers are
   additive.

## Alternatives Considered

- **Static CSP without nonce** (`script-src 'self' 'unsafe-inline'`). Rejected:
  it does not meaningfully constrain injected scripts.
- **Hash-based CSP for Next inline scripts.** Rejected: Next injects
  per-request bootstrap scripts; nonces are the supported mechanism.
- **Enforce immediately.** Rejected: OAuth redirect, PDF preview and streaming
  responses must be observed under report-only first.

## Consequences

- **Positive**: framing, sniffing, referrer leakage and permission prompts are
  closed by default; script injection is limited to nonced, same-origin scripts.
- **Negative**: HTML responses become dynamic per request (nonce), which costs
  rendering latency for pages that were previously static; measured in the
  performance phase.
- **Risk**: a third-party origin not listed in the policy fails under report-only
  only as a report until enforcement. Add an origin only when a real request
  proves it is needed.

## Related Notes

- `frontend/next.config.ts`, `frontend/proxy.ts`, `frontend/lib/csp.ts`
- ADR-078 (extension CORS), ADR-093 (trusted OAuth redirect origin)
