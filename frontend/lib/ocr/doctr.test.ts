import { afterEach, describe, expect, it, vi } from 'vitest'
import { DoctrOcrExtractor } from './doctr'

describe('DoctrOcrExtractor', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
  ])('can handle %s documents', (mimeType) => {
    const extractor = new DoctrOcrExtractor()

    expect(extractor.canHandle(mimeType, { filename: 'document' })).toBe(true)
  })

  it('does not handle unsupported document types', () => {
    const extractor = new DoctrOcrExtractor()

    expect(extractor.canHandle('text/plain', { filename: 'notes.txt' })).toBe(false)
  })

  it('requires the Modal service URL before extraction', async () => {
    const extractor = new DoctrOcrExtractor()

    vi.stubEnv('OCR_SERVICE_URL', '')
    vi.stubEnv('OCR_API_KEY', 'test-key')

    await expect(extractor.extractText('ZmFrZQ==')).rejects.toThrow('OCR_SERVICE_URL is not configured')
  })

  it('requires the Modal API key before extraction', async () => {
    const extractor = new DoctrOcrExtractor()

    vi.stubEnv('OCR_SERVICE_URL', 'https://example.test/ocr')
    vi.stubEnv('OCR_API_KEY', '')

    await expect(extractor.extractText('ZmFrZQ==')).rejects.toThrow('OCR_API_KEY is not configured')
  })

  it.each([
    { label: 'missing token id', id: '', secret: 'test-modal-secret' },
    { label: 'missing token secret', id: 'test-modal-id', secret: '' },
    { label: 'whitespace-only token', id: '   ', secret: 'test-modal-secret' },
  ])('requires Modal proxy credentials before fetching ($label)', async ({ id, secret }) => {
    const extractor = new DoctrOcrExtractor()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('OCR_SERVICE_URL', 'https://example.test/ocr')
    vi.stubEnv('OCR_API_KEY', 'test-key')
    vi.stubEnv('OCR_MODAL_TOKEN_ID', id)
    vi.stubEnv('OCR_MODAL_TOKEN_SECRET', secret)

    await expect(extractor.extractText('ZmFrZQ==')).rejects.toThrow('OCR Modal proxy credentials are not configured')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends Modal proxy and API key headers on extraction', async () => {
    const extractor = new DoctrOcrExtractor()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'success', data: { pages: [{ full_text: 'recognized text' }] } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('OCR_SERVICE_URL', 'https://example.test/ocr')
    vi.stubEnv('OCR_API_KEY', 'test-key')
    vi.stubEnv('OCR_MODAL_TOKEN_ID', 'test-modal-id')
    vi.stubEnv('OCR_MODAL_TOKEN_SECRET', 'test-modal-secret')

    await expect(extractor.extractText('ZmFrZQ==')).resolves.toBe('recognized text')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit
    expect(requestInit.headers).toEqual({
      'X-API-Key': 'test-key',
      'Modal-Key': 'test-modal-id',
      'Modal-Secret': 'test-modal-secret',
    })
  })
})
