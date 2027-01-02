import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import { AccountList } from '@/features/accounts/components/AccountList'
import { insertAccount, updateAccount } from '@/features/accounts/actions/accounts'
import type { AccountWithBalance } from '@/features/accounts/types'

const refresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/features/accounts/actions/accounts', () => ({
  archiveAccount: vi.fn(),
  insertAccount: vi.fn(),
  updateAccount: vi.fn(),
}))

function account(overrides: Partial<AccountWithBalance>): AccountWithBalance {
  return {
    id: 'acc-1',
    user_id: 'user-1',
    type: 'bank',
    institution_name: 'BCA',
    display_name: 'BCA Utama',
    account_last4: '1234',
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 1000000,
    opening_balance_at: '2026-01-01T00:00:00Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    current_balance: 1500000,
    balance_source: 'opening_plus_ledger',
    balance_as_of: null,
    ...overrides,
  }
}

const accounts: AccountWithBalance[] = [
  account({ id: 'acc-bank', display_name: 'BCA Utama', is_default: true }),
  account({
    id: 'acc-wallet',
    type: 'ewallet',
    display_name: 'GoPay Titipan',
    institution_name: null,
    current_balance: 500000,
    include_in_net_worth: false,
    ownership: 'custodial',
    owner_label: 'Ibu',
  }),
  account({
    id: 'acc-cash',
    type: 'cash',
    display_name: 'Dompet Lama',
    institution_name: null,
    current_balance: 200000,
    status: 'closed',
  }),
]

describe('AccountList', () => {
  it('totals only active net-worth accounts and flags excluded or archived accounts', () => {
    render(<AccountList accounts={accounts} />)

    const totals = screen.getByRole('region', { name: 'Total saldo akun' })
    expect(within(totals).getByText('Total IDR · masuk net worth')).toBeInTheDocument()
    expect(within(totals).getByText(/1\.500\.000/)).toBeInTheDocument()
    expect(within(totals).queryByText(/700\.000/)).toBeNull()

    expect(screen.getByRole('region', { name: 'Akun Bank' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Akun E-Wallet' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Akun Tunai' })).toBeInTheDocument()

    expect(screen.getByText('Default')).toBeInTheDocument()
    expect(screen.getByText('Titipan: Ibu')).toBeInTheDocument()
    expect(screen.getByText('Di luar net worth')).toBeInTheDocument()
    expect(screen.getByText('Arsip')).toBeInTheDocument()
  })

  it('offers archive only for active accounts', () => {
    render(<AccountList accounts={accounts} />)

    expect(screen.getByRole('button', { name: 'Arsipkan BCA Utama' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Arsipkan Dompet Lama' })).toBeNull()
  })

  it('opens the create dialog and the edit dialog for an existing account', () => {
    render(<AccountList accounts={accounts} />)

    fireEvent.click(screen.getByRole('button', { name: 'Tambah Akun' }))
    const createDialog = screen.getByRole('dialog')
    expect(within(createDialog).getByRole('heading', { name: 'Tambah Akun' })).toBeInTheDocument()
    fireEvent.keyDown(createDialog, { key: 'Escape' })

    fireEvent.click(screen.getByRole('button', { name: 'Edit BCA Utama' }))
    const editDialog = screen.getByRole('dialog')
    expect(within(editDialog).getByRole('heading', { name: 'Edit Akun' })).toBeInTheDocument()
  })

  it('blocks saving an invalid opening balance and submits the parsed amount', async () => {
    vi.mocked(updateAccount).mockResolvedValue({ success: true } as Awaited<ReturnType<typeof updateAccount>>)
    render(<AccountList accounts={accounts} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit BCA Utama' }))
    const dialog = screen.getByRole('dialog')
    const openingBalance = within(dialog).getByLabelText('Saldo Awal')
    const save = within(dialog).getByRole('button', { name: 'Simpan' })

    fireEvent.change(openingBalance, { target: { value: '1,234' } })
    expect(save).toBeDisabled()

    fireEvent.change(openingBalance, { target: { value: '-1.234.567' } })
    expect(save).toBeEnabled()
    fireEvent.click(save)

    await waitFor(() =>
      expect(updateAccount).toHaveBeenCalledWith('acc-bank', expect.objectContaining({ opening_balance: -1234567 })),
    )
  })

  it('shows the opening-balance-unset badge only when flagged and the opening balance is zero', () => {
    const flagged = account({
      id: 'acc-flagged',
      display_name: 'Tabungan by Jago',
      opening_balance: 0,
      current_balance: 0,
      metadata: { opening_balance_unset: true },
    })
    const flaggedWithBalance = account({
      id: 'acc-filled',
      display_name: 'Tabungan Terisi',
      opening_balance: 5000,
      metadata: { opening_balance_unset: true },
    })
    render(<AccountList accounts={[flagged, flaggedWithBalance]} />)

    expect(screen.getAllByText('Saldo awal belum diisi')).toHaveLength(1)
  })

  it('shows the opening date in WIB and submits the opening balance unset flag', async () => {
    vi.mocked(updateAccount).mockResolvedValue({ success: true } as Awaited<ReturnType<typeof updateAccount>>)
    const flagged = account({
      id: 'acc-flagged',
      display_name: 'Tabungan by Jago',
      opening_balance: 0,
      current_balance: 0,
      metadata: { opening_balance_unset: true },
    })
    render(<AccountList accounts={[flagged]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit Tabungan by Jago' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText('Tanggal Saldo Awal (WIB, UTC+07:00)')).toHaveValue('2026-01-01T07:00')
    const checkbox = within(dialog).getByRole('checkbox', { name: /Saldo awal belum diisi/ })
    expect(checkbox).toBeChecked()

    fireEvent.click(checkbox)
    fireEvent.change(within(dialog).getByLabelText('Saldo Awal'), { target: { value: '500000' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))

    await waitFor(() =>
      expect(updateAccount).toHaveBeenCalledWith(
        'acc-flagged',
        expect.objectContaining({
          opening_balance: 500000,
          openingBalanceUnset: false,
          opening_balance_at: '2026-01-01T00:00:00.000Z',
        })
      )
    )
  })

  it('creates an account with opening balance unset as zero', async () => {
    vi.mocked(insertAccount).mockResolvedValue({ success: true } as Awaited<ReturnType<typeof insertAccount>>)
    render(<AccountList accounts={accounts} />)

    fireEvent.click(screen.getByRole('button', { name: 'Tambah Akun' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Jenis Akun'), { target: { value: 'cash' } })
    fireEvent.change(within(dialog).getByLabelText('Nama Akun'), { target: { value: 'Kas Baru' } })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Saldo awal belum diisi/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Buat Akun' }))

    await waitFor(() =>
      expect(insertAccount).toHaveBeenCalledWith(
        expect.objectContaining({ opening_balance: 0, openingBalanceUnset: true })
      )
    )
  })

  it('labels the opening balance with the currency typed in the form', () => {
    render(<AccountList accounts={accounts} />)

    fireEvent.click(screen.getByRole('button', { name: 'Tambah Akun' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Mata Uang'), { target: { value: 'usd' } })

    expect(within(dialog).getByText('USD')).toBeInTheDocument()
  })
})
