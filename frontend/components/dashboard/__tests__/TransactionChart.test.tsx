import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import type { ComponentType, ReactNode } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { TransactionChart } from '@/components/dashboard/TransactionChart'
import type { DashboardCashFlowEntry } from '@/lib/repositories/types'

const chartState = vi.hoisted(() => ({
  plotArea: { x: 85, y: 15, width: 700, height: 300 } as {
    x: number
    y: number
    width: number
    height: number
  } | null,
  zeroY: 165 as number | undefined,
}))

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) =>
    React.createElement('div', null, children),
  AreaChart: ({ children, data }: { children: ReactNode; data: unknown }) =>
    React.createElement(
      'svg',
      { 'data-testid': 'area-chart', 'data-points': JSON.stringify(data) },
      children
    ),
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  ReferenceLine: ({ y }: { y: number }) =>
    React.createElement('line', { 'data-testid': 'reference-line', 'data-y': String(y) }),
  Area: (props: {
    dataKey: string
    name?: string
    baseValue?: number
    fill?: string | { color?: string; definition?: ComponentType<{ id: string }> }
  }) => {
    const fill = props.fill
    const definition = fill && typeof fill === 'object' ? fill.definition : undefined
    return React.createElement(
      'g',
      {
        'data-testid': 'area',
        'data-datakey': props.dataKey,
        'data-name': props.name,
        'data-basevalue': props.baseValue === undefined ? undefined : String(props.baseValue),
        'data-fill': typeof fill === 'string' ? fill : `color:${fill?.color ?? ''}`,
      },
      definition ? React.createElement(definition, { id: `fill-${props.dataKey}` }) : null
    )
  },
  usePlotArea: () => chartState.plotArea,
  useYAxisScale: () => (value: unknown) => (value === 0 ? chartState.zeroY : undefined),
}))

function tx(id: string, date: string, income: number, expense: number): DashboardCashFlowEntry {
  return {
    id,
    date,
    main_category: 'Lainnya',
    sub_category: null,
    description: null,
    income,
    expense,
    payment_method: null,
    account_id: null,
    transfer_group_id: null,
  }
}

// Running balances: -12000, -316500, 1547950, 2063399.
const mixedTransactions = [
  tx('t1', '2026-12-01', 0, 12000),
  tx('t2', '2026-12-02', 0, 304500),
  tx('t3', '2026-12-03', 1864450, 0),
  tx('t4', '2026-12-04', 515449, 0),
]

const positiveTransactions = [tx('p1', '2026-12-01', 500000, 0)]
const negativeTransactions = [tx('n1', '2026-12-01', 0, 500000)]

function findGradient(root: Element) {
  return Array.from(root.querySelectorAll('*')).find(
    (el) => el.tagName.toLowerCase() === 'lineargradient'
  )
}

function gradientStops(gradient: Element) {
  return Array.from(gradient.querySelectorAll('stop')).map((stop) => ({
    offset: Number(stop.getAttribute('offset')),
    color: stop.getAttribute('stop-color') ?? stop.getAttribute('stopColor'),
    opacity: Number(stop.getAttribute('stop-opacity') ?? stop.getAttribute('stopOpacity')),
  }))
}

describe('TransactionChart balance fill', () => {
  beforeEach(() => {
    chartState.plotArea = { x: 85, y: 15, width: 700, height: 300 }
    chartState.zeroY = 165
  })

  it('anchors the balance area to zero and splits blue/rose at the real zero line', () => {
    const { container } = render(<TransactionChart transactions={mixedTransactions} />)

    const area = container.querySelector('[data-datakey="balance"]')
    expect(area).not.toBeNull()
    expect(area).toHaveAttribute('data-basevalue', '0')
    expect(area).toHaveAttribute('data-fill', 'color:#6366f1')

    const chartData = JSON.parse(
      screen.getByTestId('area-chart').getAttribute('data-points') ?? '[]'
    ) as Array<{ balance: number }>
    expect(chartData.map((point) => point.balance)).toEqual([
      -12000, -316500, 1547950, 2063399,
    ])

    const referenceLineYs = screen
      .getAllByTestId('reference-line')
      .map((el) => el.getAttribute('data-y'))
    expect(referenceLineYs).toContain('0')
    expect(referenceLineYs).toContain('475980')

    expect(screen.getByRole('img', { name: /Grafik zona saldo/ })).toBeInTheDocument()
    expect(screen.getByText('Lihat tabel data grafik')).toBeInTheDocument()

    const gradient = findGradient(area!)
    expect(gradient).toBeTruthy()
    expect(gradient!.getAttribute('gradientUnits')).toBe('userSpaceOnUse')
    expect(Number(gradient!.getAttribute('x1'))).toBe(85)
    expect(Number(gradient!.getAttribute('y1'))).toBe(15)
    expect(Number(gradient!.getAttribute('y2'))).toBe(315)

    const stops = gradientStops(gradient!)
    expect(stops).toEqual([
      { offset: 0, color: '#6366f1', opacity: 0.35 },
      { offset: 0.5, color: '#6366f1', opacity: 0.16 },
      { offset: 0.5, color: '#f43f5e', opacity: 0.16 },
      { offset: 1, color: '#f43f5e', opacity: 0.32 },
    ])
    expect(Math.min(...stops.filter((s) => s.color === '#f43f5e').map((s) => s.opacity)))
      .toBeGreaterThanOrEqual(0.16)
  })

  it.each([
    {
      label: 'positive-only',
      zeroY: 315,
      transactions: positiveTransactions,
      expected: [
        { offset: 0, color: '#6366f1', opacity: 0.35 },
        { offset: 1, color: '#6366f1', opacity: 0.16 },
      ],
    },
    {
      label: 'negative-only',
      zeroY: 15,
      transactions: negativeTransactions,
      expected: [
        { offset: 0, color: '#f43f5e', opacity: 0.16 },
        { offset: 1, color: '#f43f5e', opacity: 0.32 },
      ],
    },
  ])('keeps the fill visible at zero for $label balances', ({ zeroY, transactions, expected }) => {
    chartState.zeroY = zeroY
    const { container } = render(<TransactionChart transactions={transactions} />)

    const area = container.querySelector('[data-datakey="balance"]')
    expect(area).not.toBeNull()

    const gradient = findGradient(area!)
    expect(gradient).toBeTruthy()
    expect(gradientStops(gradient!)).toEqual(expected)
  })

  it.each([
    {
      label: 'missing plot area',
      plotArea: null,
      zeroY: 165,
    },
    {
      label: 'zero-height plot area',
      plotArea: { x: 85, y: 15, width: 700, height: 0 },
      zeroY: 15,
    },
    {
      label: 'missing y scale',
      plotArea: { x: 85, y: 15, width: 700, height: 300 },
      zeroY: undefined,
    },
  ])('keeps a visible fallback fill when chart geometry is unavailable ($label)', ({ plotArea, zeroY }) => {
    chartState.plotArea = plotArea
    chartState.zeroY = zeroY
    const { container } = render(<TransactionChart transactions={mixedTransactions} />)

    const area = container.querySelector('[data-datakey="balance"]')
    expect(area).not.toBeNull()

    const gradient = findGradient(area!)
    expect(gradient).toBeTruthy()
    expect(gradient!.getAttribute('gradientUnits')).toBeNull()
    expect(gradientStops(gradient!)).toEqual([
      { offset: 0, color: '#6366f1', opacity: 0.35 },
      { offset: 1, color: '#6366f1', opacity: 0.16 },
    ])
  })

  it('excludes transfer legs (transfer group + Transfer Antar Akun) from income and expense', () => {
    const transferOut: DashboardCashFlowEntry = {
      ...tx('tr-out', '2026-12-02', 0, 500000),
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Keluar',
      transfer_group_id: 'group-1',
      description: 'Top up GoPay',
    }
    const transferIn: DashboardCashFlowEntry = {
      ...tx('tr-in', '2026-12-02', 500000, 0),
      main_category: 'Transfer Antar Akun',
      sub_category: 'Transfer Masuk',
      transfer_group_id: 'group-1',
      description: 'Top up GoPay',
    }
    const fee: DashboardCashFlowEntry = {
      ...tx('tr-fee', '2026-12-02', 0, 5000),
      main_category: 'Kebutuhan (Needs)',
      sub_category: 'Biaya Transfer',
      transfer_group_id: 'group-1',
    }
    const spend = tx('spend', '2026-12-03', 0, 12000)
    render(<TransactionChart transactions={[transferOut, transferIn, fee, spend]} />)

    const chartData = JSON.parse(
      screen.getByTestId('area-chart').getAttribute('data-points') ?? '[]'
    ) as Array<{ date: string; income: number; expense: number; balance: number }>

    expect(chartData).toEqual([
      { date: '2026-12-02', income: 0, expense: 5000, balance: -5000 },
      { date: '2026-12-03', income: 0, expense: 12000, balance: -17000 },
    ])
  })

  it('leaves flow mode areas and income/expense gradients unchanged', () => {
    const { container } = render(<TransactionChart transactions={mixedTransactions} />)

    fireEvent.click(screen.getByRole('button', { name: /Arus Kas/i }))

    const income = container.querySelector('[data-datakey="income"]')
    const expense = container.querySelector('[data-datakey="expense"]')
    expect(income).toHaveAttribute('data-fill', 'url(#colorIncome)')
    expect(expense).toHaveAttribute('data-fill', 'url(#colorExpense)')
    expect(income).not.toHaveAttribute('data-basevalue')
    expect(expense).not.toHaveAttribute('data-basevalue')
    expect(container.querySelector('[data-datakey="balance"]')).toBeNull()

    const gradientIds = Array.from(container.querySelectorAll('*'))
      .filter((el) => el.tagName.toLowerCase() === 'lineargradient')
      .map((el) => el.getAttribute('id'))
    expect(gradientIds).toEqual(expect.arrayContaining(['colorIncome', 'colorExpense']))
    expect(gradientIds).not.toContain('colorBalance')
  })
})
