import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { WalletImportRecordsPanel } from '@/features/wallet-import/components/WalletImportRecordsPanel'
import {
  listWalletImportRecords,
  updateWalletImportRecord,
} from '@/features/wallet-import/actions/wallet-import'
import type { Account } from '@/lib/repositories/types'
import type { RawRow, WalletImportRecordItem } from '@/features/wallet-import/types'

vi.mock('@/features/wallet-import/actions/wallet-import', () => ({
  listWalletImportRecords: vi.fn(),
  updateWalletImportRecord: vi.fn(),
  commitWalletImportRecord: vi.fn(),
  getWalletEvidenceUrl: vi.fn(),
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

function raw(overrides: Partial<RawRow>): RawRow {
  return {
    rowNo: 1,
    externalId: null,
    fileName: null,
    occurredAt: '2026-12-20T10:00:00+07:00',
    title: 'Tanpa judul',
    nominal: 0,
    total: null,
    method: null,
    portions: [],
    cancelled: false,
    ...overrides,
  }
}

const flaggedRecord: WalletImportRecordItem = {
  id: 'rec-189',
  source: 'gopay',
  externalId: 'trx-189',
  fileSha256: null,
  evidencePath: 'user-1/gopay/abc.png',
  raw: raw({ rowNo: 189, title: 'Pembayaran VISA', nominal: 16550, externalId: 'trx-189' }),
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

const coinRecord: WalletImportRecordItem = {
  ...flaggedRecord,
  id: 'rec-coin',
  externalId: 'trx-coin',
  reviewReasons: [],
  status: 'posted',
  raw: raw({ rowNo: 9, title: 'Reward Belanja', nominal: 100, externalId: 'trx-coin' }),
  unitEntry: { id: 'ue-1', amount: 100, occurredAt: '2026-12-20T10:00:00+07:00' },
}

describe('WalletImportRecordsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(listWalletImportRecords).mockResolvedValue({
      success: true,
      data: { items: [flaggedRecord, coinRecord], nextCursor: null },
    })
    vi.mocked(updateWalletImportRecord).mockResolvedValue({
      success: true,
      data: { recordId: 'rec-189', status: 'posted', result: 'resolved', revision: 2 },
    })
  })

  it('lists review reasons and coin entries without Rupiah formatting', () => {
    render(
      <WalletImportRecordsPanel
        initialRecords={[flaggedRecord, coinRecord]}
        initialNextCursor={null}
        accounts={accounts}
      />
    )

    expect(
      screen.getByText('Bukti ditandai PERLU-TINJAU; pilih akun untuk membukukan.')
    ).toBeInTheDocument()

    const coinRow = screen.getByText('Reward Belanja').closest('li')
    expect(coinRow).not.toBeNull()
    expect(coinRow!.textContent).toContain('100 coin')
    expect(coinRow!.textContent).not.toMatch(/Rp/)
  })

  it('scrolls to and focuses the detail panel once when a record is opened', async () => {
    const scrolled: Element[] = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    render(
      <WalletImportRecordsPanel
        initialRecords={[flaggedRecord, coinRecord]}
        initialNextCursor={null}
        accounts={accounts}
      />
    )
    expect(scrolled).toHaveLength(0)

    const row = screen.getByText('Pembayaran VISA').closest('li')!
    fireEvent.click(within(row).getByRole('button', { name: /Tinjau/ }))
    const heading = await screen.findByRole('heading', { name: 'Pembayaran VISA' })

    expect(scrolled).toHaveLength(1)
    expect(scrolled[0]).toContainElement(heading)
    expect(scrolled[0]).toHaveFocus()
    expect(scrolled[0]).toBe(screen.getByRole('region', { name: 'Detail catatan Pembayaran VISA' }))
    spy.mockRestore()
  })

  it('scrolls to a deep-linked record that has to be looked up', async () => {
    const scrolled: Element[] = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    vi.mocked(listWalletImportRecords).mockResolvedValue({
      success: true,
      data: { items: [flaggedRecord], nextCursor: null },
    })
    render(
      <WalletImportRecordsPanel
        initialRecords={[coinRecord]}
        initialNextCursor={null}
        accounts={accounts}
        initialSelectedId="rec-189"
      />
    )

    const heading = await screen.findByRole('heading', { name: 'Pembayaran VISA' })
    expect(scrolled).toHaveLength(1)
    expect(scrolled[0]).toContainElement(heading)
    spy.mockRestore()
  })

  it('completes a flagged record and posts it through updateWalletImportRecord', async () => {
    render(
      <WalletImportRecordsPanel
        initialRecords={[flaggedRecord, coinRecord]}
        initialNextCursor={null}
        accounts={accounts}
      />
    )

    const row = screen.getByText('Pembayaran VISA').closest('li')!
    fireEvent.click(within(row).getByRole('button', { name: /Tinjau/ }))

    expect(await screen.findByRole('heading', { name: 'Pembayaran VISA' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Akun'), { target: { value: 'acc-gopay' } })
    fireEvent.click(screen.getByRole('button', { name: /Simpan perubahan/ }))

    await waitFor(() =>
      expect(updateWalletImportRecord).toHaveBeenCalledWith({
        recordId: 'rec-189',
        expectedRevision: 1,
        overrides: { accountId: 'acc-gopay' },
      })
    )
    await waitFor(() =>
      expect(listWalletImportRecords).toHaveBeenCalledWith({ recordId: 'rec-189' })
    )
  })
})
