export const RAW_OCR_TEXT_MAX_LENGTH = 200_000
export const REPARSE_PROMPT_INPUT_MAX_LENGTH = 240_000
export const MAX_OCR_PROVIDER_PROMPT_LENGTH = 240_000
export const MAX_OCR_PROVIDER_TIMEOUT_MS = 120_000
export const MAX_OCR_UPLOAD_BYTES = 4 * 1024 * 1024
export const MAX_OCR_FILENAME_LENGTH = 255
export const OCR_SCAN_TOKEN_TTL_MS = 30 * 60 * 1000

export type SupportedOcrMimeType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp'

/** Detect the real document type from magic bytes instead of trusting MIME metadata. */
export function detectSupportedMimeType(bytes: Uint8Array): SupportedOcrMimeType | null {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  ) {
    return 'application/pdf'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}
