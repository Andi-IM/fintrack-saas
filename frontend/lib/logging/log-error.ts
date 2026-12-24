/**
 * Structured error log for financial paths. Emits only the operation label and
 * a stable code — never request bodies, file names, tokens, emails, query
 * strings or raw provider/SDK error objects.
 */
export function errorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as { code?: unknown; status?: unknown; name?: unknown }
    if (typeof candidate.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(candidate.code)) {
      return candidate.code.toLowerCase()
    }
    if (
      typeof candidate.status === 'number' &&
      Number.isInteger(candidate.status) &&
      candidate.status >= 100 &&
      candidate.status <= 599
    ) {
      return `http_${candidate.status}`
    }
    if (typeof candidate.name === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(candidate.name)) {
      return candidate.name
    }
  }
  return 'unknown'
}

export function logError(operation: string, error?: unknown): void {
  console.error('[fintrack]', error === undefined
    ? { operation }
    : { operation, code: errorCode(error) })
}
