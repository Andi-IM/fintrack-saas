import { describe, it, expect, vi, beforeEach } from 'vitest'
import { reparseBankStatementWithAI, scanDocumentWithAI } from '@/features/receipts/actions/ocr'
import { documentProcessor } from '@/lib/ocr/processor'
import { createScanToken } from '@/lib/ocr/scan-token'

const mockReparse = vi.hoisted(() => vi.fn())
const mockRequireVaultSession = vi.hoisted(() => vi.fn())
const mockAcquire = vi.hoisted(() => vi.fn())
const mockRelease = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ocr/processor', () => ({
  documentProcessor: {
    process: vi.fn(),
  },
}))

vi.mock('@/lib/ocr/openai-parser', () => ({
  OpenAIBankStatementParser: class {
    reparse = mockReparse
  },
}))

vi.mock('@/lib/auth/vault-guard', () => ({
  requireVaultSession: mockRequireVaultSession,
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (name: string, args: Record<string, unknown>) =>
      name === 'acquire_ocr_lease' ? mockAcquire(args) : mockRelease(args),
  }),
}))

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

function createPngFile() {
  return new File([PNG_BYTES], 'receipt.png', { type: 'image/png' })
}

describe('ocr server actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.OCR_SCAN_TOKEN_SECRET = 'a'.repeat(32)
    mockRequireVaultSession.mockResolvedValue({ ok: true, userId: 'user-1', email: 'user@example.com' })
    mockAcquire.mockResolvedValue({ data: 'ok', error: null })
    mockRelease.mockResolvedValue({ data: true, error: null })
  })

  it('rejects unauthenticated callers before touching the provider', async () => {
    mockRequireVaultSession.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' })
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'Receipt')

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Unauthorized')
    expect(documentProcessor.process).not.toHaveBeenCalled()
  })

  it('returns error when no file is provided', async () => {
    const formData = new FormData()
    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('No valid file provided')
  })

  it('returns error when file is a string instead of File/Blob', async () => {
    const formData = new FormData()
    formData.append('file', 'not-a-file')
    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('No valid file provided')
  })

  it('returns field errors when validation fails', async () => {
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'InvalidContext')

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Invalid input')
    expect((result as { success: false; fieldErrors?: Record<string, string[]> }).fieldErrors).toBeDefined()
    expect((result as { success: false; fieldErrors?: Record<string, string[]> }).fieldErrors?.context).toBeDefined()
  })

  it('returns success when processing returns valid result', async () => {
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'Receipt')
    formData.append('timezoneOffset', '+07:00')

    const mockResult = { id: 'ocr-1', text: 'Scanned receipt details' }
    vi.mocked(documentProcessor.process).mockResolvedValue(mockResult as never)

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(true)
    expect(result.success && result.data).toEqual(mockResult)
    expect(documentProcessor.process).toHaveBeenCalledWith(
      expect.any(File),
      'Receipt',
      '+07:00',
      expect.objectContaining({
        mimeType: 'image/png',
        requestId: expect.any(String),
        signal: expect.any(AbortSignal),
      })
    )
  })

  it('returns generic failure when process returns null/undefined', async () => {
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'BankStatement')

    vi.mocked(documentProcessor.process).mockResolvedValue(null as never)

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Unable to process this document.')
  })

  it('returns stable generic failure when processor throws without leaking provider details', async () => {
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'Receipt')

    vi.mocked(documentProcessor.process).mockRejectedValue(new Error('OCR engine offline: SYNTHETIC-SECRET-AMOUNT-98765'))

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Unable to process this document.')
  })

  it('returns a scanToken alongside the OCR result for bank statement scans', async () => {
    const formData = new FormData()
    formData.append('file', createPngFile())
    formData.append('context', 'BankStatement')

    vi.mocked(documentProcessor.process).mockResolvedValue({
      bank: 'Bank Jago',
      items: [],
      rawText: 'raw statement text',
    } as never)

    const result = await scanDocumentWithAI(formData)

    expect(result.success).toBe(true)
    expect(result.success && typeof result.data?.scanToken).toBe('string')
    expect(result.success && result.data?.rawText).toBe('raw statement text')
  })

  it('rejects re-scan input when currentResult does not match the OCR result shape', async () => {
    const result = await reparseBankStatementWithAI({
      rawText: 'valid raw OCR text',
      currentResult: {
        bank: 'Bank Jago',
        unsupportedField: 'not part of OCRResult',
      },
    })

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Invalid re-scan input')
    expect(mockReparse).not.toHaveBeenCalled()
  })

  it('rejects oversized combined raw OCR text and currentResult before invoking the parser', async () => {
    const rawText = 'x'.repeat(200_000)
    const result = await reparseBankStatementWithAI({
      rawText,
      scanToken: createScanToken('user-1', rawText),
      currentResult: {
        rawText: 'y'.repeat(39_950),
        bank: 'Bank Jago',
        statementPeriod: '01/08/2021',
        items: [],
      },
    })

    expect(result.success).toBe(false)
    expect((result as { success: false; error: string }).error).toBe('Re-scan input is too large. Reduce the current parsed result before trying again.')
    expect(mockReparse).not.toHaveBeenCalled()
  })

  it('re-parses valid bank statement input with the validated OCR result shape', async () => {
    mockReparse.mockResolvedValue({
      bank: 'Bank Jago',
      statementPeriod: '01/08/2021',
      items: [],
    })

    const rawText = 'valid raw OCR text'
    const result = await reparseBankStatementWithAI({
      rawText,
      scanToken: createScanToken('user-1', rawText),
      currentResult: {
        rawText: 'valid raw OCR text',
        bank: 'Bank Jago',
        statementPeriod: '01/08/2021',
        openingBalance: 100000,
        closingBalance: 150000,
        items: [{
          date: '2021-08-02T00:00:00+07:00',
          name: 'Transfer',
          amount: 50000,
          type: 'income',
          category: 'Transfer',
          bank: 'Bank Jago',
        }],
      },
      timezoneOffset: '+07:00',
      filename: 'statement.pdf',
    })

    expect(result.success).toBe(true)
    expect(mockReparse).toHaveBeenCalledWith(
      'valid raw OCR text',
      expect.objectContaining({ bank: 'Bank Jago' }),
      '+07:00',
      'statement.pdf',
      expect.objectContaining({
        requestId: expect.any(String),
        signal: expect.any(AbortSignal),
      })
    )
    expect(result.success && result.data?.rawText).toBe('valid raw OCR text')
  })
})
