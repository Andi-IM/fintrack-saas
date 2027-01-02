import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ImportRecordDetail } from '@/features/wallet-import/components/ImportRecordDetail'
import { updateWalletImportRecord } from '@/features/wallet-import/actions/wallet-import'
import type { WalletImportRecordItem } from '@/features/wallet-import/types'

vi.mock('@/features/wallet-import/actions/wallet-import', () => ({
  updateWalletImportRecord: vi.fn(),
  commitWalletImportRecord: vi.fn(),
  getWalletEvidenceUrl: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const record: WalletImportRecordItem = {
  id: 'rec-189',
  source: 'gopay',
  externalId: 'trx-189',
  fileSha256: null,
  evidencePath: null,
  raw: {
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
  },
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

describe('ImportRecordDetail', () => {
  it('disables the evidence attach control while a save is pending', () => {
    vi.mocked(updateWalletImportRecord).mockReturnValue(new Promise(() => {}))
    render(<ImportRecordDetail record={record} accounts={[]} />)

    const fileInput = screen.getByLabelText<HTMLInputElement>('Lampirkan screenshot bukti')
    const attachButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Lampirkan' })
    fireEvent.change(fileInput, {
      target: { files: [new File(['x'], 'bukti.png', { type: 'image/png' })] },
    })
    expect(attachButton.disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))

    expect(updateWalletImportRecord).toHaveBeenCalledTimes(1)
    expect(attachButton.disabled).toBe(true)
    expect(fileInput.disabled).toBe(true)
  })
})
