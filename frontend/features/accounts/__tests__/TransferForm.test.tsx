import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TransferForm } from '@/features/accounts/components/TransferForm'
import { createTransfer } from '@/features/accounts/actions/accounts'
import type { Account } from '@/lib/repositories/types'

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/features/accounts/actions/accounts', () => ({
  createTransfer: vi.fn(),
  updateTransfer: vi.fn(),
  deleteTransfer: vi.fn(),
}))

const makeAccount = (overrides: Partial<Account>): Account => ({
  id: '11111111-1111-4111-8111-111111111111',
  user_id: 'user-1',
  type: 'bank',
  institution_name: 'BSI',
  display_name: 'BSI Utama',
  account_last4: null,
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
  ...overrides,
})

const accounts: Account[] = [
  makeAccount({}),
  makeAccount({
    id: '22222222-2222-4222-8222-222222222222',
    type: 'cash',
    institution_name: null,
    display_name: 'Dompet Utama',
  }),
]

describe('TransferForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows field errors returned by createTransfer as an alert', async () => {
    vi.mocked(createTransfer).mockResolvedValue({
      success: false,
      error: 'Validasi gagal',
      fieldErrors: { amount: ['Nominal tidak valid'] },
    })

    render(<TransferForm accounts={accounts} />)

    fireEvent.change(screen.getByLabelText(/Dari Akun/), {
      target: { value: accounts[0].id },
    })
    fireEvent.change(screen.getByLabelText(/Ke Akun/), {
      target: { value: accounts[1].id },
    })
    fireEvent.change(screen.getByLabelText(/Nominal/), {
      target: { value: '100000' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Catat Transfer/ }))

    await waitFor(() => {
      expect(screen.getByText('Nominal tidak valid')).toBeInTheDocument()
    })
    expect(screen.getByText('Nominal tidak valid')).toHaveAttribute('role', 'alert')
    expect(createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        from_account_id: accounts[0].id,
        to_account_id: accounts[1].id,
        amount: 100000,
      })
    )
  })

  it('shows the delete button when editing an existing transfer', () => {
    render(
      <TransferForm
        accounts={accounts}
        initialData={{
          transfer_group_id: '33333333-3333-4333-8333-333333333333',
          from_account_id: accounts[0].id,
          to_account_id: accounts[1].id,
          amount: 100000,
          date: '2026-01-05T00:00:00.000Z',
          description: 'Pindah dana',
          fee: 2500,
        }}
      />
    )

    expect(screen.getByRole('button', { name: /Hapus Transfer/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Simpan Transfer/ })).toBeInTheDocument()
  })

  it('warns when fewer than two active accounts are available', () => {
    render(<TransferForm accounts={[accounts[0]]} />)

    const warning = screen.getByRole('alert')
    expect(warning).toHaveTextContent(
      'Diperlukan minimal dua akun aktif dengan mata uang yang sama untuk transfer.'
    )
  })
})
