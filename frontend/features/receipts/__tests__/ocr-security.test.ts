import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { reparseBankStatementWithAI, scanDocumentWithAI } from '@/features/receipts/actions/ocr'
import { createScanToken, verifyScanToken } from '@/lib/ocr/scan-token'

const mockProcess = vi.hoisted(() => vi.fn())
const mockLlmCreate = vi.hoisted(() => vi.fn())
const mockRequireVaultSession = vi.hoisted(() => vi.fn())
const mockAcquire = vi.hoisted(() => vi.fn())
const mockRelease = vi.hoisted(() => vi.fn())

vi.mock('@/lib/ocr/processor', () => ({
  documentProcessor: {
    process: mockProcess,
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

vi.mock('openai', () => ({
  default: class {
    chat: { completions: { create: (payload: unknown, options?: unknown) => Promise<unknown> } }

    constructor(config: unknown) {
      this.chat = {
        completions: {
          create: (payload: unknown, options?: unknown) => mockLlmCreate(config, payload, options),
        },
      }
    }
  },
}))

const SECRET = 's'.repeat(32)
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const SYNTHETIC_AMOUNT = 'SYNTHETIC-SECRET-AMOUNT-98765'
const SYNTHETIC_STORE = 'SYNTHETIC-STORE-NAME-4242'

const ORIGINAL_ENV = {
  MAKERS_API_KEY: process.env.MAKERS_API_KEY,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  MISTRAL_API_KEY: process.env.MISTRAL_API_KEY,
  OCR_SCAN_TOKEN_SECRET: process.env.OCR_SCAN_TOKEN_SECRET,
}

function createScanForm(context: 'Receipt' | 'BankStatement', file?: File) {
  const formData = new FormData()
  formData.append('file', file ?? new File([PNG_BYTES], 'statement.png', { type: 'image/png' }))
  formData.append('context', context)
  formData.append('timezoneOffset', '+07:00')
  return formData
}

interface ReparseInput {
  rawText: string
  scanToken?: string
  requestId?: string
  currentResult: {
    rawText: string
    bank: string
    statementPeriod: string
    openingBalance: number
    closingBalance: number
    items: {
      date: string
      name: string
      amount: number
      type: 'income' | 'expense'
      category: string
      bank: string
    }[]
  }
  timezoneOffset: string
  filename: string
}

function createReparseInput(rawText: string, scanToken: string): ReparseInput {
  return {
    rawText,
    scanToken,
    currentResult: {
      rawText,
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
  }
}

function captureConsole() {
  return [
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'info').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ]
}

function consoleContent(spies: MockInstance[]): string {
  return spies.map(spy => JSON.stringify(spy.mock.calls)).join('\n')
}

function validBankStatementResponse() {
  return {
    choices: [{
      message: {
        content: JSON.stringify({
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
        }),
      },
    }],
  }
}

describe('OCR action security', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.MAKERS_API_KEY
    delete process.env.MISTRAL_API_KEY
    process.env.GROQ_API_KEY = 'test-groq-key'
    process.env.OCR_SCAN_TOKEN_SECRET = SECRET

    mockRequireVaultSession.mockResolvedValue({ ok: true, userId: 'user-1', email: 'user@example.com' })
    mockAcquire.mockResolvedValue({ data: 'ok', error: null })
    mockRelease.mockResolvedValue({ data: true, error: null })
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('rejects unauthenticated scans and re-scans before provider or lease work', async () => {
    mockRequireVaultSession.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' })

    const scanResult = await scanDocumentWithAI(createScanForm('BankStatement'))
    const reparseResult = await reparseBankStatementWithAI(createReparseInput('text', 'token'))

    expect(scanResult).toEqual({ success: false, error: 'Unauthorized' })
    expect(reparseResult).toEqual({ success: false, error: 'Unauthorized' })
    expect(mockProcess).not.toHaveBeenCalled()
    expect(mockLlmCreate).not.toHaveBeenCalled()
    expect(mockAcquire).not.toHaveBeenCalled()
  })

  it('rejects nonmembers and membership lookup failures before provider work', async () => {
    mockRequireVaultSession.mockResolvedValue({ ok: false, status: 403, error: 'Forbidden' })
    expect(await scanDocumentWithAI(createScanForm('Receipt'))).toEqual({ success: false, error: 'Forbidden' })
    expect(await reparseBankStatementWithAI(createReparseInput('text', 'token'))).toEqual({ success: false, error: 'Forbidden' })

    mockRequireVaultSession.mockResolvedValue({ ok: false, status: 503, error: 'Authorization service unavailable' })
    const unavailable = await scanDocumentWithAI(createScanForm('Receipt'))
    expect(unavailable.success).toBe(false)
    expect(mockProcess).not.toHaveBeenCalled()
    expect(mockLlmCreate).not.toHaveBeenCalled()
    expect(mockAcquire).not.toHaveBeenCalled()
  })

  it('issues a scan token for bank statements and accepts it for re-parse', async () => {
    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    mockProcess.mockResolvedValue({
      bank: 'Bank Jago',
      statementPeriod: '01/08/2021',
      openingBalance: 100000,
      closingBalance: 150000,
      items: [],
      rawText,
    })

    const scanResult = await scanDocumentWithAI(createScanForm('BankStatement'))
    expect(scanResult.success).toBe(true)
    const scanToken = scanResult.success ? scanResult.data?.scanToken : undefined
    expect(typeof scanToken).toBe('string')

    mockLlmCreate.mockResolvedValue(validBankStatementResponse())
    const reparseResult = await reparseBankStatementWithAI(createReparseInput(rawText, scanToken!))

    expect(reparseResult.success).toBe(true)
    expect(mockProcess).toHaveBeenCalledTimes(1)
    expect(mockLlmCreate).toHaveBeenCalledTimes(1)
    expect(mockAcquire).toHaveBeenCalledTimes(2)
    expect(mockRelease).toHaveBeenCalledTimes(2)
  })

  it('rejects altered raw text, wrong user, expired and absent tokens without calling the provider', async () => {
    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    const token = createScanToken('user-1', rawText)

    const altered = await reparseBankStatementWithAI(createReparseInput(`${rawText} altered`, token))
    expect(altered).toEqual({ success: false, error: 'Unable to re-scan this statement.' })

    mockRequireVaultSession.mockResolvedValue({ ok: true, userId: 'user-2', email: 'other@example.com' })
    const wrongUser = await reparseBankStatementWithAI(createReparseInput(rawText, token))
    expect(wrongUser).toEqual({ success: false, error: 'Unable to re-scan this statement.' })

    mockRequireVaultSession.mockResolvedValue({ ok: true, userId: 'user-1', email: 'user@example.com' })
    const expiredToken = createScanToken('user-1', rawText, Date.now() - 31 * 60 * 1000)
    expect(verifyScanToken(expiredToken, 'user-1', rawText)).toBe(false)
    const expired = await reparseBankStatementWithAI(createReparseInput(rawText, expiredToken))
    expect(expired).toEqual({ success: false, error: 'Unable to re-scan this statement.' })

    const absentInput = createReparseInput(rawText, '')
    delete absentInput.scanToken
    const absent = await reparseBankStatementWithAI(absentInput)
    expect(absent.success).toBe(false)

    expect(mockLlmCreate).not.toHaveBeenCalled()
    expect(mockProcess).not.toHaveBeenCalled()
    expect(mockAcquire).not.toHaveBeenCalled()
  })

  it('fails closed when the scan token secret is missing or too short', async () => {
    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    const token = createScanToken('user-1', rawText)

    process.env.OCR_SCAN_TOKEN_SECRET = 'too-short'

    const reparse = await reparseBankStatementWithAI(createReparseInput(rawText, token))
    expect(reparse).toEqual({ success: false, error: 'Unable to re-scan this statement.' })

    mockProcess.mockResolvedValue({ bank: 'Bank Jago', items: [], rawText })
    const scan = await scanDocumentWithAI(createScanForm('BankStatement'))
    expect(scan.success).toBe(false)

    expect(mockLlmCreate).not.toHaveBeenCalled()
  })

  it('uses the caller requestId as the lease run id and rejects a duplicate in-flight scan', async () => {
    const REQUEST_ID = '9f0c1f8e-7a5d-4a5e-9d7e-3d2f5a6b7c8d'
    mockProcess.mockResolvedValue({ merchant: 'Test Store', total: 15000, items: [] })

    const form = createScanForm('Receipt')
    form.append('requestId', REQUEST_ID)
    const scan = await scanDocumentWithAI(form)

    expect(scan.success).toBe(true)
    expect(mockAcquire).toHaveBeenCalledWith({
      p_user_id: 'user-1',
      p_run_id: REQUEST_ID,
    })
    expect(mockRelease).toHaveBeenCalledWith({ p_run_id: REQUEST_ID })
    expect(mockProcess).toHaveBeenCalledTimes(1)

    mockAcquire.mockResolvedValueOnce({ data: 'user_busy', error: null })
    const duplicateForm = createScanForm('Receipt')
    duplicateForm.append('requestId', REQUEST_ID)
    const duplicate = await scanDocumentWithAI(duplicateForm)

    expect(duplicate).toEqual({
      success: false,
      error: 'Too many requests. Please try again shortly.',
    })
    expect(mockProcess).toHaveBeenCalledTimes(1)
  })

  it('validates requestId on scan and reparse inputs', async () => {
    const invalidScan = createScanForm('Receipt')
    invalidScan.append('requestId', 'not-a-uuid')
    const scanResult = await scanDocumentWithAI(invalidScan)
    expect(scanResult.success).toBe(false)
    expect(mockAcquire).not.toHaveBeenCalled()

    const REQUEST_ID = '9f0c1f8e-7a5d-4a5e-9d7e-3d2f5a6b7c8d'
    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    mockLlmCreate.mockResolvedValue(validBankStatementResponse())
    const reparse = await reparseBankStatementWithAI({
      ...createReparseInput(rawText, createScanToken('user-1', rawText)),
      requestId: REQUEST_ID,
    })
    expect(reparse.success).toBe(true)
    expect(mockAcquire).toHaveBeenCalledWith({
      p_user_id: 'user-1',
      p_run_id: REQUEST_ID,
    })
  })

  it('releases the lease on provider success and provider failure', async () => {
    mockProcess.mockRejectedValue(new Error('provider unavailable'))

    const scanFailure = await scanDocumentWithAI(createScanForm('Receipt'))
    expect(scanFailure).toEqual({ success: false, error: 'Unable to process this document.' })
    expect(mockProcess).toHaveBeenCalledTimes(1)
    expect(mockRelease).toHaveBeenCalledTimes(1)
    const acquireArgs = mockAcquire.mock.calls[0][0] as { p_user_id: string; p_run_id: string }
    const releaseArgs = mockRelease.mock.calls[0][0] as { p_run_id: string }
    expect(acquireArgs.p_user_id).toBe('user-1')
    expect(releaseArgs.p_run_id).toBe(acquireArgs.p_run_id)

    mockAcquire.mockClear()
    mockRelease.mockClear()
    mockProcess.mockClear()
    mockLlmCreate.mockRejectedValue(new Error('provider unavailable'))

    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    const reparseFailure = await reparseBankStatementWithAI(
      createReparseInput(rawText, createScanToken('user-1', rawText))
    )
    expect(reparseFailure).toEqual({ success: false, error: 'Unable to re-scan this statement.' })
    expect(mockLlmCreate).toHaveBeenCalledTimes(1)
    expect(mockAcquire).toHaveBeenCalledTimes(1)
    expect(mockRelease).toHaveBeenCalledTimes(1)
  })

  it.each(['rate_limited', 'user_busy', 'global_busy'])(
    'returns a generic retry failure for lease result %s without provider work',
    async (leaseResult) => {
      mockAcquire.mockResolvedValue({ data: leaseResult, error: null })

      const scan = await scanDocumentWithAI(createScanForm('Receipt'))
      const rawText = '02/08/2021 Transfer Kredit 50.000,00'
      const reparse = await reparseBankStatementWithAI(
        createReparseInput(rawText, createScanToken('user-1', rawText))
      )

      expect(scan).toEqual({ success: false, error: 'Too many requests. Please try again shortly.' })
      expect(reparse).toEqual({ success: false, error: 'Too many requests. Please try again shortly.' })
      expect(mockProcess).not.toHaveBeenCalled()
      expect(mockLlmCreate).not.toHaveBeenCalled()
      expect(mockRelease).not.toHaveBeenCalled()
    }
  )

  it('rejects uploads over 4 MiB and files with invalid magic bytes before lease or provider work', async () => {
    const oversized = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'huge.pdf', { type: 'application/pdf' })
    const oversizedResult = await scanDocumentWithAI(createScanForm('BankStatement', oversized))
    expect(oversizedResult.success).toBe(false)

    const invalidMagic = new File(['not really a pdf'], 'fake.pdf', { type: 'application/pdf' })
    const invalidResult = await scanDocumentWithAI(createScanForm('BankStatement', invalidMagic))
    expect(invalidResult).toEqual({
      success: false,
      error: 'Unsupported file type. Upload a PDF, JPEG, PNG, or WebP file.',
    })

    const longName = new File([PNG_BYTES], `${'a'.repeat(256)}.png`, { type: 'image/png' })
    const longNameResult = await scanDocumentWithAI(createScanForm('BankStatement', longName))
    expect(longNameResult.success).toBe(false)

    expect(mockProcess).not.toHaveBeenCalled()
    expect(mockAcquire).not.toHaveBeenCalled()
  })

  it('rejects an over-limit final prompt instead of truncating and makes no provider call', async () => {
    const rawText = 'x'.repeat(199_900)
    const hugeItemName = 'y'.repeat(39_000)
    const scanToken = createScanToken('user-1', rawText)

    const result = await reparseBankStatementWithAI({
      rawText,
      scanToken,
      currentResult: {
        bank: 'Bank Jago',
        items: [{
          date: '2021-08-02',
          name: hugeItemName,
          amount: 50000,
          type: 'income',
          category: 'Transfer',
          bank: 'Bank Jago',
        }],
      },
      timezoneOffset: '+07:00',
      filename: 'statement.pdf',
    })

    expect(result).toEqual({ success: false, error: 'Unable to re-scan this statement.' })
    expect(mockLlmCreate).not.toHaveBeenCalled()
    expect(mockRelease).toHaveBeenCalledTimes(1)
  })

  it('passes an abort signal to the provider request', async () => {
    const rawText = '02/08/2021 Transfer Kredit 50.000,00'
    mockLlmCreate.mockResolvedValue(validBankStatementResponse())

    const result = await reparseBankStatementWithAI(
      createReparseInput(rawText, createScanToken('user-1', rawText))
    )

    expect(result.success).toBe(true)
    const requestOptions = mockLlmCreate.mock.calls[0][2] as { signal?: AbortSignal }
    expect(requestOptions.signal).toBeInstanceOf(AbortSignal)
  })

  it('keeps synthetic document text out of captured logs and failure responses', async () => {
    const spies = captureConsole()
    const rawText = `${SYNTHETIC_STORE} TOTAL ${SYNTHETIC_AMOUNT}`

    try {
      mockProcess.mockResolvedValue({
        merchant: SYNTHETIC_STORE,
        total: 98765,
        rawText,
      })
      const scanSuccess = await scanDocumentWithAI(createScanForm('BankStatement'))
      expect(scanSuccess.success).toBe(true)

      mockProcess.mockRejectedValue(new Error(`upstream body ${SYNTHETIC_STORE} ${SYNTHETIC_AMOUNT}`))
      const scanFailure = await scanDocumentWithAI(createScanForm('BankStatement'))
      expect(scanFailure).toEqual({ success: false, error: 'Unable to process this document.' })

      mockLlmCreate.mockRejectedValue(new Error(`provider body ${SYNTHETIC_STORE} ${SYNTHETIC_AMOUNT}`))
      const reparseFailure = await reparseBankStatementWithAI(
        createReparseInput(rawText, createScanToken('user-1', rawText))
      )
      expect(reparseFailure).toEqual({ success: false, error: 'Unable to re-scan this statement.' })

      mockLlmCreate.mockResolvedValue({
        choices: [{
          message: {
            content: JSON.stringify({
              bank: SYNTHETIC_STORE,
              items: [{
                date: '2021-08-02',
                name: SYNTHETIC_AMOUNT,
                amount: 98765,
                type: 'income',
                category: 'Transfer',
                bank: SYNTHETIC_STORE,
              }],
            }),
          },
        }],
      })
      const reparseSuccess = await reparseBankStatementWithAI(
        createReparseInput(rawText, createScanToken('user-1', rawText))
      )
      expect(reparseSuccess.success).toBe(true)

      const captured = consoleContent(spies)
      expect(captured).not.toContain(SYNTHETIC_AMOUNT)
      expect(captured).not.toContain(SYNTHETIC_STORE)
      expect(JSON.stringify(scanFailure)).not.toContain(SYNTHETIC_AMOUNT)
      expect(JSON.stringify(scanFailure)).not.toContain(SYNTHETIC_STORE)
      expect(JSON.stringify(reparseFailure)).not.toContain(SYNTHETIC_AMOUNT)
      expect(JSON.stringify(reparseFailure)).not.toContain(SYNTHETIC_STORE)
    } finally {
      spies.forEach(spy => spy.mockRestore())
    }
  })
})
