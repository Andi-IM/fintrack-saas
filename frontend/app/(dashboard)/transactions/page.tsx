import { getCashFlow } from '@/features/cash-flow/actions/cash_flow'
import { CashFlowList } from '@/features/cash-flow/components/CashFlowList'
import { getWalletImportLinksForCashFlows } from '@/features/wallet-import/actions/wallet-import'
import Link from 'next/link'
import { Plus } from 'lucide-react'

/** Matches the maximum number of ids accepted by linkIdsSchema per lookup. */
const LINK_LOOKUP_BATCH_SIZE = 500

async function fetchImportLinks(ids: string[]): Promise<Record<string, string>> {
  const importLinks: Record<string, string> = {}
  for (let start = 0; start < ids.length; start += LINK_LOOKUP_BATCH_SIZE) {
    const response = await getWalletImportLinksForCashFlows(
      ids.slice(start, start + LINK_LOOKUP_BATCH_SIZE)
    )
    if (response.success && response.data) {
      Object.assign(importLinks, response.data)
    }
  }
  return importLinks
}

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ 
    date?: string, 
    range?: string,
    search?: string,
    category?: string,
    payment?: string,
    source?: string,
    page?: string,
    pageSize?: string
  }>
}) {
  const { date, range = 'ALL', search, category, payment, source, page = '1', pageSize = '15' } = await searchParams
  const result = await getCashFlow({ 
    range, 
    date,
    search,
    category,
    payment_method: payment,
    source,
    page: parseInt(page, 10) || 1,
    limit: parseInt(pageSize, 10) || 15
  })
  const importLinks = result.data.length > 0
    ? await fetchImportLinks(result.data.map((row) => row.id))
    : {}

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-poppins font-bold tracking-tight text-foreground">Arus Kas</h1>
          <p className="text-sm text-muted-foreground">Kelola dan lihat riwayat arus kas Anda</p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/add"
            className="inline-flex items-center justify-center rounded-md text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring bg-indigo-600 text-white hover:bg-indigo-700 h-11 px-4 py-2 shadow-md shadow-indigo-200"
          >
            <Plus className="w-4 h-4 mr-2" /> Tambah Arus Kas
          </Link>
        </div>
      </div>

      <CashFlowList 
        transactions={result.data} 
        totalItems={result.count}
        timeRange={range} 
        importLinks={importLinks}
      />
    </div>
  )
}