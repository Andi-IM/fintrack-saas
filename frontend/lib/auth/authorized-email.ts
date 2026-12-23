/**
 * Single source of truth for the AUTHORIZED_EMAIL allowlist comparison.
 * Fails closed when AUTHORIZED_EMAIL is missing.
 */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase()
}

export function isAuthorizedEmail(email: string | null | undefined): boolean {
  const authorized = normalizeEmail(process.env.AUTHORIZED_EMAIL)
  if (!authorized) return false
  return normalizeEmail(email) === authorized
}
