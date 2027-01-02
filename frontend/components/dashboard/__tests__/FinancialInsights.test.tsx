import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FinancialInsights } from '@/components/dashboard/FinancialInsights'
import type { DashboardCashFlowEntry } from '@/lib/repositories/types'

function tx(overrides: Partial<DashboardCashFlowEntry>): DashboardCashFlowEntry {
  return {
    id: 'tx-1',
    date: '2026-12-01T10:00:00+07:00',
    main_category: 'Lainnya',
    sub_category: null,
    description: null,
    income: 0,
    expense: 0,
    payment_method: null,
    account_id: null,
    transfer_group_id: null,
    ...overrides,
  }
}

describe('FinancialInsights', () => {
  it('excludes transfer legs from monthly income totals', () => {
    render(
      <FinancialInsights
        transactions={[
          tx({
            id: 'transfer-in',
            income: 1000000,
            main_category: 'Transfer Antar Akun',
            sub_category: 'Transfer Masuk',
            transfer_group_id: 'group-1',
          }),
          tx({
            id: 'salary',
            date: '2026-12-02T10:00:00+07:00',
            income: 100000,
            main_category: 'Pendapatan (Income)',
          }),
        ]}
      />
    )

    expect(screen.getByText(/\+Rp\s*100\.000/)).toBeInTheDocument()
    expect(screen.queryByText(/1\.100\.000/)).toBeNull()
  })
})
