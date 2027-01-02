import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { WalletImportScreen } from '@/features/wallet-import/components/WalletImportScreen'
import {
  commitWalletImportRecord,
  deleteWalletMapping,
  listWalletMappings,
  previewWalletImport,
  saveWalletMappings,
} from '@/features/wallet-import/actions/wallet-import'
import type {
  Account,
} from '@/lib/repositories/types'
import type {
  Mapping,
  PreviewItem,
  WalletImportActionResponse,
  PreviewResult,
  RawRow,
} from '@/features/wallet-import/types'

vi.mock('@/features/wallet-import/actions/wallet-import', () => ({
  previewWalletImport: vi.fn(),
  saveWalletMappings: vi.fn(),
  commitWalletImportRecord: vi.fn(),
  getWalletEvidenceUrl: vi.fn(),
  listWalletMappings: vi.fn(),
  deleteWalletMapping: vi.fn(),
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

function previewResult(): PreviewResult {
  const rupiahItem: PreviewItem = {
    rowKey: 'row:074',
    raw: raw({ rowNo: 74, title: 'Pengembalian Dana', nominal: 605, externalId: 'trx-074' }),
    file: null,
    outcome: 'post',
    reasons: [],
    legs: [
      {
        key: 'refund',
        kind: 'refund',
        accountId: 'acc-gopay',
        direction: 'in',
        amount: 605,
        date: '2026-12-20T10:00:00+07:00',
        unit: 'IDR',
      },
    ],
    candidates: {},
    suggestedLinks: {},
  }
  const coinItem: PreviewItem = {
    rowKey: 'row:009',
    raw: raw({ rowNo: 9, title: 'Reward Belanja', nominal: 50, externalId: 'trx-009' }),
    file: null,
    outcome: 'post',
    reasons: [],
    legs: [
      {
        key: 'coins',
        accountId: null,
        direction: 'in',
        amount: 50,
        date: '2026-12-20T10:00:00+07:00',
        unit: 'GOPAY_COIN',
      },
    ],
    candidates: {},
    suggestedLinks: {},
  }
  const flaggedItem: PreviewItem = {
    rowKey: 'row:189',
    raw: raw({ rowNo: 189, title: 'Pembayaran VISA', nominal: 16550, externalId: 'trx-189' }),
    file: null,
    outcome: 'needs_review',
    reasons: ['flagged_review'],
    legs: [],
    candidates: {},
    suggestedLinks: {},
  }
  return {
    items: [rupiahItem, coinItem, flaggedItem],
    counts: {
      post: 2,
      evidenceOnly: 0,
      needsReview: 1,
      alreadyImported: 0,
      conflict: 0,
      invalid: 0,
    },
    unmatchedFiles: [],
    warnings: [
      {
        code: 'history_changes_balance',
        message: 'Transaksi sebelum 1 Januari 2027 akan mengubah saldo.',
      },
    ],
    balanceImpact: [
      {
        accountId: 'acc-gopay',
        unit: 'IDR',
        name: 'GoPay Saldo',
        current: 1193,
        delta: 0,
        projected: 1193,
      },
      {
        accountId: null,
        unit: 'GOPAY_COIN',
        name: 'GoPay Coins',
        current: 0,
        delta: 0,
        projected: 0,
      },
    ],
  }
}

function tsvFile(name: string, content: string): File {
  const file = new File([content], name, { type: 'text/tab-separated-values' })
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) })
  return file
}

async function previewWithSavedMapping() {
  vi.mocked(listWalletMappings).mockResolvedValue({
    success: true,
    data: [{ kind: 'account', key: 'jago', accountId: 'acc-gopay' }],
  })
  render(<WalletImportScreen accounts={accounts} />)
  fireEvent.change(screen.getByLabelText('index.tsv'), {
    target: { files: [tsvFile('index.tsv', 'idx\tfile\n1\t1.png')] },
  })
  fireEvent.change(screen.getByLabelText('jenis_pembayaran_bukti.tsv'), {
    target: { files: [tsvFile('jenis_pembayaran_bukti.tsv', 'idx\tteks\n1\tx')] },
  })
  fireEvent.click(screen.getByRole('button', { name: /Buat pratinjau/ }))
  const select = await screen.findByLabelText<HTMLSelectElement>('Jago')
  await waitFor(() => expect(select).toHaveValue('acc-gopay'))
  return select
}

describe('WalletImportScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(previewWalletImport).mockResolvedValue({
      success: true,
      data: previewResult(),
    })
    vi.mocked(saveWalletMappings).mockResolvedValue({ success: true, data: [] })
    vi.mocked(listWalletMappings).mockResolvedValue({ success: true, data: [] })
    vi.mocked(commitWalletImportRecord).mockResolvedValue({
      success: true,
      data: { recordId: 'rec-1', status: 'posted', result: 'created', revision: 1 },
    })
  })

  it('previews without writing, renders coins as coins, then commits per proof on confirm', async () => {
    render(<WalletImportScreen accounts={accounts} />)

    fireEvent.change(screen.getByLabelText('index.tsv'), {
      target: { files: [tsvFile('index.tsv', 'idx\tfile\n1\t1.png')] },
    })
    fireEvent.change(screen.getByLabelText('jenis_pembayaran_bukti.tsv'), {
      target: { files: [tsvFile('jenis_pembayaran_bukti.tsv', 'idx\tteks\n1\tx')] },
    })

    fireEvent.click(screen.getByRole('button', { name: /Buat pratinjau/ }))

    expect(await screen.findByText('Riwayat mengubah saldo')).toBeInTheDocument()
    expect(previewWalletImport).toHaveBeenCalledWith({
      indexTsv: 'idx\tfile\n1\t1.png',
      methodTsv: 'idx\tteks\n1\tx',
      files: [],
      mappings: [],
      overrides: {},
    })
    expect(commitWalletImportRecord).not.toHaveBeenCalled()
    expect(saveWalletMappings).not.toHaveBeenCalled()

    const coinList = screen.getByRole('list', { name: 'Daftar bukti pratinjau' })
    const coinRow = within(coinList).getByText('Reward Belanja').closest('li')
    expect(coinRow).not.toBeNull()
    expect(coinRow!.textContent).toContain('50 coin')
    expect(coinRow!.textContent).not.toMatch(/Rp/)

    const impact = screen.getByRole('region', { name: 'Dampak ke saldo' })
    expect(within(impact).getByText(/GoPay Coins · coin/)).toBeInTheDocument()
    expect(within(impact).getByText(/0 coin → 0 coin/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Konfirmasi impor 3 bukti/ }))

    await waitFor(() => expect(commitWalletImportRecord).toHaveBeenCalledTimes(3))
    expect(saveWalletMappings).not.toHaveBeenCalled()
    const firstForm = vi.mocked(commitWalletImportRecord).mock.calls[0][0]
    const payload = JSON.parse(String(firstForm.get('payload'))) as {
      raw: RawRow
      overrides: Record<string, unknown>
      fileSha256: string | null
    }
    expect(payload.raw.title).toBe('Pengembalian Dana')
    expect(payload.fileSha256).toBeNull()
    expect(payload.overrides).toEqual({})

    expect(
      await screen.findByText(/Semua 3 bukti selesai diproses/)
    ).toBeInTheDocument()
  })

  it('deletes a removed saved mapping and refreshes the preview without it', async () => {
    vi.mocked(deleteWalletMapping).mockResolvedValue({ success: true })
    const select = await previewWithSavedMapping()
    vi.mocked(previewWalletImport).mockClear()
    vi.mocked(listWalletMappings).mockResolvedValue({ success: true, data: [] })

    fireEvent.change(select, { target: { value: '' } })

    await waitFor(() =>
      expect(deleteWalletMapping).toHaveBeenCalledWith({ kind: 'account', key: 'jago' })
    )
    await waitFor(
      () =>
        expect(previewWalletImport).toHaveBeenLastCalledWith(
          expect.objectContaining({ mappings: [] })
        ),
      { timeout: 2000 }
    )
    expect(select).toHaveValue('')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Konfirmasi impor 3 bukti/ })).toBeEnabled()
    )
  })

  it('keeps confirm blocked after a failed mapping load until refresh reloads it', async () => {
    vi.mocked(listWalletMappings).mockResolvedValue({
      success: false,
      error: 'Gagal memuat pemetaan tersimpan.',
    })
    render(<WalletImportScreen accounts={accounts} />)
    fireEvent.change(screen.getByLabelText('index.tsv'), {
      target: { files: [tsvFile('index.tsv', 'idx\tfile\n1\t1.png')] },
    })
    fireEvent.change(screen.getByLabelText('jenis_pembayaran_bukti.tsv'), {
      target: { files: [tsvFile('jenis_pembayaran_bukti.tsv', 'idx\tteks\n1\tx')] },
    })
    fireEvent.click(screen.getByRole('button', { name: /Buat pratinjau/ }))

    const select = await screen.findByLabelText<HTMLSelectElement>('Jago')
    const confirm = screen.getByRole('button', { name: /Konfirmasi impor 3 bukti/ })
    expect(screen.getByText(/Gagal memuat pemetaan tersimpan/)).toBeInTheDocument()
    expect(confirm).toBeDisabled()
    vi.mocked(previewWalletImport).mockClear()

    fireEvent.change(select, { target: { value: 'acc-gopay' } })

    // The debounced re-preview succeeds, yet saved mappings are still unknown.
    await waitFor(() => expect(previewWalletImport).toHaveBeenCalled(), { timeout: 2000 })
    await waitFor(() =>
      expect(screen.queryByText(/Memperbarui pratinjau/)).not.toBeInTheDocument()
    )
    expect(screen.getByText(/Gagal memuat pemetaan tersimpan/)).toBeInTheDocument()
    expect(confirm).toBeDisabled()

    vi.mocked(listWalletMappings).mockResolvedValue({ success: true, data: [] })
    fireEvent.click(screen.getByRole('button', { name: /Perbarui pratinjau/ }))

    await waitFor(() => expect(confirm).toBeEnabled())
    expect(screen.queryByText(/Gagal memuat pemetaan tersimpan/)).not.toBeInTheDocument()
  })

  it('previews with edits made while the refresh was still reloading mappings', async () => {
    vi.mocked(listWalletMappings).mockResolvedValue({
      success: false,
      error: 'Gagal memuat pemetaan tersimpan.',
    })
    render(<WalletImportScreen accounts={accounts} />)
    fireEvent.change(screen.getByLabelText('index.tsv'), {
      target: { files: [tsvFile('index.tsv', 'idx\tfile\n1\t1.png')] },
    })
    fireEvent.change(screen.getByLabelText('jenis_pembayaran_bukti.tsv'), {
      target: { files: [tsvFile('jenis_pembayaran_bukti.tsv', 'idx\tteks\n1\tx')] },
    })
    fireEvent.click(screen.getByRole('button', { name: /Buat pratinjau/ }))
    const select = await screen.findByLabelText<HTMLSelectElement>('Jago')

    const reload = Promise.withResolvers<WalletImportActionResponse<Mapping[]>>()
    vi.mocked(listWalletMappings).mockReturnValue(reload.promise)
    vi.mocked(previewWalletImport).mockClear()
    fireEvent.click(screen.getByRole('button', { name: /Perbarui pratinjau/ }))

    fireEvent.change(select, { target: { value: 'acc-gopay' } })
    const row = within(screen.getByRole('list', { name: 'Daftar bukti pratinjau' }))
      .getByText('Reward Belanja')
      .closest('li')!
    fireEvent.click(within(row).getByRole('button', { name: /Koreksi/ }))
    fireEvent.change(screen.getByLabelText('Klasifikasi'), {
      target: { value: 'evidence_only' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan koreksi' }))

    // Outlast the 700ms debounce, so a late refresh cannot be hidden by a later re-preview.
    await new Promise((resolve) => setTimeout(resolve, 900))
    reload.resolve({ success: true, data: [] })

    await waitFor(
      () =>
        expect(screen.getByRole('button', { name: /Konfirmasi impor 3 bukti/ })).toBeEnabled(),
      { timeout: 2000 }
    )
    expect(previewWalletImport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mappings: [{ kind: 'account', key: 'jago', accountId: 'acc-gopay' }],
        overrides: { 'row:009': { disposition: 'evidence_only' } },
      })
    )
    expect(select).toHaveValue('acc-gopay')
  })

  it('keeps the mapping and blocks confirm when deleting it fails', async () => {
    vi.mocked(deleteWalletMapping).mockResolvedValue({
      success: false,
      error: 'Gagal menghapus pemetaan',
    })
    const select = await previewWithSavedMapping()

    fireEvent.change(select, { target: { value: '' } })

    expect(await screen.findByText(/Gagal menghapus pemetaan/)).toBeInTheDocument()
    expect(select).toHaveValue('acc-gopay')
    const confirm = screen.getByRole('button', { name: /Konfirmasi impor 3 bukti/ })
    expect(confirm).toBeDisabled()
    fireEvent.click(confirm)
    expect(commitWalletImportRecord).not.toHaveBeenCalled()
  })
})
