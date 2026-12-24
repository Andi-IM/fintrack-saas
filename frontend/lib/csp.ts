/**
 * Production Content-Security-Policy with a per-request nonce.
 * Enforced only when FINTRACK_CSP_ENFORCE=true; otherwise served as
 * Content-Security-Policy-Report-Only so violations can be reviewed first.
 */

/** Trusted Supabase origin parsed from configuration, never from request headers. */
export function supabaseOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!raw) return null
  try {
    return new URL(raw).origin
  } catch {
    return null
  }
}

export function generateNonce(): string {
  return Buffer.from(crypto.randomUUID()).toString('base64')
}

export function buildCsp(nonce: string): string {
  const supabase = supabaseOrigin()
  const supabaseSource = supabase ? ` ${supabase}` : ''

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${supabaseSource}`,
    "font-src 'self'",
    `connect-src 'self'${supabaseSource}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `frame-src 'self' blob:${supabaseSource}`,
    "worker-src 'self' blob:",
  ].join('; ')
}

export function cspResponseHeaderName(): string {
  return process.env.FINTRACK_CSP_ENFORCE === 'true'
    ? 'Content-Security-Policy'
    : 'Content-Security-Policy-Report-Only'
}
