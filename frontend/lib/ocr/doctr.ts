import { IExtractor, OcrRequestOptions } from './interfaces'
import { OcrProcessingError, logOcrError, ocrErrorCode } from './observability'

export class DoctrOcrExtractor implements IExtractor {
  supportedMimeTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']

  canHandle(mimeType: string, _context: { filename?: string; routeToDoctr?: boolean }): boolean {
    return this.supportedMimeTypes.includes(mimeType)
  }

  async extractText(base64Data: string, options?: OcrRequestOptions): Promise<string> {
    const serviceUrl = process.env.OCR_SERVICE_URL
    const apiKey = process.env.OCR_API_KEY
    const modalKey = process.env.OCR_MODAL_TOKEN_ID?.trim()
    const modalSecret = process.env.OCR_MODAL_TOKEN_SECRET?.trim()

    if (!serviceUrl) {
      throw new Error('OCR_SERVICE_URL is not configured. Please add it to your environment variables.')
    }
    if (!apiKey) {
      throw new Error('OCR_API_KEY is not configured. Please add it to your environment variables.')
    }
    if (!modalKey || !modalSecret) {
      throw new Error('OCR Modal proxy credentials are not configured')
    }

    try {
      // Reconstruct buffer from base64
      const buffer = Buffer.from(base64Data, 'base64')

      // Determine file extension and name from magic bytes.
      const isPdf = base64Data.startsWith('JVBERi')
      let filename = 'document.png'
      let mimeType = 'image/png'

      if (isPdf) {
        filename = 'document.pdf'
        mimeType = 'application/pdf'
      } else if (base64Data.startsWith('/9j/')) {
        filename = 'document.jpg'
        mimeType = 'image/jpeg'
      } else if (base64Data.startsWith('UklGR')) {
        filename = 'document.webp'
        mimeType = 'image/webp'
      }

      const blob = new Blob([buffer], { type: mimeType })
      const formData = new FormData()
      formData.append('file', blob, filename)

      const response = await fetch(serviceUrl, {
        method: 'POST',
        headers: {
          'X-API-Key': apiKey,
          'Modal-Key': modalKey,
          'Modal-Secret': modalSecret,
        },
        body: formData,
        signal: options?.signal,
      })

      if (!response.ok) {
        throw new OcrProcessingError(`provider_http_${response.status}`)
      }

      const result = await response.json()

      if (result.status === 'success' && result.data && Array.isArray(result.data.pages)) {
        const rawText = (result.data.pages as { full_text: string }[]).map((page) => page.full_text).join('\n---PAGE_BREAK---\n')
        if (rawText && rawText.trim().length > 0) {
          return rawText
        }
      }

      if (result.status === 'error') {
        throw new OcrProcessingError('extractor_error')
      }

      throw new OcrProcessingError('empty_extraction')
    } catch (error) {
      if (error instanceof OcrProcessingError) throw error
      logOcrError('[OCR] extractor request failed', {
        operation: 'ocr_extract',
        provider: 'doctr',
        code: ocrErrorCode(error),
        requestId: options?.requestId,
      })
      throw new OcrProcessingError(ocrErrorCode(error), 'Failed to extract text with docTR OCR service')
    }
  }
}
