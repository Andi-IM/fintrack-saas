import { OCRResult } from './types'
import { IParser, IReceiptParser, OcrRequestOptions } from './interfaces'
import { OpenAIReceiptParser } from './openai-parser'

export class ReceiptParser implements IParser {
  context = 'Receipt' as const
  private receiptParsers: IReceiptParser[]

  constructor(receiptParsers?: IReceiptParser[]) {
    this.receiptParsers = receiptParsers ?? [
      new OpenAIReceiptParser(),
    ]
  }

  async parse(text: string, timezoneOffset?: string, filename?: string, options?: OcrRequestOptions): Promise<OCRResult> {
    for (const receiptParser of this.receiptParsers) {
      if (receiptParser.identify(text)) {
        return await receiptParser.parse(text, timezoneOffset, filename, options)
      }
    }

    throw new Error(
      'Format resit tidak didukung. Tipe resit yang didukung saat ini: ' +
      this.receiptParsers.map(p => p.receiptName).join(', ')
    )
  }
}
