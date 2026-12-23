# ADR-093: Use Trusted Origins for OAuth Initiation Redirects

## Status

Accepted

## Context

GitHub OAuth initiation supplies a `redirectTo` URL to Supabase. Deriving that URL from request `Host` or forwarded headers lets a request influence the redirect origin when the deployment has not configured an application origin. The callback's own redirect validation does not prevent an attacker-controlled OAuth callback origin.

## Decision

Resolve OAuth initiation origins only from a valid HTTP(S) `APP_URL` or an HTTPS `NEXT_PUBLIC_VERCEL_URL`. Never use request host or forwarded headers. In non-production environments, use `http://localhost:3000` when neither setting is valid. In production, fail closed with a configuration error if neither setting is valid.

## Alternatives Considered

- **Trust `x-forwarded-host` and `x-forwarded-proto`.** Rejected because those request headers may be attacker-controlled unless every proxy in the deployment chain sanitizes them.
- **Use request `Host` as a fallback.** Rejected because it remains request-controlled and does not establish the canonical public OAuth origin.
- **Use localhost in production when configuration is missing.** Rejected because it silently breaks OAuth and obscures deployment misconfiguration.

## Consequences

- Production deployments must set `APP_URL` or `NEXT_PUBLIC_VERCEL_URL`; reverse-proxy deployments should set `APP_URL` to the canonical public origin.
- Invalid or missing production origin configuration prevents OAuth initiation rather than creating a redirect from request headers.
- Development without origin configuration continues to use the local frontend origin.

## Related Notes

- `frontend/features/auth/actions/auth-helpers.ts`
- `frontend/features/auth/__tests__/auth-helpers.test.ts`
- `frontend/lib/auth/supabase-auth.ts`
