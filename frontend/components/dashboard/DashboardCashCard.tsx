import Link from 'next/link'
import { Wallet, ArrowRight, Plus } from 'lucide-react'
import type { AccountWithBalance } from '@/features/accounts/types'
import { formatMoney, totalsByCurrency } from '@/features/accounts/money'

interface DashboardCashCardProps {
  /** Cash-type accounts with running balances. */
  accounts?: AccountWithBalance[] | null
}

export function DashboardCashCard({ accounts }: DashboardCashCardProps) {
  const list = accounts ?? []
  // Totals are per currency and exclude custodial / out-of-net-worth cash;
  // IDR and USD are never added together raw.
  const totals = totalsByCurrency(list.filter((account) => account.include_in_net_worth))
  const excludedCount = list.filter((account) => !account.include_in_net_worth).length

  if (list.length === 0) {
    return (
      <div className="relative overflow-hidden rounded-2xl bg-linear-to-br from-emerald-900 via-emerald-800 to-teal-900 p-6 text-white shadow-xl shadow-emerald-950/10 border-emerald-700/30">
        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-xl">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/30 text-emerald-100 border-emerald-400/30">
              <Wallet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Uang Tunai</span>
            </div>
            <h2 className="text-lg font-bold tracking-tight text-white">Pantau Uang Cash Anda</h2>
            <p className="text-sm text-emerald-100/90 leading-relaxed">
              Catat uang tunai yang Anda pegang, di luar saldo bank. Buat akun tunai dan lacak setiap pengeluaran tunai.
            </p>
          </div>
          <Link
            href="/accounts"
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-emerald-900 font-bold text-sm shadow-lg hover:bg-emerald-50 transition-all active:scale-95 shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Catat Uang Cash</span>
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="relative overflow-hidden rounded-2xl bg-linear-to-br from-emerald-900 via-emerald-800 to-teal-900 p-6 text-white shadow-xl shadow-emerald-950/20 border-emerald-700/40">
      <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-200 border-emerald-500/30">
              <Wallet className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-200">Uang Tunai (Cash)</span>
            <span className="text-xs text-emerald-300/70">· {list.length} Akun Tunai</span>
          </div>
          <div className="flex items-baseline gap-x-4 gap-y-1 flex-wrap">
            {totals.length > 0 ? (
              totals.map(([currency, total]) => (
                <span key={currency} className="text-3xl font-extrabold tracking-tight font-poppins">
                  {formatMoney(total, currency)}
                </span>
              ))
            ) : (
              <span className="text-lg font-bold tracking-tight">Di luar net worth</span>
            )}
          </div>
          <p className="text-xs text-emerald-100/80">
            Total saldo tunai per mata uang, di luar rekening bank
            {excludedCount > 0 && ` · tidak termasuk ${excludedCount} akun titipan/di luar net worth`}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div className="flex items-center gap-2 flex-wrap max-w-sm">
            {list.slice(0, 3).map((account) => (
              <div key={account.id} className="px-2.5 py-1 rounded-lg bg-white/5 border-white/10 text-xs backdrop-blur-sm">
                <span className="font-bold text-emerald-100">{account.display_name}</span>
                <span className="ml-1.5 text-emerald-200/70">
                  {formatMoney(Number(account.current_balance), account.currency)}
                </span>
              </div>
            ))}
          </div>
          <Link
            href="/accounts"
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-sm shadow-md shadow-emerald-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] shrink-0"
          >
            <span>Kelola Akun Tunai</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  )
}
