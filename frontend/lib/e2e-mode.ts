/**
 * Single server-only switch for every E2E fake (auth, repositories, reset
 * endpoint). Non-public env vars are never inlined into client bundles, so
 * this is always false in the browser.
 */
export function isE2EMode(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.FINTRACK_E2E === 'true'
}

/**
 * Any flag that turns on test doubles. Production builds and production
 * server startup refuse to boot while one of these is active.
 */
export function hasE2EFlags(): boolean {
  return (
    process.env.FINTRACK_E2E === 'true' ||
    process.env.BYPASS_AUTH === 'true' ||
    process.env.NEXT_PUBLIC_IS_TESTING === 'true'
  )
}

export function assertNoE2EFlagsInProduction(context: string): void {
  if (hasE2EFlags()) {
    throw new Error(
      `${context}: E2E flags (FINTRACK_E2E, BYPASS_AUTH, NEXT_PUBLIC_IS_TESTING) are forbidden in production builds and servers.`
    )
  }
}

export const FAKE_SESSION_COOKIE_NAME = 'fintrack_fake_session'
const FAKE_SESSION_VALUE = 'valid_test_session'

export function hasFakeSession(cookieValue: string | undefined): boolean {
  return cookieValue === FAKE_SESSION_VALUE
}
