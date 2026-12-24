import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ScanDialog } from '@/features/receipts/components/ScanDialog'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { ScanProgressIndicator } from '@/features/receipts/components/ScanProgressIndicator'
import {
  createStatementReaderJob,
  isStatementReaderPilotAvailable,
} from '@/features/receipts/actions/statement-reader'


// Mock next router
const mockPush = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}))

// Mock API actions
vi.mock('@/features/receipts/actions/receipts', () => ({
  saveReceipt: vi.fn(),
}))
vi.mock('@/features/receipts/actions/ocr', () => ({
  scanDocumentWithAI: vi.fn(),
}))
vi.mock('@/features/receipts/actions/statement-reader', () => ({
  isStatementReaderPilotAvailable: vi.fn().mockResolvedValue({
    success: true,
    data: { available: false },
  }),
  createStatementReaderJob: vi.fn(),
  getStatementReaderJob: vi.fn(),
}))
vi.mock('@/features/bank-statements/actions/statements', () => ({
  saveBankStatement: vi.fn(),
}))
vi.mock('@/lib/ocr/compress-image', () => ({
  compressImageIfNeeded: vi.fn((file) => Promise.resolve(file)),
}))

// Mock Zustand store
vi.mock('@/features/receipts/hooks/use-scan-store', () => ({
  useScanStore: vi.fn(),
}))

describe('ScanDialog Component', () => {
  const mockStore = {
    fileToScan: null,
    scanStatus: 'idle',
    scanProgress: 0,
    scanResult: null,
    scanToken: null,
    errorMessage: '',
    setFileToScan: vi.fn(),
    setScanStatus: vi.fn(),
    setScanProgress: vi.fn(),
    setScanResult: vi.fn(),
    setScanToken: vi.fn(),
    setPilotJobId: vi.fn(),
    setPilotJobPhase: vi.fn(),
    setPilotStartedAt: vi.fn(),
    setErrorMessage: vi.fn(),
    resetScan: vi.fn(),
    updateScanResultItem: vi.fn(),
    deleteScanResultItem: vi.fn(),
    addScanResultItem: vi.fn(),
    updateScanResultField: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useScanStore).mockReturnValue(mockStore as any)
  })

  it('renders correctly in Receipt mode when idle', () => {
    render(<ScanDialog scanContext="Receipt" />)
    
    expect(screen.getByText('Smart Receipt Scanner')).toBeInTheDocument()
    expect(screen.getByText(/Drag & drop your receipt image here/i)).toBeInTheDocument()
  })

  it('renders correctly in BankStatement mode when idle', () => {
    render(<ScanDialog scanContext="BankStatement" />)
    
    expect(screen.getByText('Bank Statement AI')).toBeInTheDocument()
    expect(screen.getByText(/Drag & drop your PDF statement here/i)).toBeInTheDocument()
  })

  it('shows file ready to scan when file is selected', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'test-receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'idle'
    } as any)

    render(<ScanDialog scanContext="Receipt" />)
    
    expect(screen.getByText('test-receipt.jpg')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Extract with AI/i })).toBeInTheDocument()
  })

  it('shows an indeterminate scanning status without an invented percentage', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'test-receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'scanning',
    } as any)

    render(<ScanDialog scanContext="Receipt" />)

    const status = screen.getByRole('status', { name: /uploading and extracting document/i })
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('shows error state and allows retry', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'test-receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'error',
      errorMessage: 'Failed to extract text'
    } as any)

    render(<ScanDialog scanContext="Receipt" />)
    
    expect(screen.getByText('Processing Failed')).toBeInTheDocument()
    expect(screen.getByText('Failed to extract text')).toBeInTheDocument()
    
    const retryBtn = screen.getByRole('button', { name: /Try Again/i })
    fireEvent.click(retryBtn)
    expect(mockStore.setScanStatus).toHaveBeenCalledWith('idle')
  })

  it('shows success state and allows editing for Receipt', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'test-receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'success',
      scanResult: {
        merchant: 'Indomaret',
        total: 50000,
        type: 'shopping',
        items: [
          { name: 'Roti', amount: 15000 },
          { name: 'Susu', amount: 35000 }
        ]
      }
    } as any)

    render(<ScanDialog scanContext="Receipt" />)
    
    expect(screen.getByText('Extraction Successful - Review & Edit')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Indomaret')).toBeInTheDocument()
    expect(screen.getAllByDisplayValue('50.000').length).toBeGreaterThan(0)
    expect(screen.getByDisplayValue('Roti')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Susu')).toBeInTheDocument()
  })

  it('triggers handleProcessScan correctly', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File(['fake data'], 'test.pdf', { type: 'application/pdf' }),
      scanStatus: 'idle'
    } as any)

    const { scanDocumentWithAI } = await import('@/features/receipts/actions/ocr')
    vi.mocked(scanDocumentWithAI).mockResolvedValue({
      success: true,
      data: { merchant: 'Test Merchant', total: 100 }
    } as any)

    render(<ScanDialog scanContext="BankStatement" />)
    
    const extractBtn = screen.getByRole('button', { name: /Extract with AI/i })
    fireEvent.click(extractBtn)

    expect(mockStore.setScanStatus).toHaveBeenCalledWith('scanning')
    expect(scanDocumentWithAI).toHaveBeenCalled()
  })

  it('triggers handleSaveScannedItems for Receipt', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'success',
      scanResult: {
        merchant: 'Alfamart',
        total: 10000,
        type: 'shopping',
        items: []
      }
    } as any)

    const { saveReceipt } = await import('@/features/receipts/actions/receipts')
    vi.mocked(saveReceipt).mockResolvedValue({ success: true, data: undefined } as any)

    render(<ScanDialog scanContext="Receipt" />)
    
    const saveBtn = screen.getByRole('button', { name: /Confirm & Save/i })
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(saveReceipt).toHaveBeenCalled()
      expect(mockStore.resetScan).toHaveBeenCalled()
      expect(mockPush).toHaveBeenCalledWith('/receipts')
    })
  })

  it('triggers handleSaveScannedItems for BankStatement', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'statement.pdf', { type: 'application/pdf' }),
      scanStatus: 'success',
      scanResult: {
        bank: 'BCA',
        accountId: '5c64ceab-d7af-424c-a16d-f7de6e5ace04',
        statementPeriod: 'May 2026',
        openingBalance: 100,
        closingBalance: 200,
        items: []
      }
    } as any)

    const { saveBankStatement } = await import('@/features/bank-statements/actions/statements')
    vi.mocked(saveBankStatement).mockResolvedValue({ success: true, data: undefined } as any)

    render(<ScanDialog scanContext="BankStatement" />)
    
    const saveBtn = screen.getByRole('button', { name: /Confirm & Save/i })
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(saveBankStatement).toHaveBeenCalled()
      expect(mockStore.resetScan).toHaveBeenCalled()
      expect(mockPush).toHaveBeenCalledWith('/statements')
    })
  })

  it('allows adding and deleting items in Receipt mode', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'success',
      scanResult: {
        merchant: 'Alfamart',
        total: 10000,
        type: 'shopping',
        items: [
          { name: 'Item 1', amount: 5000 }
        ]
      }
    } as any)

    render(<ScanDialog scanContext="Receipt" />)
    
    // Add item
    const addBtn = screen.getByRole('button', { name: /Tambah Item/i })
    fireEvent.click(addBtn)
    expect(mockStore.addScanResultItem).toHaveBeenCalled()

    // Delete item
    const deleteBtn = screen.getByRole('button', { name: /Hapus item ini/i })
    fireEvent.click(deleteBtn)
    expect(mockStore.deleteScanResultItem).toHaveBeenCalledWith(0)
  })

  it('renders BankStatement success state and allows editing fields', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'statement.pdf', { type: 'application/pdf' }),
      scanStatus: 'success',
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100,
        closingBalance: 200,
        items: [
          { name: 'Transfer in', amount: 100, type: 'income', date: '2026-05-01T10:00:00Z' }
        ]
      }
    } as any)

    render(<ScanDialog scanContext="BankStatement" />)
    
    expect(screen.getByDisplayValue('BCA')).toBeInTheDocument()
    expect(screen.getByDisplayValue('May 2026')).toBeInTheDocument()
    
    // Edit bank name
    const bankInput = screen.getByDisplayValue('BCA')
    fireEvent.change(bankInput, { target: { value: 'BCA Syariah' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('bank', 'BCA Syariah')

    // Edit item name
    const itemNameInput = screen.getByDisplayValue('Transfer in')
    fireEvent.change(itemNameInput, { target: { value: 'Salary' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'name', 'Salary')
  })

  it('handles drop/select file correctly', async () => {
    render(<ScanDialog scanContext="Receipt" />)
    const file = new File(['hello'], 'hello.png', { type: 'image/png' })
    const inputEl = document.querySelector('input[type="file"]')!
    Object.defineProperty(inputEl, 'files', {
      value: [file]
    })
    fireEvent.change(inputEl)
    
    await waitFor(() => {
      expect(mockStore.setFileToScan).toHaveBeenCalledWith(file)
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('idle')
    })
  })

  it('rejects a PDF dropped in receipt context', async () => {
    render(<ScanDialog scanContext="Receipt" />)
    const file = new File(['%PDF-1.7'], 'hello.pdf', { type: 'application/pdf' })
    const inputEl = document.querySelector('input[type="file"]')!
    Object.defineProperty(inputEl, 'files', {
      value: [file]
    })
    fireEvent.change(inputEl)

    await waitFor(() => {
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
    })
    expect(mockStore.setFileToScan).toHaveBeenLastCalledWith(null)
  })

  it('accepts a statement PDF up to the 4 MB server limit', async () => {
    render(<ScanDialog scanContext="BankStatement" />)
    const file = new File(['%PDF-1.7'], 'statement.pdf', { type: 'application/pdf' })
    const inputEl = document.querySelector('input[type="file"]')!
    Object.defineProperty(inputEl, 'files', {
      value: [file]
    })
    fireEvent.change(inputEl)

    await waitFor(() => {
      expect(mockStore.setFileToScan).toHaveBeenCalledWith(file)
    })
    expect(mockStore.setScanStatus).toHaveBeenCalledWith('idle')
  })

  it('rejects an image that stays above 4 MB after compression', async () => {
    const { compressImageIfNeeded } = await import('@/lib/ocr/compress-image')
    vi.mocked(compressImageIfNeeded).mockResolvedValueOnce(
      new File(['a'.repeat(4 * 1024 * 1024 + 1)], 'huge.jpg', { type: 'image/jpeg' })
    )
    render(<ScanDialog scanContext="Receipt" />)
    const file = new File(['a'.repeat(1024 * 1024 + 1)], 'huge.png', { type: 'image/png' })
    const inputEl = document.querySelector('input[type="file"]')!
    Object.defineProperty(inputEl, 'files', {
      value: [file]
    })
    fireEvent.change(inputEl)

    await waitFor(() => {
      expect(mockStore.setErrorMessage).toHaveBeenCalledWith(expect.stringContaining('4 MB'))
      expect(mockStore.setScanStatus).toHaveBeenCalledWith('error')
    })
    expect(mockStore.setFileToScan).toHaveBeenLastCalledWith(null)
  })

  it('compresses non-PDF file larger than 1MB', async () => {
    const { compressImageIfNeeded } = await import('@/lib/ocr/compress-image')
    render(<ScanDialog scanContext="Receipt" />)
    const file = new File(['a'.repeat(1024 * 1024 + 1)], 'large-image.png', { type: 'image/png' })
    const inputEl = document.querySelector('input[type="file"]')!
    Object.defineProperty(inputEl, 'files', {
      value: [file]
    })
    fireEvent.change(inputEl)
    
    await waitFor(() => {
      expect(compressImageIfNeeded).toHaveBeenCalledWith(file)
      expect(mockStore.setFileToScan).toHaveBeenCalled()
    })
  })

  it('calls setFileToScan(null) when Remove button is clicked', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      fileToScan: new File([''], 'test-receipt.jpg', { type: 'image/jpeg' }),
      scanStatus: 'idle'
    } as any)

    render(<ScanDialog scanContext="Receipt" />)
    const removeBtn = screen.getByRole('button', { name: /Remove/i })
    fireEvent.click(removeBtn)
    expect(mockStore.setFileToScan).toHaveBeenCalledWith(null)
  })

  it('has accessible dropzone for file upload', () => {
    render(<ScanDialog scanContext="Receipt" />)
    const dropzone = screen.getByRole('button', { name: /upload receipt image/i })
    expect(dropzone).toHaveAttribute('tabindex', '0')
  })

  it('has accessible dropzone for bank statement upload', () => {
    render(<ScanDialog scanContext="BankStatement" />)
    const dropzone = screen.getByRole('button', { name: /upload PDF statement/i })
    expect(dropzone).toHaveAttribute('tabindex', '0')
  })
})

describe('ScanProgressIndicator Component', () => {
  it('returns null when scanStatus is not scanning or error', () => {
    const { container } = render(
      <ScanProgressIndicator
        scanStatus={'idle' as any}
        errorMessage={null}
        onRetry={vi.fn()}
      />
    )
    expect(container.firstChild).toBeNull()
  })

  it('has role status and aria-live for scanning state', () => {
    render(
      <ScanProgressIndicator
        scanStatus="scanning"
        errorMessage={null}
        onRetry={vi.fn()}
      />
    )
    const statusElement = screen.getByRole('status')
    expect(statusElement).toHaveAttribute('aria-live', 'polite')
    expect(statusElement).toHaveAttribute('aria-label', 'Uploading and extracting document')
  })

  it('has role alert for error state', () => {
    render(
      <ScanProgressIndicator
        scanStatus="error"
        errorMessage="Test error message"
        onRetry={vi.fn()}
      />
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('Test error message')).toBeInTheDocument()
  })
})

describe('ScanDialog statement reader pilot (ADR-094)', () => {
  const pilotStore = {
    fileToScan: new File(['%PDF-1.7'], 'statement.pdf', { type: 'application/pdf' }),
    scanStatus: 'idle',
    scanProgress: 0,
    scanResult: null,
    scanToken: null,
    pilotJobId: null,
    pilotJobPhase: null,
    pilotStartedAt: null,
    errorMessage: '',
    setFileToScan: vi.fn(),
    setScanStatus: vi.fn(),
    setScanProgress: vi.fn(),
    setScanResult: vi.fn(),
    setScanToken: vi.fn(),
    setPilotJobId: vi.fn(),
    setPilotJobPhase: vi.fn(),
    setPilotStartedAt: vi.fn(),
    setErrorMessage: vi.fn(),
    resetScan: vi.fn(),
    updateScanResultItem: vi.fn(),
    deleteScanResultItem: vi.fn(),
    addScanResultItem: vi.fn(),
    updateScanResultField: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useScanStore).mockReturnValue(pilotStore as any)
  })

  it('offers the pilot button only when the server says the account is allowlisted', async () => {
    vi.mocked(isStatementReaderPilotAvailable).mockResolvedValue({
      success: true,
      data: { available: true },
    } as any)
    vi.mocked(createStatementReaderJob).mockResolvedValue({
      success: false,
      error: 'nope',
    } as any)

    render(<ScanDialog scanContext="BankStatement" />)

    const button = await screen.findByRole('button', {
      name: /Baca via Statement Reader/i,
    })
    fireEvent.click(button)
    await waitFor(() => expect(createStatementReaderJob).toHaveBeenCalled())
  })

  it('hides the pilot button when the pilot is unavailable or the check fails', async () => {
    vi.mocked(isStatementReaderPilotAvailable).mockResolvedValue({
      success: true,
      data: { available: false },
    } as any)
    const first = render(<ScanDialog scanContext="BankStatement" />)
    await waitFor(() => expect(isStatementReaderPilotAvailable).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /Baca via Statement Reader/i })).toBeNull()
    first.unmount()

    vi.mocked(isStatementReaderPilotAvailable).mockRejectedValue(new Error('offline'))
    render(<ScanDialog scanContext="BankStatement" />)
    await waitFor(() => expect(isStatementReaderPilotAvailable).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: /Baca via Statement Reader/i })).toBeNull()
  })

  it('does not check pilot availability for receipts', async () => {
    render(<ScanDialog scanContext="Receipt" />)
    expect(isStatementReaderPilotAvailable).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Baca via Statement Reader/i })).toBeNull()
  })

  it('shows the queued phase while the pilot job waits to be claimed', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...pilotStore,
      scanStatus: 'waiting',
      pilotJobPhase: 'queued',
      pilotStartedAt: Date.now() - 65_000,
    } as any)
    vi.mocked(isStatementReaderPilotAvailable).mockResolvedValue({
      success: true,
      data: { available: true },
    } as any)

    render(<ScanDialog scanContext="BankStatement" />)

    expect(await screen.findByLabelText('Waiting for statement reader')).toBeInTheDocument()
    expect(screen.getByText(/Mengantre di Statement Reader/i)).toBeInTheDocument()
    expect(screen.getByText(/1:05 berjalan/i)).toBeInTheDocument()
  })

  it('shows the reading phase once the worker has claimed the job', async () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...pilotStore,
      scanStatus: 'waiting',
      pilotJobPhase: 'reading',
      pilotStartedAt: Date.now(),
    } as any)
    vi.mocked(isStatementReaderPilotAvailable).mockResolvedValue({
      success: true,
      data: { available: true },
    } as any)

    render(<ScanDialog scanContext="BankStatement" />)

    expect(await screen.findByLabelText('Waiting for statement reader')).toBeInTheDocument()
    expect(screen.getByText('Sedang dibaca…')).toBeInTheDocument()
    expect(screen.queryByText(/Mengantre/i)).toBeNull()
  })
})
