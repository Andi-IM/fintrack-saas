import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createStatementReaderJob,
  getStatementReaderJob,
  isStatementReaderPilotAvailable,
} from '@/features/receipts/actions/statement-reader'

const mockRequireVaultSession = vi.hoisted(() => vi.fn())
const mockUpload = vi.hoisted(() => vi.fn())
const mockRemove = vi.hoisted(() => vi.fn())
const mockInsert = vi.hoisted(() => vi.fn())
const mockMaybeSingle = vi.hoisted(() => vi.fn())
const mockEqUser = vi.hoisted(() => vi.fn())
const mockEqId = vi.hoisted(() => vi.fn())
const mockSelect = vi.hoisted(() => vi.fn())
const mockFrom = vi.hoisted(() => vi.fn())
const mockStorageFrom = vi.hoisted(() => vi.fn())

vi.mock('@/lib/auth/vault-guard', () => ({
  requireVaultSession: mockRequireVaultSession,
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    storage: { from: mockStorageFrom },
    from: mockFrom,
  })),
}))

const PILOT_USER_ID = '550e8400-e29b-41d4-a716-446655440000'
const OTHER_USER_ID = '550e8400-e29b-41d4-a716-446655440001'
const JOB_ID = '550e8400-e29b-41d4-a716-446655440002'

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7 fake statement body')
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

function pdfFormData(name = 'statement.pdf', timezoneOffset?: string): FormData {
  const formData = new FormData()
  formData.append('file', new File([PDF_BYTES], name, { type: 'application/pdf' }))
  if (timezoneOffset !== undefined) formData.append('timezoneOffset', timezoneOffset)
  return formData
}

const validResult = {
  bank: 'BSI',
  statementPeriod: '01/12/2026',
  openingBalance: 2_000_000,
  closingBalance: 1_750_000,
  items: [
    {
      date: '2026-12-03T08:00:00+07:00',
      name: 'Transfer keluar',
      amount: 250_000,
      type: 'expense',
      category: 'Transfer',
      bank: 'BSI',
    },
  ],
}

describe('statement reader pilot actions', () => {
  const originalAllowlist = process.env.STATEMENT_READER_PILOT_USER_IDS

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.STATEMENT_READER_PILOT_USER_IDS = PILOT_USER_ID
    mockRequireVaultSession.mockResolvedValue({
      ok: true,
      userId: PILOT_USER_ID,
      email: 'pilot@example.com',
    })
    mockUpload.mockResolvedValue({ data: { path: 'x' }, error: null })
    mockRemove.mockResolvedValue({ data: [], error: null })
    mockInsert.mockResolvedValue({ error: null })
    mockStorageFrom.mockReturnValue({ upload: mockUpload, remove: mockRemove })
    mockMaybeSingle.mockResolvedValue({ data: null, error: null })
    mockEqUser.mockReturnValue({ maybeSingle: mockMaybeSingle })
    mockEqId.mockReturnValue({ eq: mockEqUser })
    mockSelect.mockReturnValue({ eq: mockEqId })
    mockFrom.mockReturnValue({ insert: mockInsert, select: mockSelect })
  })

  afterEach(() => {
    if (originalAllowlist === undefined) {
      delete process.env.STATEMENT_READER_PILOT_USER_IDS
    } else {
      process.env.STATEMENT_READER_PILOT_USER_IDS = originalAllowlist
    }
  })

  describe('isStatementReaderPilotAvailable', () => {
    it('is available only for the allowlisted account', async () => {
      await expect(isStatementReaderPilotAvailable()).resolves.toEqual({
        success: true,
        data: { available: true },
      })
    })

    it('is unavailable when the allowlist is unset (fail closed)', async () => {
      delete process.env.STATEMENT_READER_PILOT_USER_IDS
      await expect(isStatementReaderPilotAvailable()).resolves.toEqual({
        success: true,
        data: { available: false },
      })
    })

    it('is unavailable for a signed-in user who is not allowlisted', async () => {
      mockRequireVaultSession.mockResolvedValue({
        ok: true,
        userId: OTHER_USER_ID,
        email: 'other@example.com',
      })
      await expect(isStatementReaderPilotAvailable()).resolves.toEqual({
        success: true,
        data: { available: false },
      })
    })

    it('is unavailable without a vault session', async () => {
      mockRequireVaultSession.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' })
      await expect(isStatementReaderPilotAvailable()).resolves.toEqual({
        success: true,
        data: { available: false },
      })
    })
  })

  describe('createStatementReaderJob auth and allowlist', () => {
    it.each([
      [401, 'Unauthorized'],
      [403, 'Forbidden'],
      [503, 'Service unavailable. Please try again shortly.'],
    ])('maps vault guard status %s to a stable error', async (status, error) => {
      mockRequireVaultSession.mockResolvedValue({ ok: false, status, error: 'raw guard error' })
      await expect(createStatementReaderJob(pdfFormData())).resolves.toEqual({
        success: false,
        error,
      })
      expect(mockUpload).not.toHaveBeenCalled()
    })

    it('refuses when the allowlist is empty, before touching storage', async () => {
      process.env.STATEMENT_READER_PILOT_USER_IDS = ''
      const result = await createStatementReaderJob(pdfFormData())
      expect(result).toEqual({
        success: false,
        error: 'Statement reader pilot is not available for this account.',
      })
      expect(mockUpload).not.toHaveBeenCalled()
      expect(mockInsert).not.toHaveBeenCalled()
    })

    it('refuses a user who is not on the allowlist', async () => {
      mockRequireVaultSession.mockResolvedValue({
        ok: true,
        userId: OTHER_USER_ID,
        email: 'other@example.com',
      })
      const result = await createStatementReaderJob(pdfFormData())
      expect(result.success).toBe(false)
      expect(mockUpload).not.toHaveBeenCalled()
    })
  })

  describe('createStatementReaderJob file validation', () => {
    it('rejects a missing file and a string file entry', async () => {
      await expect(createStatementReaderJob(new FormData())).resolves.toEqual({
        success: false,
        error: 'No valid file provided',
      })
      const formData = new FormData()
      formData.append('file', 'not-a-file')
      await expect(createStatementReaderJob(formData)).resolves.toEqual({
        success: false,
        error: 'No valid file provided',
      })
    })

    it('rejects an invalid timezone offset', async () => {
      await expect(createStatementReaderJob(pdfFormData('statement.pdf', 'UTC+7'))).resolves.toEqual({
        success: false,
        error: 'Invalid input',
      })
      expect(mockUpload).not.toHaveBeenCalled()
    })

    it('rejects an empty file', async () => {
      const formData = new FormData()
      formData.append('file', new File([], 'statement.pdf', { type: 'application/pdf' }))
      await expect(createStatementReaderJob(formData)).resolves.toEqual({
        success: false,
        error: 'No valid file provided',
      })
    })

    it('rejects a file over the 4 MB limit', async () => {
      const formData = new FormData()
      const big = new Uint8Array(4 * 1024 * 1024 + 1)
      big.set(PDF_BYTES)
      formData.append('file', new File([big], 'statement.pdf', { type: 'application/pdf' }))
      await expect(createStatementReaderJob(formData)).resolves.toEqual({
        success: false,
        error: 'File is too large. Maximum upload size is 4 MB.',
      })
      expect(mockUpload).not.toHaveBeenCalled()
    })

    it('rejects an over-long filename', async () => {
      const result = await createStatementReaderJob(pdfFormData(`${'a'.repeat(256)}.pdf`))
      expect(result).toEqual({ success: false, error: 'Filename is too long.' })
    })

    it('rejects unsupported content by magic bytes, not declared MIME', async () => {
      const formData = new FormData()
      formData.append(
        'file',
        new File([new TextEncoder().encode('plain text, not a statement')], 'statement.pdf', {
          type: 'application/pdf',
        })
      )
      await expect(createStatementReaderJob(formData)).resolves.toEqual({
        success: false,
        error: 'Unsupported file type. Upload a PDF, JPEG, PNG, or WebP file.',
      })
      expect(mockUpload).not.toHaveBeenCalled()
    })
  })

  describe('createStatementReaderJob happy path and compensation', () => {
    it('uploads under the user prefix and inserts a pending job', async () => {
      const result = await createStatementReaderJob(pdfFormData('statement.pdf', '+07:00'))

      expect(result.success).toBe(true)
      const jobId = result.success ? result.data.jobId : ''
      expect(jobId).toMatch(/^[0-9a-f-]{36}$/)
      expect(result.success && result.data.status).toBe('pending')
      expect(mockStorageFrom).toHaveBeenCalledWith('statement-reader-jobs')
      expect(mockUpload).toHaveBeenCalledWith(
        `${PILOT_USER_ID}/${jobId}.pdf`,
        expect.any(Buffer),
        { contentType: 'application/pdf', upsert: false }
      )
      expect(mockFrom).toHaveBeenCalledWith('statement_reader_jobs')
      expect(mockInsert).toHaveBeenCalledWith({
        id: jobId,
        user_id: PILOT_USER_ID,
        status: 'pending',
        file_path: `${PILOT_USER_ID}/${jobId}.pdf`,
        filename: 'statement.pdf',
        mime_type: 'application/pdf',
        file_size: PDF_BYTES.byteLength,
        timezone_offset: '+07:00',
      })
      expect(mockRemove).not.toHaveBeenCalled()
    })

    it('derives the extension from magic bytes for images and defaults timezone to null', async () => {
      const formData = new FormData()
      formData.append('file', new File([PNG_BYTES], 'statement.pdf', { type: 'application/pdf' }))

      const result = await createStatementReaderJob(formData)

      expect(result.success).toBe(true)
      const jobId = result.success ? result.data.jobId : ''
      expect(mockUpload).toHaveBeenCalledWith(
        `${PILOT_USER_ID}/${jobId}.png`,
        expect.any(Buffer),
        { contentType: 'image/png', upsert: false }
      )
      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({ mime_type: 'image/png', timezone_offset: null })
      )
    })

    it('fails generically when the storage upload fails', async () => {
      mockUpload.mockResolvedValue({ data: null, error: { message: 'bucket exploded' } })
      await expect(createStatementReaderJob(pdfFormData())).resolves.toEqual({
        success: false,
        error: 'Unable to start the statement reader job.',
      })
      expect(mockInsert).not.toHaveBeenCalled()
    })

    it('removes the uploaded file when the job insert fails', async () => {
      mockInsert.mockResolvedValue({ error: { code: '42501', message: 'rls denied' } })
      const result = await createStatementReaderJob(pdfFormData())
      expect(result).toEqual({
        success: false,
        error: 'Unable to start the statement reader job.',
      })
      expect(mockRemove).toHaveBeenCalledTimes(1)
      const uploadedPath = mockUpload.mock.calls[0][0] as string
      expect(mockRemove).toHaveBeenCalledWith([uploadedPath])
    })

    it('reports a busy account when an active job already exists (unique violation)', async () => {
      mockInsert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })
      const result = await createStatementReaderJob(pdfFormData())
      expect(result).toEqual({
        success: false,
        error: 'A statement reader job is already in progress. Please wait for it to finish.',
      })
      expect(mockRemove).toHaveBeenCalledTimes(1)
    })
  })

  describe('getStatementReaderJob', () => {
    it('refuses non-allowlisted users before querying', async () => {
      process.env.STATEMENT_READER_PILOT_USER_IDS = OTHER_USER_ID
      const result = await getStatementReaderJob(JOB_ID)
      expect(result.success).toBe(false)
      expect(mockFrom).not.toHaveBeenCalled()
    })

    it('rejects a non-UUID job id as not found', async () => {
      await expect(getStatementReaderJob('not-a-uuid')).resolves.toEqual({
        success: false,
        error: 'Statement reader job not found.',
      })
      expect(mockFrom).not.toHaveBeenCalled()
    })

    it('scopes the query to the signed-in user and hides other users jobs', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: null })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: false,
        error: 'Statement reader job not found.',
      })
      expect(mockSelect).toHaveBeenCalledWith('id, status, result, error_code')
      expect(mockEqId).toHaveBeenCalledWith('id', JOB_ID)
      expect(mockEqUser).toHaveBeenCalledWith('user_id', PILOT_USER_ID)
    })

    it('hides query errors and unknown statuses as not found', async () => {
      mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'db down' } })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: false,
        error: 'Statement reader job not found.',
      })

      mockMaybeSingle.mockResolvedValue({
        data: { id: JOB_ID, status: 'exploded', result: null, error_code: null },
        error: null,
      })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: false,
        error: 'Statement reader job not found.',
      })
    })

    it.each(['pending', 'processing'])('returns the %s status while waiting', async (status) => {
      mockMaybeSingle.mockResolvedValue({
        data: { id: JOB_ID, status, result: null, error_code: null },
        error: null,
      })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: true,
        data: { jobId: JOB_ID, status },
      })
    })

    it('returns a validated done result with warnings', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: {
          id: JOB_ID,
          status: 'done',
          result: { ...validResult, closingBalance: 123 },
          error_code: null,
        },
        error: null,
      })
      const result = await getStatementReaderJob(JOB_ID)
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.status).toBe('done')
        expect(result.data.result?.bank).toBe('BSI')
        expect(result.data.result?.totalItems).toBe(1)
        expect(result.data.warnings?.[0]).toContain('Balance mismatch')
      }
    })

    it('rejects a done job whose stored result is invalid', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { id: JOB_ID, status: 'done', result: { rawText: 'dump' }, error_code: null },
        error: null,
      })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: false,
        error: 'Statement reader returned an invalid result.',
      })
    })

    it('returns the failure error code, defaulting to unknown', async () => {
      mockMaybeSingle.mockResolvedValue({
        data: { id: JOB_ID, status: 'failed', result: null, error_code: 'download_failed' },
        error: null,
      })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: true,
        data: { jobId: JOB_ID, status: 'failed', errorCode: 'download_failed' },
      })

      mockMaybeSingle.mockResolvedValue({
        data: { id: JOB_ID, status: 'failed', result: null, error_code: null },
        error: null,
      })
      await expect(getStatementReaderJob(JOB_ID)).resolves.toEqual({
        success: true,
        data: { jobId: JOB_ID, status: 'failed', errorCode: 'unknown' },
      })
    })
  })
})
