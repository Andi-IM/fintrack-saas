import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CoinAccountSection } from '@/features/wallet-import/components/CoinAccountSection'
import {
  getWalletEvidenceUrl,
  listUnitLedger,
} from '@/features/wallet-import/actions/wallet-import'
import type { UnitAccountBalance } from '@/features/wallet-import/types'

vi.mock('@/features/wallet-import/actions/wallet-import', () => ({
  listUnitLedger: vi.fn(),
  getWalletEvidenceUrl: vi.fn(),
}))

const unitAccounts: UnitAccountBalance[] = [
  {
    id: 'unit-1',
    unitCode: 'GOPAY_COIN',
    displayName: 'GoPay Coins',
    openingBalance: 0,
    openingBalanceAt: '2026-12-31T17:00:00.000Z',
    currentBalance: 0,
  },
]

describe('CoinAccountSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(listUnitLedger).mockResolvedValue({
      success: true,
      data: {
        items: [
          {
            id: 'entry-1',
            unitAccountId: 'unit-1',
            amount: 738668,
            occurredAt: '2026-12-01T10:00:00+07:00',
            description: 'Cashback',
            recordId: 'rec-1',
            evidencePath: 'user-1/gopay/abc.png',
            createdAt: '2026-12-01T03:00:00.000Z',
          },
          {
            id: 'entry-2',
            unitAccountId: 'unit-1',
            amount: -742268,
            occurredAt: '2026-12-02T10:00:00+07:00',
            description: 'Belanja',
            recordId: 'rec-2',
            evidencePath: null,
            createdAt: '2026-12-02T03:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
    })
    vi.mocked(getWalletEvidenceUrl).mockResolvedValue({
      success: true,
      data: { url: 'https://example.test/coin.png' },
    })
  })

  it('shows coin balance and history as coins without formatting as Rupiah', async () => {
    render(<CoinAccountSection unitAccounts={unitAccounts} />)

    expect(screen.getByRole('heading', { name: /GoPay Coins/i })).toBeInTheDocument()
    expect(screen.getByText('0 coin')).toBeInTheDocument()

    await waitFor(() => expect(listUnitLedger).toHaveBeenCalledWith({ unitAccountId: 'unit-1' }))
    expect(await screen.findByText('+738.668 coin')).toBeInTheDocument()
    expect(screen.getByText('-742.268 coin')).toBeInTheDocument()

    const history = screen.getByRole('region', { name: 'Riwayat GoPay Coins' })
    expect(history.textContent).not.toMatch(/Rp/)
  })

  it('opens the evidence viewer for a coin entry record', async () => {
    render(<CoinAccountSection unitAccounts={unitAccounts} />)

    const evidenceButton = await screen.findByRole('button', { name: 'Lihat bukti Cashback' })
    fireEvent.click(evidenceButton)

    await waitFor(() =>
      expect(getWalletEvidenceUrl).toHaveBeenCalledWith({ recordId: 'rec-1' })
    )
  })
})
