import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useSubmitScannedData } from '@/features/receipts/hooks/use-submit-scanned-data'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { saveReceipt } from '@/features/receipts/actions/receipts'
import { saveBankStatement } from '@/features/bank-statements/actions/statements'

const mockPush = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}))

vi.mock('../hooks/use-scan-store', () => ({
  useScanStore: vi.fn()
}))

vi.mock('@/features/receipts/actions/receipts', () => ({
  saveReceipt: vi.fn(),
}))

vi.mock('@/features/bank-statements/actions/statements', () => ({
  saveBankStatement: vi.fn(),
}))

const BANK_ACCOUNT_ID = '5c64ceab-d7af-424c-a16d-f7de6e5ace04'

describe('useSubmitScannedData', () => {
  const mockStore = {
    fileToScan: new File([''], 'receipt.jpg', { type: 'image/jpeg' }),
    scanResult: { merchant: 'Alfamart', total: 10000 },
    setScanStatus: vi.fn(),
    setErrorMessage: vi.fn(),
    resetScan: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useScanStore).mockReturnValue(mockStore as never)
  })

  it('does nothing if no fileToScan or scanResult is set', async () => {
    vi.mocked(useScanStore).mockReturnValue({ ...mockStore, fileToScan: null } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveReceipt).not.toHaveBeenCalled()
  })

  it('submits Receipt successfully and only then resets and redirects', async () => {
    vi.mocked(saveReceipt).mockResolvedValue({ success: true } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveReceipt).toHaveBeenCalled()
    expect(vi.mocked(saveReceipt).mock.calls[0][0].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    expect(mockStore.resetScan).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith('/receipts')
    expect(result.current.saveError).toBeNull()
  })

  it('keeps the review data and surfaces saveError when the Receipt save fails', async () => {
    vi.mocked(saveReceipt).mockResolvedValue({ success: false, error: 'Database crash' } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(result.current.saveError).toBe('Database crash')
    // Review stays in the success state: status flips to error would unmount it.
    expect(mockStore.setScanStatus).not.toHaveBeenCalled()
    expect(mockStore.resetScan).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('blocks BankStatement save without an account and keeps the review open', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: { bank: 'BNI', statementPeriod: 'Jun 2026', items: [] },
    } as never)

    const { result } = renderHook(() => useSubmitScannedData('BankStatement'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveBankStatement).not.toHaveBeenCalled()
    expect(result.current.saveError).toContain('tidak dapat disimpan tanpa akun')
    expect(mockStore.setScanStatus).not.toHaveBeenCalled()
    expect(mockStore.resetScan).not.toHaveBeenCalled()
  })

  it('submits BankStatement successfully', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BNI',
        accountId: BANK_ACCOUNT_ID,
        statementPeriod: 'Jun 2026',
        items: [],
      },
    } as never)
    vi.mocked(saveBankStatement).mockResolvedValue({ success: true } as never)

    const { result } = renderHook(() => useSubmitScannedData('BankStatement'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveBankStatement).toHaveBeenCalled()
    expect(mockStore.resetScan).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith('/statements')
  })

  it('handles BankStatement save failure without losing the review', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BNI',
        accountId: BANK_ACCOUNT_ID,
        statementPeriod: 'Jun 2026',
        items: [],
      },
    } as never)
    vi.mocked(saveBankStatement).mockResolvedValue({ success: false, error: 'Statement save failed' } as never)

    const { result } = renderHook(() => useSubmitScannedData('BankStatement'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(result.current.saveError).toBe('Statement save failed')
    expect(mockStore.resetScan).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('shows a safe message when the save throws a network error', async () => {
    vi.mocked(saveReceipt).mockRejectedValue(new Error('PRIVATE_FINANCE_MARKER'))

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(result.current.saveError).toBe('Failed to save data. Please try again.')
    expect(result.current.saveError).not.toContain('PRIVATE_FINANCE_MARKER')
    expect(mockStore.resetScan).not.toHaveBeenCalled()
  })

  it('ignores a second save while the first is still pending', async () => {
    const pending = Promise.withResolvers<unknown>()
    const resolveSave = pending.resolve
    vi.mocked(saveReceipt).mockReturnValue(pending.promise as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      void result.current.handleSaveScannedItems()
      void result.current.handleSaveScannedItems()
    })

    expect(saveReceipt).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveSave({ success: true })
    })
  })

  it('retries the save with the same input after a failure without re-running OCR', async () => {
    vi.mocked(saveReceipt)
      .mockResolvedValueOnce({ success: false, error: 'Temporary failure' } as never)
      .mockResolvedValueOnce({ success: true } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(result.current.saveError).toBe('Temporary failure')

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveReceipt).toHaveBeenCalledTimes(2)
    const calls = vi.mocked(saveReceipt).mock.calls
    expect(calls[1][0].requestId).toBe(calls[0][0].requestId)
    expect(calls[1][0].storeName).toBe(calls[0][0].storeName)
    expect(mockPush).toHaveBeenCalledWith('/receipts')
  })

  it('keeps the requestId across a retry after an ambiguous network failure', async () => {
    vi.mocked(saveReceipt)
      .mockRejectedValueOnce(new Error('socket closed'))
      .mockResolvedValueOnce({ success: true } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(result.current.saveError).toBe('Failed to save data. Please try again.')

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    const calls = vi.mocked(saveReceipt).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1][0].requestId).toBe(calls[0][0].requestId)
    expect(mockPush).toHaveBeenCalledWith('/receipts')
  })

  it('blocks saving edited data after an ambiguous failure instead of sending a second request', async () => {
    // The first request may already have committed before the connection
    // dropped, so an edited payload must not go out under a fresh key.
    vi.mocked(saveReceipt).mockRejectedValueOnce(new Error('socket closed'))
    let currentStore = { ...mockStore }
    vi.mocked(useScanStore).mockImplementation(() => currentStore as never)

    const { result, rerender } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(saveReceipt).toHaveBeenCalledTimes(1)
    expect(result.current.saveError).toBe('Failed to save data. Please try again.')

    currentStore = {
      ...mockStore,
      scanResult: { merchant: 'Indomaret', total: 20000 },
    }
    rerender()

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(result.current.saveError).toBe(
      'Status simpan sebelumnya belum pasti. Coba simpan ulang tanpa mengubah data, atau muat ulang halaman.'
    )
    expect(saveReceipt).toHaveBeenCalledTimes(1)
    expect(mockStore.resetScan).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('treats an action answer with unknownOutcome as ambiguous and blocks edited resubmits', async () => {
    vi.mocked(saveReceipt).mockResolvedValueOnce({
      success: false,
      error: 'Save outcome is unknown',
      unknownOutcome: true,
    } as never)
    let currentStore = { ...mockStore }
    vi.mocked(useScanStore).mockImplementation(() => currentStore as never)

    const { result, rerender } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(result.current.saveError).toBe(
      'Status simpan sebelumnya belum pasti. Coba simpan ulang tanpa mengubah data, atau muat ulang halaman.'
    )

    currentStore = { ...mockStore, scanResult: { merchant: 'Indomaret', total: 20000 } }
    rerender()

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(saveReceipt).toHaveBeenCalledTimes(1)
    expect(mockStore.resetScan).not.toHaveBeenCalled()
  })

  it('saves edited data under a new requestId after a definitive failure', async () => {
    // A { success: false } answer proves nothing was committed, so editing
    // the review and saving again is a new request, not an idempotent retry.
    vi.mocked(saveReceipt)
      .mockResolvedValueOnce({ success: false, error: 'Validation failed' } as never)
      .mockResolvedValueOnce({ success: true } as never)
    let currentStore = { ...mockStore }
    vi.mocked(useScanStore).mockImplementation(() => currentStore as never)

    const { result, rerender } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(result.current.saveError).toBe('Validation failed')

    currentStore = {
      ...mockStore,
      scanResult: { merchant: 'Indomaret', total: 20000 },
    }
    rerender()

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    expect(saveReceipt).toHaveBeenCalledTimes(2)
    const calls = vi.mocked(saveReceipt).mock.calls
    expect(calls[1][0].requestId).not.toBe(calls[0][0].requestId)
    expect(calls[1][0].storeName).toBe('Indomaret')
    expect(result.current.saveError).toBeNull()
    expect(mockStore.resetScan).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith('/receipts')
  })

  it('sends a new requestId after a removed-request answer and keeps the review mounted', async () => {
    vi.mocked(saveReceipt)
      .mockResolvedValueOnce({
        success: false,
        error: 'Permintaan simpan ini sudah pernah diproses dan datanya sudah dihapus.',
        requestRemoved: true,
      } as never)
      .mockResolvedValueOnce({ success: true } as never)

    const { result } = renderHook(() => useSubmitScannedData('Receipt'))

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })
    expect(result.current.saveError).toContain('Tekan Simpan sekali lagi')
    expect(mockStore.resetScan).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.handleSaveScannedItems()
    })

    const calls = vi.mocked(saveReceipt).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1][0].requestId).not.toBe(calls[0][0].requestId)
    expect(calls[1][0].storeName).toBe(calls[0][0].storeName)
    expect(result.current.saveError).toBeNull()
    expect(mockStore.resetScan).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith('/receipts')
  })
})
