const BASE_URL = 'http://127.0.0.1:3000';

/**
 * Reset the fake DB through the authenticated endpoint.
 * Requires FINTRACK_E2E_RESET_SECRET (server-only, never bundled to the browser).
 * Throws on any non-2xx so a failed reset fails the suite instead of silently
 * running against stale data.
 */
export async function resetFakeDb() {
    const secret = process.env.FINTRACK_E2E_RESET_SECRET;
    if (!secret) {
        throw new Error('FINTRACK_E2E_RESET_SECRET is required to reset the fake DB');
    }

    const response = await fetch(`${BASE_URL}/api/e2e/reset`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${secret}`,
            cookie: 'fintrack_fake_session=valid_test_session',
        },
    });

    if (!response.ok) {
        throw new Error(`E2E DB reset failed with HTTP ${response.status}`);
    }
}
