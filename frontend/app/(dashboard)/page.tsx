import { Suspense } from 'react'
import { getDashboardCashFlow } from '@/features/cash-flow/actions/cash_flow'
import { getInvestmentOverview } from '@/features/investments/actions/investments'
import { getAccountsWithBalance } from '@/features/accounts/actions/accounts'
import { OverviewCards } from '@/components/dashboard/OverviewCards'
import { DashboardInvestmentCard } from '@/components/dashboard/DashboardInvestmentCard'
import { DashboardCashCard } from '@/components/dashboard/DashboardCashCard'
import { TransactionChartLazy, FinancialInsightsLazy } from '@/components/dashboard/DynamicCharts'
import { DashboardSkeleton } from '@/components/ui/dashboard-skeleton'
import Link from 'next/link'

async function DashboardData({ range }: { range: string }) {
  const [transactions, previousTransactions, investmentRes, cashAccounts] = await Promise.all([
    getDashboardCashFlow({ range }),
    getDashboardCashFlow({ range, previous: true }),
    getInvestmentOverview().catch(() => ({ success: false as const, data: null })),
    getAccountsWithBalance({ type: 'cash', status: 'active' }),
  ])

  const investmentOverview = investmentRes?.success ? investmentRes.data : null

  return (
    <div className="space-y-8">
      <OverviewCards 
        transactions={transactions} 
        previousTransactions={previousTransactions} 
      />
      <section aria-label="Uang Tunai">
        <DashboardCashCard accounts={cashAccounts} />
      </section>
      <section aria-label="Portofolio Investasi">
        <DashboardInvestmentCard overview={investmentOverview} />
      </section>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
        <section aria-label="Grafik Transaksi" className="min-w-0">
          <TransactionChartLazy transactions={transactions} />
        </section>
        <section aria-label="Wawasan Keuangan" className="min-w-0">
          <FinancialInsightsLazy transactions={transactions} />
        </section>
      </div>
    </div>
  )
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>
}) {
  const { range = '1M' } = await searchParams

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-poppins font-bold tracking-tight text-foreground">Dashboard Overview</h1>
        <Link href="/add" className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 bg-indigo-600 text-white hover:bg-indigo-700 h-11 px-4 py-2 shadow-md shadow-indigo-200">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-plus w-4 h-4 mr-2"><path d="M5 12h14" /><path d="M12 5v14" /></svg> Add Transaction
        </Link>
      </header>

      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardData range={range} />
      </Suspense>
    </div>
  )
}
