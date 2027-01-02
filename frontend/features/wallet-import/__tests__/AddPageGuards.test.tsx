import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import AddTransactionPage from '@/app/(dashboard)/add/page'
import { getAccountTransfer } from '@/features/accounts/actions/accounts'
import { getCashFlowById } from '@/features/cash-flow/actions/cash_flow'
import type { Tables } from '@/lib/database.types'

vi.mock('@/features/accounts/actions/accounts', () => ({
  getAccounts: vi.fn().mockResolvedValue([]),
  getAccountTransfer: vi.fn(),
}))

vi.mock('@/features/cash-flow/actions/cash_flow', () => ({
  getCashFlowById: vi.fn(),
}))

vi.mock('@/features/receipts/components/ScanDialog', () => ({
  ScanDialog: () => <div data-testid="scan-dialog" />,
}))

vi.mock('@/features/cash-flow/components/CashFlowForm', () => ({
  CashFlowForm: () => <div data-testid="cash-flow-form" />,
}))

vi.mock('@/features/accounts/components/TransferForm', () => ({
  TransferForm: () => <div data-testid="transfer-form" />,
}))

function cashFlowRow(overrides: Partial<Tables<'cash_flow'>>): Tables<'cash_flow'> {
  return {
    id: 'cf-1',
    user_id: 'user-1',
    account_id: 'acc-gopay',
    counterpart_account_id: null,
    created_at: '2026-12-20T00:00:00.000Z',
    date: '2026-12-20T10:00:00+07:00',
    description: 'Bukti impor',
    expense: 0,
    income: 0,
    main_category: 'Kebutuhan (Needs)',
    payment_method: 'GoPay Saldo',
    receipt_id: null,
    source_item_id: null,
    sub_category: null,
    transaction_time: null,
    transfer_group_id: null,
    ...overrides,
  }
}

describe('AddTransactionPage import guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAccountTransfer).mockResolvedValue(null)
  })

  it('does not open CashFlowForm for a refund row (negative expense)', async () => {
    vi.mocked(getCashFlowById).mockResolvedValue(
      cashFlowRow({
        id: 'cf-refund',
        description: 'Pengembalian Dana',
        expense: -605,
        main_category: 'Lainnya',
      })
    )

    const element = await AddTransactionPage({ searchParams: Promise.resolve({ edit: 'cf-refund' }) })
    render(element)

    expect(screen.getByRole('alert')).toHaveTextContent(/Pengembalian dana tidak dapat diedit/)
    expect(screen.queryByTestId('cash-flow-form')).toBeNull()
    expect(screen.queryByTestId('transfer-form')).toBeNull()
  })

  it('does not open TransferForm for a one-leg transfer group', async () => {
    vi.mocked(getCashFlowById).mockResolvedValue(
      cashFlowRow({
        id: 'cf-topup',
        description: 'GoPay Top Up',
        income: 200000,
        main_category: 'Transfer Antar Akun',
        sub_category: 'Transfer Masuk',
        transfer_group_id: 'group-one-leg',
      })
    )

    const element = await AddTransactionPage({ searchParams: Promise.resolve({ edit: 'cf-topup' }) })
    render(element)

    expect(getAccountTransfer).toHaveBeenCalledWith('group-one-leg')
    expect(screen.getByRole('alert')).toHaveTextContent(/satu sisi atau tidak lengkap/)
    expect(screen.queryByTestId('transfer-form')).toBeNull()
    expect(screen.queryByTestId('cash-flow-form')).toBeNull()
  })

  it('still opens TransferForm for a complete two-leg transfer group', async () => {
    vi.mocked(getCashFlowById).mockResolvedValue(
      cashFlowRow({
        id: 'cf-out',
        description: 'Transfer',
        expense: 100000,
        main_category: 'Transfer Antar Akun',
        sub_category: 'Transfer Keluar',
        transfer_group_id: 'group-complete',
      })
    )
    vi.mocked(getAccountTransfer).mockResolvedValue({
      transfer_group_id: 'group-complete',
      from_account_id: 'acc-gopay',
      to_account_id: 'acc-jago',
      amount: 100000,
      date: '2026-12-20T10:00:00+07:00',
      description: 'Transfer',
      fee: 0,
    })

    const element = await AddTransactionPage({ searchParams: Promise.resolve({ edit: 'cf-out' }) })
    render(element)

    expect(screen.getByTestId('transfer-form')).toBeInTheDocument()
    expect(screen.queryByTestId('cash-flow-form')).toBeNull()
  })
})
