import { ocrSpace } from 'ocr-space-api-wrapper'
import { IExtractor, OcrRequestOptions } from './interfaces'
import { OcrProcessingError, logOcrError, ocrErrorCode } from './observability'

export class OcrSpaceExtractor implements IExtractor {
  supportedMimeTypes = ['application/pdf']

  canHandle(mimeType: string, context: { filename?: string; routeToDoctr?: boolean }): boolean {
    return this.supportedMimeTypes.includes(mimeType);
  }

  async extractText(base64Data: string, options?: OcrRequestOptions): Promise<string> {
    const apiKey = process.env.OCR_SPACE_API_KEY || 'helloworld'

    try {
      if (options?.signal?.aborted) {
        throw new OcrProcessingError('provider_timeout')
      }

      const dataUri = `data:application/pdf;base64,${base64Data}`
      const response = await ocrSpace(dataUri, {
        apiKey: apiKey,
        isTable: true,
        OCREngine: "3"
      })

      if (options?.signal?.aborted) {
        throw new OcrProcessingError('provider_timeout')
      }

      if (response && response.ParsedResults && response.ParsedResults.length > 0) {
        const rawText = (response.ParsedResults as { ParsedText: string }[]).map((res) => res.ParsedText).join('\n---PAGE_BREAK---\n')
        if (rawText && rawText.trim().length > 0) {
          return rawText
        }
      }

      if (response && response.ErrorMessage) {
        throw new OcrProcessingError('extractor_error')
      }

      throw new OcrProcessingError('empty_extraction')
    } catch (error) {
      if (error instanceof OcrProcessingError) throw error
      logOcrError('[OCR] extractor request failed', {
        operation: 'ocr_extract',
        provider: 'ocr_space',
        code: ocrErrorCode(error),
        requestId: options?.requestId,
      })
      throw new OcrProcessingError(ocrErrorCode(error), 'Failed to process PDF with OCR.space')
    }
  }
}
