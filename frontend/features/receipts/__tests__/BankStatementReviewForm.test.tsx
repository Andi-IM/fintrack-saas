import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { BankStatementReviewForm } from '@/features/receipts/components/BankStatementReviewForm'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { useSubmitScannedData } from '@/features/receipts/hooks/use-submit-scanned-data'
import { formatDateForInput } from '@/lib/utils/date'

vi.mock('../hooks/use-scan-store', () => ({
  useScanStore: vi.fn()
}))

const mockHandleReparseBankStatement = vi.fn()
let mockRescanState = {
  handleReparseBankStatement: mockHandleReparseBankStatement,
  isRescanning: false,
  canReparseBankStatement: true,
}

vi.mock('../hooks/use-bank-statement-rescan', () => ({
  useBankStatementRescan: vi.fn(() => mockRescanState)
}))

const mockHandleSaveScannedItems = vi.fn()

const mockInsertAccount = vi.fn()

vi.mock('@/features/accounts/actions/accounts', () => ({
  insertAccount: (...args: unknown[]) => mockInsertAccount(...args),
}))

vi.mock('../hooks/use-submit-scanned-data', () => ({
  useSubmitScannedData: vi.fn(() => ({
    handleSaveScannedItems: mockHandleSaveScannedItems
  }))
}))

describe('BankStatementReviewForm Component', () => {
  const mockStore = {
    scanResult: null,
    updateScanResultItem: vi.fn(),
    deleteScanResultItem: vi.fn(),
    updateScanResultField: vi.fn(),
    resetScan: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockRescanState = {
      handleReparseBankStatement: mockHandleReparseBankStatement,
      isRescanning: false,
      canReparseBankStatement: true,
    }
    vi.mocked(useScanStore).mockReturnValue(mockStore as any)
  })

  it('returns null if scanResult is null', () => {
    const { container } = render(<BankStatementReviewForm />)
    expect(container.firstChild).toBeNull()
  })

  it('renders correctly when scanResult.items is undefined', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000
      }
    } as any)
    render(<BankStatementReviewForm />)
    expect(screen.getByDisplayValue('BCA')).toBeInTheDocument()
  })

  it('renders and allows editing of bank statement fields and transactions', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Transfer in', amount: 50000, type: 'income', date: '2026-05-01T10:00:00.000Z' }
        ]
      }
    } as any)

    render(<BankStatementReviewForm />)

    // Edit bank name (line 39)
    const bankInput = screen.getByDisplayValue('BCA')
    fireEvent.change(bankInput, { target: { value: 'BCA Syariah' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('bank', 'BCA Syariah')

    // Edit period (line 47)
    const periodInput = screen.getByDisplayValue('May 2026')
    fireEvent.change(periodInput, { target: { value: 'June 2026' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('statementPeriod', 'June 2026')

    // Edit opening balance (line 56)
    const openingInput = screen.getByDisplayValue('100.000')
    fireEvent.change(openingInput, { target: { value: '150000' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('openingBalance', 150000)

    // Clearing a balance stores null (missing), never 0.
    fireEvent.change(openingInput, { target: { value: '' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('openingBalance', null)

    // Edit closing balance (line 65)
    const closingInput = screen.getByDisplayValue('200.000')
    fireEvent.change(closingInput, { target: { value: '250000' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('closingBalance', 250000)

    fireEvent.change(closingInput, { target: { value: '' } })
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('closingBalance', null)

    // Edit transaction name (line 77)
    const nameInput = screen.getByDisplayValue('Transfer in')
    fireEvent.change(nameInput, { target: { value: 'Salary' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'name', 'Salary')

    // Edit transaction type (line 82)
    const typeSelect = screen.getByRole('combobox', { name: 'Transaction Type' })
    fireEvent.change(typeSelect, { target: { value: 'expense' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'type', 'expense')

    // Edit transaction date (line 93)
    const expectedDateDisplay = formatDateForInput('2026-05-01T10:00:00.000Z')
    const dateInput = screen.getByDisplayValue(expectedDateDisplay)
    fireEvent.change(dateInput, { target: { value: '2026-05-02T11:00' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'date', new Date('2026-05-02T11:00').toISOString())

    // Edit empty date
    fireEvent.change(dateInput, { target: { value: '' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'date', '')

    // Edit transaction amount (line 99)
    const amountInput = screen.getByDisplayValue('50.000')
    fireEvent.change(amountInput, { target: { value: '60000' } })
    expect(mockStore.updateScanResultItem).toHaveBeenCalledWith(0, 'amount', 60000)

    // Click delete transaction button (line 103)
    const deleteBtn = screen.getByRole('button', { name: /Hapus transaksi ini/i })
    fireEvent.click(deleteBtn)
    expect(mockStore.deleteScanResultItem).toHaveBeenCalledWith(0)
  })

  it('calls resetScan when Discard button is clicked', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Transfer in', amount: 50000, type: 'income', date: '2026-05-01T10:00:00.000Z' }
        ]
      }
    } as any)

    render(<BankStatementReviewForm />)
    const discardBtn = screen.getByText('Discard')
    fireEvent.click(discardBtn)
    expect(mockStore.resetScan).toHaveBeenCalled()
  })

  it('calls handleSaveScannedItems when Confirm & Save button is clicked', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        accountId: 'acc-bca',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Transfer in', amount: 50000, type: 'income', date: '2026-05-01T10:00:00.000Z' }
        ]
      }
    } as any)

    render(<BankStatementReviewForm />)
    const saveBtn = screen.getByText('Confirm & Save')
    fireEvent.click(saveBtn)
    expect(mockHandleSaveScannedItems).toHaveBeenCalled()
  })

  it('disables review editing and final actions while re-scanning', () => {
    mockRescanState = {
      handleReparseBankStatement: mockHandleReparseBankStatement,
      isRescanning: true,
      canReparseBankStatement: true,
    }
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Transfer in', amount: 50000, type: 'income', category: 'Transfer', bank: 'BCA', date: '2026-05-01T10:00:00.000Z' }
        ]
      }
    } as any)

    render(<BankStatementReviewForm />)

    expect(screen.getByLabelText('Bank Name')).toBeDisabled()
    expect(screen.getByLabelText('Period')).toBeDisabled()
    expect(screen.getByLabelText('Saldo Awal')).toBeDisabled()
    expect(screen.getByLabelText('Saldo Akhir')).toBeDisabled()
    expect(screen.getByLabelText('Nama transaksi bank 1')).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Transaction Type' })).toBeDisabled()
    expect(screen.getByLabelText('Tanggal transaksi bank 1')).toBeDisabled()
    expect(screen.getByLabelText('Nominal transaksi bank 1')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Hapus transaksi ini/i })).toBeDisabled()
    expect(screen.getByText('Discard')).toBeDisabled()
    expect(screen.getByText('Confirm & Save')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Re-scanning/i })).toBeDisabled()
  })

  it('renders when scanResult.items is an empty array', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: []
      }
    } as any)

    render(<BankStatementReviewForm />)
    expect(screen.getByText('Extraction Successful - Review & Edit')).toBeInTheDocument()
  })

  it('renders scanResult.items with non-bank transaction items', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Non-bank item', amount: 50000 }, // Not a bank transaction
          { name: 'Salary', amount: 5000000, type: 'income', date: '2026-06-19T10:00:00Z' }
        ]
      }
    } as any)

    render(<BankStatementReviewForm />)
    expect(screen.getByDisplayValue('Salary')).toBeInTheDocument()
  })

  it('handles null/undefined values for optional fields', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BCA',
        statementPeriod: undefined,
        openingBalance: null,
        closingBalance: undefined,
        items: []
      }
    } as any)

    render(<BankStatementReviewForm />)
    // Missing balances stay blank; they are never displayed as a fabricated 0.
    expect(screen.getByLabelText('Saldo Awal')).toHaveValue('')
    expect(screen.getByLabelText('Saldo Akhir')).toHaveValue('')
  })

  it('announces asynchronous re-scan errors with an alert role', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      errorMessage: 'Failed to re-scan bank statement.',
      scanResult: {
        bank: 'BCA',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: []
      }
    } as any)

    render(<BankStatementReviewForm />)

    expect(screen.getByRole('alert')).toHaveTextContent('Failed to re-scan bank statement.')
  })

  const bniAccount = {
    id: 'acc-bni',
    user_id: 'user-1',
    type: 'bank',
    institution_name: 'BNI',
    display_name: 'BNI',
    account_last4: '9012',
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 0,
    opening_balance_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }

  it('blocks saving without an account and explains why', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: { bank: 'BNI', statementPeriod: 'May 2026', items: [] },
    } as any)
    render(<BankStatementReviewForm accounts={[bniAccount as any]} />)
    expect(screen.getByText('Confirm & Save')).toBeDisabled()
    expect(
      screen.getByText(/statement tidak dapat disimpan tanpa akun/)
    ).toBeInTheDocument()
  })

  it('offers the suggested account and applies it on click', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BNI',
        accountLast4: '9012',
        currency: 'IDR',
        statementPeriod: 'May 2026',
        items: [],
      },
    } as any)
    render(<BankStatementReviewForm accounts={[bniAccount as any]} />)
    expect(screen.getByText(/Saran akun:/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pakai akun ini' }))
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('accountId', 'acc-bni')
    expect(mockStore.updateScanResultField).toHaveBeenCalledWith('bank', 'BNI')
  })

  it('disables save while saving and keeps the review mounted on save failure', () => {
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: { bank: 'BNI', accountId: 'acc-bni', statementPeriod: 'May 2026', items: [] },
    } as any)
    vi.mocked(useSubmitScannedData).mockReturnValue({
      handleSaveScannedItems: vi.fn(),
      saving: true,
      saveError: 'Gagal menyimpan statement.',
    })

    render(<BankStatementReviewForm accounts={[bniAccount as any]} />)

    expect(screen.getByRole('button', { name: /Saving/i })).toBeDisabled()
    expect(screen.getByText('Extraction Successful - Review & Edit')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Gagal menyimpan statement.')
  })

  it('creates an account inline only after explicit confirmation, prefilled from OCR', async () => {
    mockInsertAccount.mockResolvedValue({
      success: true,
      data: { ...bniAccount, id: 'acc-jago', institution_name: 'Bank Jago', display_name: 'Bank JAGO - Kantong Utama' },
    })
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'Bank JAGO - Kantong Utama',
        accountLast4: '4567',
        currency: 'IDR',
        statementPeriod: 'May 2026',
        items: [],
      },
    } as any)
    render(<BankStatementReviewForm accounts={[]} />)

    // Nothing is created just by rendering the review.
    expect(mockInsertAccount).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Buat akun bank baru' }))
    expect(screen.getByLabelText('Institusi')).toHaveValue('Bank Jago')
    expect(screen.getByLabelText('Nama Akun')).toHaveValue('Bank JAGO - Kantong Utama')
    expect(screen.getByLabelText('4 Digit Terakhir')).toHaveValue('4567')
    expect(screen.getByLabelText('Mata Uang Akun Baru')).toHaveValue('IDR')
    expect(mockInsertAccount).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Buat akun & pakai' }))
    await waitFor(() => {
      expect(mockInsertAccount).toHaveBeenCalledWith({
        type: 'bank',
        institution_name: 'Bank Jago',
        display_name: 'Bank JAGO - Kantong Utama',
        account_last4: '4567',
        currency: 'IDR',
      })
    })
    await waitFor(() => {
      expect(mockStore.updateScanResultField).toHaveBeenCalledWith('accountId', 'acc-jago')
    })
  })

  it('keeps save blocked by an invalid amount on the second item after deleting the first', () => {
    vi.mocked(useSubmitScannedData).mockReturnValue({
      handleSaveScannedItems: mockHandleSaveScannedItems,
      saving: false,
      saveError: null,
    })
    vi.mocked(useScanStore).mockReturnValue({
      ...mockStore,
      scanResult: {
        bank: 'BNI',
        accountId: 'acc-bni',
        statementPeriod: 'May 2026',
        openingBalance: 100000,
        closingBalance: 200000,
        items: [
          { name: 'Transfer in', amount: 50000, type: 'income', date: '2026-05-01T10:00:00.000Z' },
          { name: 'Transfer out', amount: 25000, type: 'expense', date: '2026-05-02T10:00:00.000Z' },
        ],
      },
    } as any)
    render(<BankStatementReviewForm accounts={[bniAccount as any]} />)

    const saveBtn = screen.getByRole('button', { name: 'Confirm & Save' })
    expect(saveBtn).toBeEnabled()

    fireEvent.change(screen.getByLabelText('Nominal transaksi bank 2'), {
      target: { value: '1,2,3' },
    })
    expect(saveBtn).toBeDisabled()

    // Deleting row 1 shifts the invalid row up; its error must follow it.
    fireEvent.click(screen.getAllByRole('button', { name: /Hapus transaksi ini/i })[0])
    expect(mockStore.deleteScanResultItem).toHaveBeenCalledWith(0)
    expect(saveBtn).toBeDisabled()
  })
})
