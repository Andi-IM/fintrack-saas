import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from '@/lib/zod'
import { OcrProcessingError } from './observability'
import { OCR_SCAN_TOKEN_TTL_MS } from './request-guards'

const MIN_SECRET_BYTES = 32

const scanTokenPayloadSchema = z.object({
  v: z.literal(1),
  u: z.string().min(1),
  h: z.string().min(1),
  exp: z.number(),
})

function getSecret(): Buffer {
  const secret = process.env.OCR_SCAN_TOKEN_SECRET
  if (!secret || Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    throw new OcrProcessingError('scan_token_config_invalid')
  }
  return Buffer.from(secret, 'utf8')
}

function hashRawText(rawText: string): string {
  return createHash('sha256').update(rawText, 'utf8').digest('base64url')
}

/**
 * Bind a bank statement re-parse request to the authenticated user and the
 * exact raw OCR text without storing the financial text in the token.
 */
export function createScanToken(userId: string, rawText: string, issuedAt = Date.now()): string {
  const payload = {
    v: 1 as const,
    u: userId,
    h: hashRawText(rawText),
    exp: issuedAt + OCR_SCAN_TOKEN_TTL_MS,
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', getSecret()).update(body).digest('base64url')
  return `${body}.${signature}`
}

/** Verify token signature, user binding, raw text hash and expiry (timing-safe). */
export function verifyScanToken(token: string, userId: string, rawText: string, now = Date.now()): boolean {
  try {
    const parts = token.split('.')
    if (parts.length !== 2) return false
    const [body, signature] = parts
    if (!body || !signature) return false

    const expectedSignature = createHmac('sha256', getSecret()).update(body).digest()
    const providedSignature = Buffer.from(signature, 'base64url')
    if (providedSignature.length !== expectedSignature.length) return false
    if (!timingSafeEqual(providedSignature, expectedSignature)) return false

    const payload = scanTokenPayloadSchema.safeParse(
      JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    )
    if (!payload.success) return false
    if (payload.data.u !== userId) return false
    if (payload.data.exp <= now) return false

    const expectedHash = Buffer.from(payload.data.h, 'utf8')
    const actualHash = Buffer.from(hashRawText(rawText), 'utf8')
    if (expectedHash.length !== actualHash.length) return false
    return timingSafeEqual(expectedHash, actualHash)
  } catch {
    return false
  }
}
