export interface OcrLogFields {
  operation: string
  provider?: string
  code?: string
  requestId?: string
}

/**
 * Error carrying a stable, non-sensitive code. Messages never include provider
 * response bodies, document text, filenames or credentials.
 */
export class OcrProcessingError extends Error {
  readonly code: string

  constructor(code: string, message = code) {
    super(message)
    this.name = 'OcrProcessingError'
    this.code = code
  }
}

/** Collapse any thrown value into a stable code safe for logs and responses. */
export function ocrErrorCode(error: unknown): string {
  if (error instanceof OcrProcessingError) return error.code
  if (error && typeof error === 'object') {
    if ('name' in error && error.name === 'AbortError') return 'provider_timeout'
    if ('status' in error && typeof error.status === 'number' && Number.isInteger(error.status) &&
      error.status >= 100 && error.status <= 599) {
      return `provider_http_${error.status}`
    }
    if ('code' in error && typeof error.code === 'string' && /^[a-z0-9_]{1,64}$/i.test(error.code)) {
      return error.code.toLowerCase()
    }
  }
  return 'processing_failed'
}

/** Log only operation, provider, stable error code and optional request UUID. */
export function logOcrError(event: string, fields: OcrLogFields): void {
  console.error(event, { ...fields })
}
