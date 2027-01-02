'use client'

import { useState, useMemo, useSyncExternalStore } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, usePlotArea, useYAxisScale, type RechartsFill, type RechartsFillDefinitionProps } from "recharts"
import { TrendingUp, ShieldCheck, Activity } from "lucide-react"
import { useRouter, useSearchParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { DashboardCashFlowEntry } from "@/lib/repositories/types"
import { cn } from '@/lib/utils'
import Link from 'next/link'
import { formatCurrency } from '@/lib/utils/transaction'
import { isFundTransfer, summarizeEntries } from '@/lib/utils/dashboard-summary'
import { ChartDataTable, type ChartDataRow } from '@/components/charts/ChartDataTable'

const BALANCE_POSITIVE = '#6366f1'
const BALANCE_NEGATIVE = '#f43f5e'

// Painted in chart pixels so the sign split lands on the real y=0 axis line
// instead of the Area's data bounding box, which faded the fill out near zero.
function BalanceFill({ id }: RechartsFillDefinitionProps) {
  const yScale = useYAxisScale()
  const plotArea = usePlotArea()
  const zeroY = yScale?.(0)

  if (!plotArea || plotArea.height <= 0 || typeof zeroY !== 'number' || !Number.isFinite(zeroY)) {
    return (
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={BALANCE_POSITIVE} stopOpacity={0.35} />
        <stop offset="1" stopColor={BALANCE_POSITIVE} stopOpacity={0.16} />
      </linearGradient>
    )
  }

  const top = plotArea.y
  const bottom = plotArea.y + plotArea.height
  const zeroOffset = Math.min(1, Math.max(0, (zeroY - top) / plotArea.height))

  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={plotArea.x} y1={top} x2={plotArea.x} y2={bottom}>
      {zeroOffset > 0 && (
        <>
          <stop offset={0} stopColor={BALANCE_POSITIVE} stopOpacity={0.35} />
          <stop offset={zeroOffset} stopColor={BALANCE_POSITIVE} stopOpacity={0.16} />
        </>
      )}
      {zeroOffset < 1 && (
        <>
          <stop offset={zeroOffset} stopColor={BALANCE_NEGATIVE} stopOpacity={0.16} />
          <stop offset={1} stopColor={BALANCE_NEGATIVE} stopOpacity={0.32} />
        </>
      )}
    </linearGradient>
  )
}

const balanceFill: RechartsFill = { color: BALANCE_POSITIVE, definition: BalanceFill }

export function TransactionChart({ transactions }: { transactions: DashboardCashFlowEntry[] }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [chartView, setChartView] = useState<'balance' | 'flow'>('balance')

  // false during SSR/hydration, true on the client afterwards
  const isMounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  )

  const [range, setRange] = useQueryState('range', {
    defaultValue: '1M',
    shallow: false,
  })

  const handleRangeChange = (newRange: string) => {
    setRange(newRange)
  }

  const summary = useMemo(() => summarizeEntries(transactions), [transactions])
  const targetSurplus = useMemo(() => Math.round(summary.realIncome * 0.20), [summary.realIncome])

  const chartData = useMemo(() => {
    const chartDataMap = transactions.reduce((acc, tx) => {
      // Transfer legs are internal movement; keep the chart on real cash flow
      // like summarizeEntries does.
      if (isFundTransfer(tx)) return acc
      const dateKey = tx.date.split('T')[0]
      if (!acc[dateKey]) acc[dateKey] = { date: dateKey, income: 0, expense: 0 }
      acc[dateKey].income += Number(tx.income || 0)
      acc[dateKey].expense += Number(tx.expense || 0)
      return acc
    }, {} as Record<string, { date: string; income: number; expense: number }>)

    const sorted = (Object.values(chartDataMap) as Array<{ date: string; income: number; expense: number }>)
      .sort((a, b) => a.date.localeCompare(b.date))

    const result: Array<{ date: string; income: number; expense: number; balance: number }> = []
    let currentBalance = 0
    for (const item of sorted) {
      currentBalance += (item.income - item.expense)
      result.push({
        ...item,
        balance: currentBalance,
      })
    }
    return result
  }, [transactions])

  // Screen-reader summary and table rows come from the same series the chart draws.
  const chartSummary = useMemo(() => {
    if (chartData.length === 0) return ''
    const first = chartData[0]
    const last = chartData[chartData.length - 1]
    if (chartView === 'balance') {
      return `Grafik zona saldo untuk ${chartData.length} periode, dari ${formatCurrency(first.balance)} pada ${first.date} menjadi ${formatCurrency(last.balance)} pada ${last.date}.`
    }
    const totalIncome = chartData.reduce((sum, point) => sum + point.income, 0)
    const totalExpense = chartData.reduce((sum, point) => sum + point.expense, 0)
    return `Grafik arus kas untuk ${chartData.length} periode, total pemasukan ${formatCurrency(totalIncome)} dan total pengeluaran ${formatCurrency(totalExpense)}.`
  }, [chartData, chartView])

  const chartDataRows = useMemo<ChartDataRow[]>(() => {
    if (chartView === 'balance') {
      return chartData.map((point) => ({
        period: point.date,
        value: formatCurrency(point.balance),
        unit: 'IDR',
      }))
    }
    return chartData.flatMap((point) => [
      { period: point.date, value: formatCurrency(point.income), unit: 'IDR (pemasukan)' },
      { period: point.date, value: formatCurrency(point.expense), unit: 'IDR (pengeluaran)' },
    ])
  }, [chartData, chartView])

  const handleChartClick = (data: unknown) => {
    const chartData = data as { activePayload?: { payload: { date: string } }[] } | null | undefined
    if (chartData && chartData.activePayload && chartData.activePayload.length > 0) {
      const params = new URLSearchParams(searchParams.toString())
      params.set('date', chartData.activePayload[0].payload.date)
      router.push(`/transactions?${params.toString()}`)
    }
  }

  return (
    <Card className="shadow-sm border-border rounded-xl bg-card">
      <CardHeader className="border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 pt-4 px-6">
        <div className="flex items-center gap-3 flex-wrap">
          <CardTitle as="h2" className="text-sm font-bold text-foreground">Financial Overview</CardTitle>
          <div className="flex items-center bg-muted p-0.5 rounded-lg border border-border text-xs">
            <button
              onClick={() => setChartView('balance')}
              className={cn(
                "min-h-11 lg:min-h-0 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all flex items-center gap-1",
                chartView === 'balance' ? "bg-card shadow-sm text-indigo-700 dark:text-indigo-300" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <ShieldCheck className="w-3 h-3 text-emerald-500" />
              Zona Saldo
            </button>
            <button
              onClick={() => setChartView('flow')}
              className={cn(
                "min-h-11 lg:min-h-0 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all flex items-center gap-1",
                chartView === 'flow' ? "bg-card shadow-sm text-indigo-700 dark:text-indigo-300" : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Activity className="w-3 h-3 text-indigo-500" />
              Arus Kas
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-muted p-1 rounded-lg border border-border justify-end">
          {['TODAY', '1W', 'MTD', '1M', '3M', 'YTD', '1Y'].map(r => (
            <button 
              key={r} 
              onClick={() => handleRangeChange(r)}
              className={cn("min-h-11 min-w-11 lg:min-h-0 lg:min-w-0 px-2 py-1 rounded-md text-[10px] font-bold transition-all", range === r ? 'bg-card shadow-sm text-indigo-700 dark:text-indigo-300' : 'text-muted-foreground hover:text-foreground')}
            >
              {r}
            </button>
          ))}
        </div>
      </CardHeader>

      {/* Safety zone indicator pill */}
      {chartView === 'balance' && chartData.length > 0 && (
        <div className="px-6 pt-3 flex items-center justify-between text-[11px] text-muted-foreground border-b border-border pb-2">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
              <span className="w-2.5 h-0.5 bg-emerald-500 rounded inline-block" />
              Garis Hijau: Target Aman ({targetSurplus > 0 ? formatCurrency(targetSurplus) : '20%'})
            </span>
            <span className="flex items-center gap-1 text-rose-700 dark:text-rose-400 font-medium">
              <span className="w-2.5 h-0.5 bg-rose-500 rounded inline-block" />
              Garis Merah: Batas Impas / Defisit (Rp 0)
            </span>
          </div>
          <span className="text-[10px] text-muted-foreground hidden md:inline">Klik titik grafik untuk filter transaksi</span>
        </div>
      )}

      <CardContent className="pt-4 px-2">
        {isMounted && chartData.length > 0 ? (
          <figure aria-labelledby="transaction-chart-title" className="m-0">
            <p id="transaction-chart-title" className="sr-only">
              {chartSummary}
            </p>
            <div className="h-80" role="img" aria-label={chartSummary}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
            <AreaChart data={chartData} margin={{ top: 15, right: 25, left: 15, bottom: 0 }} onClick={handleChartClick} style={{ cursor: 'pointer' }}>
              <defs>
                <linearGradient id="colorIncome" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                </linearGradient>
                <linearGradient id="colorExpense" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.3}/>
                  <stop offset="95%" stopColor="#f43f5e" stopOpacity={0}/>
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{fontSize: 12, fill: 'var(--muted-foreground)'}} dy={10} />
              <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fill: 'var(--muted-foreground)'}} width={85} tickFormatter={(val) => formatCurrency(val).replace(",00", "")} />
              <Tooltip 
                contentStyle={{ borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--popover)', color: 'var(--popover-foreground)', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                labelStyle={{ color: 'var(--popover-foreground)' }}
                itemStyle={{ color: 'var(--popover-foreground)' }}
                formatter={(value: unknown, name?: unknown) => {
                  if (value === undefined || value === null) return ''
                  const label = name === 'balance' ? 'Saldo Berjalan' : name === 'income' ? 'Pemasukan' : 'Pengeluaran'
                  return [formatCurrency(Number(value)), label]
                }}
              />

              {chartView === 'balance' ? (
                <>
                  {targetSurplus > 0 && (
                    <ReferenceLine 
                      y={targetSurplus} 
                      stroke="#10b981" 
                      strokeDasharray="4 4" 
                      strokeWidth={1.5}
                    />
                  )}
                  <ReferenceLine 
                    y={0} 
                    stroke="#f43f5e" 
                    strokeDasharray="4 4" 
                    strokeWidth={1.5}
                  />
                  <Area 
                    type="monotone" 
                    dataKey="balance" 
                    name="balance" 
                    baseValue={0}
                    stroke="#6366f1" 
                    strokeWidth={2.5} 
                    fillOpacity={1} 
                    fill={balanceFill} 
                  />
                </>
              ) : (
                <>
                  <Area type="monotone" dataKey="income" name="income" stroke="#10b981" strokeWidth={2} fillOpacity={1} fill="url(#colorIncome)" />
                  <Area type="monotone" dataKey="expense" name="expense" stroke="#f43f5e" strokeWidth={2} fillOpacity={1} fill="url(#colorExpense)" />
                </>
              )}
            </AreaChart>
          </ResponsiveContainer>
            </div>
            <ChartDataTable caption="Data grafik arus kas per tanggal" rows={chartDataRows} />
          </figure>
        ) : (
          <div className="h-80 flex flex-col items-center justify-center text-muted-foreground p-8 text-center space-y-4">
            <div className="bg-muted p-4 rounded-full">
              <TrendingUp className="w-8 h-8 text-muted-foreground" />
            </div>
            <div>
              <p className="font-bold text-muted-foreground">No financial data yet</p>
              <p className="text-sm max-w-60 mt-1">Start by adding a manual transaction or scanning a receipt.</p>
            </div>
            <Link href="/add" className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-indigo-200 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 h-11 px-4">
              Add Transaction
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
