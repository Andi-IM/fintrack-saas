import { cache, Suspense } from 'react'
import { getDashboardCashFlow } from '@/features/cash-flow/actions/cash_flow'
import { getInvestmentOverview } from '@/features/investments/actions/investments'
import { getAccountsWithBalance } from '@/features/accounts/actions/accounts'
import { OverviewCards } from '@/components/dashboard/OverviewCards'
import { DashboardInvestmentCard } from '@/components/dashboard/DashboardInvestmentCard'
import { DashboardCashCard } from '@/components/dashboard/DashboardCashCard'
import { TransactionChartLazy, FinancialInsightsLazy } from '@/components/dashboard/DynamicCharts'
import { Skeleton } from '@/components/ui/skeleton'
import Link from 'next/link'

// Request-scoped memoization: sections share one query per argument set, and
// each section streams as soon as its own data resolves.
const loadTransactions = cache((range: string) => getDashboardCashFlow({ range }))
const loadPreviousTransactions = cache((range: string) => getDashboardCashFlow({ range, previous: true }))
const loadCashAccounts = cache(() => getAccountsWithBalance({ type: 'cash', status: 'active' }))
const loadInvestmentOverview = cache(() =>
  getInvestmentOverview().catch(() => ({ success: false as const, data: null }))
)

async function OverviewSection({ range }: { range: string }) {
  const [transactions, previousTransactions] = await Promise.all([
    loadTransactions(range),
    loadPreviousTransactions(range),
  ])
  return <OverviewCards transactions={transactions} previousTransactions={previousTransactions} />
}

async function CashSection() {
  const cashAccounts = await loadCashAccounts()
  return (
    <section aria-label="Uang Tunai">
      <DashboardCashCard accounts={cashAccounts} />
    </section>
  )
}

async function InvestmentSection() {
  const investmentRes = await loadInvestmentOverview()
  const investmentOverview = investmentRes?.success ? investmentRes.data : null
  return (
    <section aria-label="Portofolio Investasi">
      <DashboardInvestmentCard overview={investmentOverview} />
    </section>
  )
}

async function ChartsSection({ range }: { range: string }) {
  const transactions = await loadTransactions(range)
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
      <section aria-label="Grafik Transaksi" className="min-w-0">
        <TransactionChartLazy transactions={transactions} />
      </section>
      <section aria-label="Wawasan Keuangan" className="min-w-0">
        <FinancialInsightsLazy transactions={transactions} />
      </section>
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

      <div className="space-y-8">
        <Suspense
          fallback={
            <div className="space-y-4">
              <Skeleton className="h-11 w-full rounded-xl" />
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                {[1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-40 w-full rounded-xl" />
                ))}
              </div>
            </div>
          }
        >
          <OverviewSection range={range} />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-40 w-full rounded-xl" />}>
          <CashSection />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-40 w-full rounded-xl" />}>
          <InvestmentSection />
        </Suspense>
        <Suspense
          fallback={
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
              <Skeleton className="h-[400px] w-full rounded-xl" />
              <Skeleton className="h-[400px] w-full rounded-xl" />
            </div>
          }
        >
          <ChartsSection range={range} />
        </Suspense>
      </div>
    </div>
  )
}
