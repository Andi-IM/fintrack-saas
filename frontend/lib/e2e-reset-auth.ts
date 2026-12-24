import { timingSafeEqual } from 'node:crypto'

/** Constant-time comparison of the reset bearer token against the runner secret. */
export function isValidResetSecret(authorizationHeader: string | null): boolean {
  const secret = process.env.FINTRACK_E2E_RESET_SECRET
  if (!secret || !authorizationHeader) return false

  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(authorizationHeader)
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}
