import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import ImportPage from '@/app/(dashboard)/import/page'
import { getAccounts } from '@/features/accounts/actions/accounts'
import { listWalletImportRecords } from '@/features/wallet-import/actions/wallet-import'
import type { Account } from '@/lib/repositories/types'
import type { RawRow, WalletImportRecordItem } from '@/features/wallet-import/types'

vi.mock('@/features/accounts/actions/accounts', () => ({
  getAccounts: vi.fn(),
}))

vi.mock('@/features/wallet-import/actions/wallet-import', () => ({
  previewWalletImport: vi.fn(),
  saveWalletMappings: vi.fn(),
  commitWalletImportRecord: vi.fn(),
  listWalletImportRecords: vi.fn(),
  updateWalletImportRecord: vi.fn(),
  getWalletEvidenceUrl: vi.fn(),
  listWalletMappings: vi.fn(async () => ({ success: true, data: [] })),
  deleteWalletMapping: vi.fn(async () => ({ success: true })),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const accounts: Account[] = [
  {
    id: 'acc-gopay',
    user_id: 'user-1',
    type: 'ewallet',
    institution_name: 'GoPay',
    display_name: 'GoPay Saldo',
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 1193,
    opening_balance_at: '2026-12-31T17:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: '2026-12-31T17:00:00.000Z',
    updated_at: '2026-12-31T17:00:00.000Z',
  },
]

const raw: RawRow = {
  rowNo: 189,
  externalId: 'trx-189',
  fileName: null,
  occurredAt: '2026-12-20T10:00:00+07:00',
  title: 'Pembayaran VISA',
  nominal: 16550,
  total: null,
  method: null,
  portions: [],
  cancelled: false,
}

const record: WalletImportRecordItem = {
  id: 'rec-189',
  source: 'gopay',
  externalId: 'trx-189',
  fileSha256: null,
  evidencePath: null,
  raw,
  overrides: {},
  occurredAt: '2026-12-20T10:00:00+07:00',
  status: 'needs_review',
  reviewReasons: ['flagged_review'],
  revision: 1,
  createdAt: '2026-12-31T17:00:00.000Z',
  updatedAt: '2026-12-31T17:00:00.000Z',
  links: [],
  unitEntry: null,
  candidates: {},
}

describe('ImportPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAccounts).mockResolvedValue(accounts)
    vi.mocked(listWalletImportRecords).mockResolvedValue({
      success: true,
      data: { items: [record], nextCursor: null },
    })
  })

  it('loads accounts and records, then opens the record from ?record=', async () => {
    const element = await ImportPage({ searchParams: Promise.resolve({ record: 'rec-189' }) })
    render(element)

    expect(screen.getByRole('heading', { level: 1, name: 'Impor Bukti GoPay' })).toBeInTheDocument()
    expect(screen.getByText('1. Pilih berkas impor')).toBeInTheDocument()
    expect(screen.getByText('Antrean catatan impor')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pembayaran VISA' })).toBeInTheDocument()
    expect(getAccounts).toHaveBeenCalledWith({ status: 'active' })
    expect(listWalletImportRecords).toHaveBeenCalledWith({})
  })
})
