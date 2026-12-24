import { IExtractor, IParser, OcrRequestOptions } from './interfaces'
import { OCRResult } from './types'
import { DoctrOcrExtractor } from './doctr'
import { ReceiptParser } from './receipt-parser'
import { BankStatementParser } from './bank-statement-parser'
import { SeabankParser } from './banks/seabank-parser'
import { JagoParser } from './banks/jago-parser'
import { BniParser } from './banks/bni-parser'
import { BsiParser } from './banks/bsi-parser'
import { OcrProcessingError, logOcrError, ocrErrorCode } from './observability'
import { MAX_OCR_UPLOAD_BYTES, RAW_OCR_TEXT_MAX_LENGTH } from './request-guards'
import { extractAccountIdentity } from './account-identity'

import { OpenAIReceiptParser, OpenAIBankStatementParser } from './openai-parser'

interface ProcessOptions extends OcrRequestOptions {
  mimeType?: string
}

export class DocumentProcessor {
  private static readonly instance: DocumentProcessor = new DocumentProcessor()
  private extractors: IExtractor[] = []
  private parsers: IParser[] = []

  private constructor() {
    // Register default strategies
    this.registerExtractor(new DoctrOcrExtractor())
    
    this.registerParser(new ReceiptParser([
      new OpenAIReceiptParser(),
    ]))
    this.registerParser(new BankStatementParser([
      new BniParser(),
      new JagoParser(),
      new SeabankParser(),
      new BsiParser(),
      new OpenAIBankStatementParser(),
    ]))
  }

  public static getInstance(): DocumentProcessor {
    return DocumentProcessor.instance
  }

  registerExtractor(extractor: IExtractor) {
    this.extractors.push(extractor)
  }

  registerParser(parser: IParser) {
    this.parsers.push(parser)
  }

  async process(file: File, context: 'Receipt' | 'BankStatement', timezoneOffset?: string, options?: ProcessOptions): Promise<OCRResult | null> {
    // 1. Convert File to base64
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength > MAX_OCR_UPLOAD_BYTES) {
      throw new OcrProcessingError('file_too_large')
    }
    const base64Data = Buffer.from(bytes).toString('base64')
    const mimeType = options?.mimeType ?? (file.type || this.inferMimeType(file.name))

    // 2. Filter capable extractors
    const capableExtractors = this.extractors.filter(e =>
      e.canHandle(mimeType, { filename: file.name })
    )

    if (capableExtractors.length === 0) {
      throw new OcrProcessingError('unsupported_file_type')
    }

    let rawText = ''

    // 3. Try each capable extractor until one succeeds
    for (const extractor of capableExtractors) {
      try {
        rawText = await extractor.extractText(base64Data, { signal: options?.signal, requestId: options?.requestId })

        if (rawText && rawText.trim().length > 0) {
          break // Success!
        }
      } catch (error) {
        if (options?.signal?.aborted) {
          throw new OcrProcessingError('provider_timeout')
        }
        logOcrError('[OCR] extractor failed', {
          operation: 'ocr_extract',
          provider: extractor.constructor.name,
          code: ocrErrorCode(error),
          requestId: options?.requestId,
        })
        continue // Try next one
      }
    }

    if (!rawText || rawText.trim().length === 0) {
      throw new OcrProcessingError('extraction_failed', 'Failed to extract text from file.')
    }

    if (rawText.length > RAW_OCR_TEXT_MAX_LENGTH) {
      throw new OcrProcessingError('raw_text_too_large')
    }

    // 4. Select Parser based on context
    const parser = this.parsers.find(p => p.context === context)
    if (!parser) {
      throw new OcrProcessingError('unsupported_context')
    }

    // 5. Parse Text
    const result = await parser.parse(rawText, timezoneOffset, file.name, {
      signal: options?.signal,
      requestId: options?.requestId,
    })
    if (!result) return result
    // Statement identity (last4 + explicit currency) is extracted generically
    // from the raw text so every bank parser benefits without each one
    // re-implementing account-number handling. Receipts are excluded: a
    // number printed there is usually the counterparty's, not the owner's.
    const identity = context === 'BankStatement'
      ? extractAccountIdentity(rawText)
      : { accountLast4: result.accountLast4 ?? null, currency: result.currency ?? null }
    return { ...result, ...identity, rawText }
  }

  private inferMimeType(filename: string): string {
    const ext = filename.split('.').pop()?.toLowerCase()
    switch (ext) {
      case 'pdf': return 'application/pdf'
      case 'jpg':
      case 'jpeg': return 'image/jpeg'
      case 'png': return 'image/png'
      case 'webp': return 'image/webp'
      default: return 'application/octet-stream'
    }
  }
}

// Export a singleton instance
export const documentProcessor = DocumentProcessor.getInstance()
