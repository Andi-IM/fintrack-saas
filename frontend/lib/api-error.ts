/**
 * HTTP-aware error for API calls. Carries the status so views can show the
 * right recovery path instead of leaking a raw exception message.
 */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const MAX_SERVER_MESSAGE = 200

/** Convert a non-2xx response into an ApiError with a safe message. */
export async function apiErrorFrom(response: Response): Promise<ApiError> {
  if (response.status === 401) {
    return new ApiError(401, 'Your session has ended. Sign in again.')
  }
  if (response.status === 403) {
    return new ApiError(403, 'You do not have access to this data.')
  }

  let message = ''
  try {
    const body = await response.json()
    if (body && typeof body.error === 'string') {
      message = body.error.slice(0, MAX_SERVER_MESSAGE)
    }
  } catch {
    // Non-JSON error body: fall back to the generic message below.
  }
  return new ApiError(response.status, message || `Request failed (${response.status})`)
}
