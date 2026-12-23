import { OCRResult } from './types'
import { IParser, IBankParser, OcrRequestOptions } from './interfaces'
import { OcrProcessingError, logOcrError, ocrErrorCode } from './observability'
import { SeabankParser } from './banks/seabank-parser'
import { JagoParser } from './banks/jago-parser'
import { BniParser } from './banks/bni-parser'
import { BsiParser } from './banks/bsi-parser'
import { OpenAIBankStatementParser } from './openai-parser'

export class BankStatementParser implements IParser {
  context = 'BankStatement' as const
  private bankParsers: IBankParser[]

  constructor(bankParsers?: IBankParser[]) {
    this.bankParsers = bankParsers ?? [
      new BniParser(),
      new JagoParser(),
      new SeabankParser(),
      new BsiParser(),
      new OpenAIBankStatementParser(),
    ]
  }

  async parse(text: string, timezoneOffset?: string, filename?: string, options?: OcrRequestOptions): Promise<OCRResult> {
    const parserFailures: string[] = []

    for (const bankParser of this.bankParsers) {
      if (bankParser.identify(text)) {
        try {
          const result = await bankParser.parse(text, timezoneOffset, filename, options)
          if (result && result.items && result.items.length > 0) {
            return result
          } else {
            const reason = `${bankParser.bankName} returned 0 items`
            parserFailures.push(reason)
            console.warn(`[OCR] Parser ${reason}, falling back to next parser...`)
          }
        } catch (e) {
          const code = ocrErrorCode(e)
          parserFailures.push(`${bankParser.bankName}: ${code}`)
          logOcrError('[OCR] parser failed, falling back to next parser.', {
            operation: 'bank_statement_parse',
            provider: bankParser.bankName,
            code,
            requestId: options?.requestId,
          })
        }
      }
    }

    if (parserFailures.length > 0) {
      throw new OcrProcessingError(
        'bank_statement_parse_failed',
        `Gagal memproses bank statement. Detail parser: ${parserFailures.join('; ')}`
      )
    }

    throw new Error(
      'Format bank statement tidak didukung. Bank yang didukung saat ini: ' +
      this.bankParsers.map(p => p.bankName).join(', ')
    )
  }
}
