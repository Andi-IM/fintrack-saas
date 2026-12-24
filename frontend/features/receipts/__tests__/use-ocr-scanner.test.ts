import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useOcrScanner } from '@/features/receipts/hooks/use-ocr-scanner'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { scanDocumentWithAI } from '@/features/receipts/actions/ocr'
import {
  createStatementReaderJob,
  getStatementReaderJob,
} from '@/features/receipts/actions/statement-reader'

vi.mock('../hooks/use-scan-store', () => ({
  useScanStore: vi.fn()
}))

vi.mock('../actions/ocr', () => ({
  scanDocumentWithAI: vi.fn()
}))

vi.mock('../actions/statement-reader', () => ({
  createStatementReaderJob: vi.fn(),
  getStatementReaderJob: vi.fn()
}))

describe('useOcrScanner', () => {
  const mockStore = {
    fileToScan: new File([''], 'test.jpg', { type: 'image/jpeg' }),
    setScanStatus: vi.fn(),
    setScanProgress: vi.fn(),
    setScanResult: vi.fn(),
    setScanToken: vi.fn(),
    setPilotJobId: vi.fn(),
    setPilotJobPhase: vi.fn(),
    setPilotStartedAt: vi.fn(),
    setErrorMessage: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.mocked(useScanStore).mockReturnValue(mockStore as any)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does nothing if no fileToScan is set', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: null,
    } as any)

    const { result } = renderHook(() => useOcrScanner('Receipt'))

    await act(async () => {
      await result.current.handleProcessScan()
    })

    expect(mockStore.setScanStatus).not.toHaveBeenCalled()
  })

  it('runs handleProcessScan successfully and animates progress', async () => {
    // Mock scanDocumentWithAI to take time
    let resolveScan: (value: any) => void
    const scanPromise = new Promise<any>(resolve => {
      resolveScan = resolve
    })
    vi.mocked(scanDocumentWithAI).mockReturnValue(scanPromise)
    // Mock setScanProgress to track calls
    let currentProgress = 0
    vi.mocked(mockStore.setScanProgress).mockImplementation(callback => {
      if (typeof callback === 'function') {
        currentProgress = callback(currentProgress)
      }
      return currentProgress
    })

    const { result } = renderHook(() => useOcrScanner('Receipt'))

    // Start processing
    let processPromise: Promise<void>
    await act(async () => {
      processPromise = result.current.handleProcessScan()
    })

    // Fast-forward time multiple times
    for (let i = 0; i < 20; i++) {
      act(() => {
        vi.advanceTimersByTime(150)
      })
    }

    // Verify progress reached up to 90
    expect(mockStore.setScanProgress).toHaveBeenCalled()
    expect(currentProgress).toBe(90)

    // Resolve the scan
    await act(async () => {
      resolveScan!({ success: true, data: { merchant: 'Test Store' } })
      await processPromise
    })

    expect(mockStore.setScanStatus).toHaveBeenCalledWith('scanning')
    expect(scanDocumentWithAI).toHaveBeenCalled()
    expect(mockStore.setScanResult).toHaveBeenCalledWith({ merchant: 'Test Store' })
    expect(mockStore.setScanStatus).toHaveBeenCalledWith('success')
    expect(mockStore.setScanProgress).toHaveBeenCalledWith(100)
  })

  it('handles scan failure', async () => {
    vi.mocked(scanDocumentWithAI).mockResolvedValue({ success: false, error: 'Failed to read document' } as any)

    const { result } = renderHook(() => useOcrScanner('Receipt'))

    await act(async () => {
      await result.current.handleProcessScan()
    })

    expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
    expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Failed to read document')
  })

  it('handles exceptions in scanning process', async () => {
    vi.mocked(scanDocumentWithAI).mockRejectedValue(new Error('Network error') as any)

    const { result } = renderHook(() => useOcrScanner('Receipt'))

    await act(async () => {
      await result.current.handleProcessScan()
    })

    expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
    expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Network error')
  })

  it('stores the scan token separately from the OCR result', async () => {
    vi.mocked(scanDocumentWithAI).mockResolvedValue({
      success: true,
      data: { bank: 'Bank Jago', items: [], rawText: 'raw statement text', scanToken: 'signed-scan-token' },
    })

    const { result } = renderHook(() => useOcrScanner('BankStatement'))

    await act(async () => {
      await result.current.handleProcessScan()
    })

    expect(mockStore.setScanResult).toHaveBeenCalledWith({
      bank: 'Bank Jago',
      items: [],
      rawText: 'raw statement text',
    })
    expect(mockStore.setScanToken).toHaveBeenCalledWith('signed-scan-token')
  })

  describe('handleProcessPilotScan (ADR-094)', () => {
    const jobId = '550e8400-e29b-41d4-a716-446655440002'

    it('does nothing without a file or outside BankStatement context', async () => {
      vi.mocked(useScanStore).mockReturnValue({ ...mockStore, fileToScan: null } as any)
      const noFile = renderHook(() => useOcrScanner('BankStatement'))
      await act(async () => {
        await noFile.result.current.handleProcessPilotScan()
      })

      vi.mocked(useScanStore).mockReturnValue(mockStore as any)
      const receipt = renderHook(() => useOcrScanner('Receipt'))
      await act(async () => {
        await receipt.result.current.handleProcessPilotScan()
      })

      expect(createStatementReaderJob).not.toHaveBeenCalled()
      expect(mockStore.setScanStatus).not.toHaveBeenCalled()
    })

    it('surfaces a job creation failure', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: false,
        error: 'Statement reader pilot is not available for this account.',
      } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      await act(async () => {
        await result.current.handleProcessPilotScan()
      })

      expect(mockStore.setScanStatus).toHaveBeenCalledWith('waiting')
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(
        'Statement reader pilot is not available for this account.'
      )
      expect(getStatementReaderJob).not.toHaveBeenCalled()
    })

    it('falls back to a generic message when creation returns no data', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({ success: true } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      await act(async () => {
        await result.current.handleProcessPilotScan()
      })

      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(
        'Unable to start the statement reader job.'
      )
    })

    it('polls through pending/processing and lands the result in review state', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'pending' },
      } as any)
      vi.mocked(getStatementReaderJob)
        .mockResolvedValueOnce({ success: true, data: { jobId, status: 'pending' } } as any)
        .mockResolvedValueOnce({ success: true, data: { jobId, status: 'processing' } } as any)
        .mockResolvedValueOnce({
          success: true,
          data: {
            jobId,
            status: 'done',
            result: { bank: 'BSI', items: [] },
            warnings: ['Balance mismatch: check it.'],
          },
        } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      let processPromise: Promise<void>
      await act(async () => {
        processPromise = result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000)
        await processPromise
      })

      expect(mockStore.setPilotJobId).toHaveBeenCalledWith(jobId)
      expect(mockStore.setPilotStartedAt).toHaveBeenCalledWith(expect.any(Number))
      // queued at start and on pending, reading once claimed, cleared on done
      expect(mockStore.setPilotJobPhase.mock.calls.map((c) => c[0])).toEqual([
        'queued',
        'queued',
        'reading',
        null,
      ])
      expect(getStatementReaderJob).toHaveBeenCalledTimes(3)
      expect(mockStore.setScanResult).toHaveBeenCalledWith({ bank: 'BSI', items: [] })
      expect(mockStore.setScanToken).toHaveBeenCalledWith(null)
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Balance mismatch: check it.')
      expect(mockStore.setScanProgress).toHaveBeenCalledWith(100)
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('success')
    })

    it('clears the error message when a done result has no warnings', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'pending' },
      } as any)
      vi.mocked(getStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'done', result: { bank: 'BSI', items: [] }, warnings: [] },
      } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      let processPromise: Promise<void>
      await act(async () => {
        processPromise = result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
        await processPromise
      })

      expect(mockStore.setErrorMessage).toHaveBeenLastCalledWith(null)
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('success')
    })

    it('surfaces a failed job with its error code', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'pending' },
      } as any)
      vi.mocked(getStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'failed', errorCode: 'download_failed' },
      } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      let processPromise: Promise<void>
      await act(async () => {
        processPromise = result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
        await processPromise
      })

      expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(
        'Statement reader failed (download_failed). You can retry, or use the standard Extract with AI path.'
      )
    })

    it('surfaces a polling failure and a missing job payload', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'pending' },
      } as any)
      vi.mocked(getStatementReaderJob).mockResolvedValueOnce({
        success: false,
        error: 'Statement reader job not found.',
      } as any)
      const first = renderHook(() => useOcrScanner('BankStatement'))
      let firstPromise: Promise<void>
      await act(async () => {
        firstPromise = first.result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
        await firstPromise
      })
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Statement reader job not found.')

      vi.mocked(getStatementReaderJob).mockResolvedValueOnce({ success: true } as any)
      const second = renderHook(() => useOcrScanner('BankStatement'))
      let secondPromise: Promise<void>
      await act(async () => {
        secondPromise = second.result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
        await secondPromise
      })
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Statement reader job not found.')
    })

    it('times out after the polling deadline', async () => {
      vi.mocked(createStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'pending' },
      } as any)
      vi.mocked(getStatementReaderJob).mockResolvedValue({
        success: true,
        data: { jobId, status: 'processing' },
      } as any)
      const { result } = renderHook(() => useOcrScanner('BankStatement'))

      let processPromise: Promise<void>
      await act(async () => {
        processPromise = result.current.handleProcessPilotScan()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 3_000)
        await processPromise
      })

      expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('taking longer than expected')
      )
    })

    it('handles thrown errors, including non-Error values', async () => {
      vi.mocked(createStatementReaderJob).mockRejectedValueOnce(new Error('Network error'))
      const first = renderHook(() => useOcrScanner('BankStatement'))
      await act(async () => {
        await first.result.current.handleProcessPilotScan()
      })
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith('Network error')

      vi.mocked(createStatementReaderJob).mockRejectedValueOnce('boom')
      const second = renderHook(() => useOcrScanner('BankStatement'))
      await act(async () => {
        await second.result.current.handleProcessPilotScan()
      })
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(
        'An unexpected error occurred during scan.'
      )
    })
  })
})
