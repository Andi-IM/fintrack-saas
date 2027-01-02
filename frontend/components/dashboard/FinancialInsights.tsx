'use client'

import { useState, useMemo } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { 
  Sparkles, 
  TrendingUp, 
  
  AlertTriangle, 
  CheckCircle2, 
  PiggyBank,
  Wallet,
  ShieldAlert,
  Info
} from "lucide-react"
import { DashboardCashFlowEntry } from "@/lib/repositories/types"
import { formatCurrency } from "@/lib/utils/transaction"
import { isFundTransfer, summarizeEntries, emergencyFundRange } from "@/lib/utils/dashboard-summary"
import { cn } from "@/lib/utils"
import { logError } from "@/lib/logging/log-error"

function formatMonthName(monthStr: string) {
  if (!monthStr) return ''
  const [year, month] = monthStr.split('-')
  const monthsIndo = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ]
  const mIndex = parseInt(month, 10) - 1
  return `${monthsIndo[mIndex]} ${year}`
}

export function FinancialInsights({ transactions }: { transactions: DashboardCashFlowEntry[] }) {
  const [activeTab, setActiveTab] = useState<'summary' | 'leak' | 'recommendations'>('summary')
  // Load checklist state from localStorage (component is client-only via ssr:false)
  const [completedRecommendations, setCompletedRecommendations] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {}
    try {
      const saved = localStorage.getItem('fintrack_advisor_checklist')
      return saved ? JSON.parse(saved) : {}
    } catch (e) {
      logError('advisor_checklist_parse', e)
      return {}
    }
  })

  const toggleRecommendation = (id: string) => {
    const updated = {
      ...completedRecommendations,
      [id]: !completedRecommendations[id]
    }
    setCompletedRecommendations(updated)
    localStorage.setItem('fintrack_advisor_checklist', JSON.stringify(updated))
  }

  // Transfer legs are internal movement and never income or expense.
  const realTransactions = useMemo(() => transactions.filter(t => !isFundTransfer(t)), [transactions])

  // Monthly summary aggregation
  const monthlyData = useMemo(() => {
    const months: Record<string, { income: number; expense: number; net: number }> = {}
    realTransactions.forEach(t => {
      const month = t.date.substring(0, 7) // YYYY-MM
      if (!months[month]) {
        months[month] = { income: 0, expense: 0, net: 0 }
      }
      months[month].income += Number(t.income || 0)
      months[month].expense += Number(t.expense || 0)
      months[month].net = months[month].income - months[month].expense
    })
    return months
  }, [realTransactions])

  // Key monthly stats
  const { peakMonth, peakNet, worstMonth, worstNet, deficitMonths } = useMemo(() => {
    let peakM = ''
    let peakN = -Infinity
    let worstM = ''
    let worstN = Infinity
    const deficits: { month: string; income: number; expense: number; net: number }[] = []

    Object.entries(monthlyData).forEach(([month, data]) => {
      if (data.net > peakN) {
        peakN = data.net
        peakM = month
      }
      if (data.net < worstN) {
        worstN = data.net
        worstM = month
      }
      if (data.net < 0) {
        deficits.push({ month, ...data })
      }
    })

    // Sort deficits by net ascending (worst first, i.e., most negative net first)
    deficits.sort((a, b) => a.net - b.net)

    return { 
      peakMonth: peakM, 
      peakNet: peakN === -Infinity ? 0 : peakN,
      worstMonth: worstM, 
      worstNet: worstN === Infinity ? 0 : worstN,
      deficitMonths: deficits 
    }
  }, [monthlyData])

  // Top 5 Expenses
  const topExpenses = useMemo(() => {
    return [...realTransactions]
      .filter(t => Number(t.expense || 0) > 0)
      .sort((a, b) => Number(b.expense || 0) - Number(a.expense || 0))
      .slice(0, 5)
  }, [realTransactions])

  // Needs Category Ratio
  const needsStats = useMemo(() => {
    const totalExp = realTransactions.reduce((acc, t) => acc + Number(t.expense || 0), 0)
    const needsExp = realTransactions
      .filter(t => t.main_category === 'Needs' || t.main_category === 'Kebutuhan (Needs)')
      .reduce((acc, t) => acc + Number(t.expense || 0), 0)
    return {
      ratio: totalExp > 0 ? (needsExp / totalExp) * 100 : 0,
      totalExp,
      needsExp
    }
  }, [realTransactions])

  // Receipts change collected
  const changeStats = useMemo(() => {
    const changeTx = realTransactions.filter(t => 
      t.description?.toLowerCase().includes('kembalian') && Number(t.income || 0) > 0
    )
    const total = changeTx.reduce((acc, t) => acc + Number(t.income || 0), 0)
    return {
      count: changeTx.length,
      total
    }
  }, [realTransactions])

  const emergencyFund = useMemo(() => {
    const { avgMonthlyRealExpense } = summarizeEntries(transactions)
    return { avg: avgMonthlyRealExpense, ...emergencyFundRange(avgMonthlyRealExpense) }
  }, [transactions])

  return (
    <Card className="shadow-md border-slate-200 rounded-xl bg-card overflow-hidden mt-6">
      {/* Header */}
      <CardHeader className="bg-linear-to-r from-indigo-50/80 via-indigo-50/30 to-white dark:from-indigo-950/40 dark:via-indigo-950/20 dark:to-card border-b border-slate-100 py-5 px-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-600 rounded-lg text-white shadow-sm shadow-indigo-200">
              <Sparkles className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <CardTitle as="h2" className="text-base font-bold text-foreground">AI Financial Insights & Recommendations</CardTitle>
              <CardDescription className="text-xs text-muted-foreground font-medium mt-0.5">
                Analisis keuangan mendalam dan panduan taktis dari konsultan finansial Anda
              </CardDescription>
            </div>
          </div>
          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
            📊 Data Terupdate
          </span>
        </div>

        {/* Tab Buttons */}
        <div className="flex flex-wrap gap-1.5 mt-5 bg-slate-100/80 dark:bg-muted/80 p-1 rounded-lg border border-slate-200/60 max-w-md">
          <button 
            onClick={() => setActiveTab('summary')}
            className={cn(
              "flex-1 min-h-11 py-1.5 px-3 rounded-md text-[11px] font-bold transition-all flex items-center justify-center gap-1.5",
              activeTab === 'summary' 
                ? 'bg-card text-indigo-700 dark:text-indigo-300 shadow-sm' 
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            Ringkasan Analisis
          </button>
          <button 
            onClick={() => setActiveTab('leak')}
            className={cn(
              "flex-1 min-h-11 py-1.5 px-3 rounded-md text-[11px] font-bold transition-all flex items-center justify-center gap-1.5",
              activeTab === 'leak' 
                ? 'bg-card text-indigo-700 dark:text-indigo-300 shadow-sm' 
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Wallet className="w-3.5 h-3.5" />
            Kebocoran Kas
          </button>
          <button 
            onClick={() => setActiveTab('recommendations')}
            className={cn(
              "flex-1 min-h-11 py-1.5 px-3 rounded-md text-[11px] font-bold transition-all flex items-center justify-center gap-1.5",
              activeTab === 'recommendations' 
                ? 'bg-card text-indigo-700 dark:text-indigo-300 shadow-sm' 
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Rekomendasi Aksi
          </button>
        </div>
      </CardHeader>

      <CardContent className="p-6">
        {/* Tab 1: Ringkasan Analisis */}
        {activeTab === 'summary' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Volatility Indicator Card */}
              <div className="p-4 rounded-xl border border-slate-100 bg-slate-50/50 dark:bg-muted/50 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-300 font-bold text-xs uppercase tracking-wider mb-2">
                    <TrendingUp className="w-4 h-4" /> Volatilitas Bulanan
                  </div>
                  <p className="text-foreground text-xs leading-relaxed font-semibold">
                    ⚠️ Pendapatan Anda naik-turun.
                  </p>
                  <p className="text-muted-foreground text-xs leading-relaxed mt-1" data-testid="actionable-insight">
                    👉 Saran: Simpan {formatCurrency(emergencyFund.min)} – {formatCurrency(emergencyFund.max)} sebagai dana darurat
                    (6–12 bulan × pengeluaran rata-rata {formatCurrency(Math.round(emergencyFund.avg))}).
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-slate-200/60 flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Puncak Surplus ({formatMonthName(peakMonth)})</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">+{formatCurrency(peakNet)}</span>
                </div>
              </div>

              {/* Deficit Alert Card */}
              <div className="p-4 rounded-xl border border-rose-100 dark:border-rose-900/40 bg-rose-50/30 dark:bg-rose-950/20 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-bold text-xs uppercase tracking-wider mb-2">
                    <AlertTriangle className="w-4 h-4" /> Risiko Defisit
                  </div>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    Pengeluaran cenderung tidak elastis (sulit ditekan) saat pendapatan anjlok. Anda mengalami defisit di beberapa bulan paceklik.
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-rose-100 flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Defisit Terparah ({formatMonthName(worstMonth)})</span>
                  <span className="font-bold text-rose-700 dark:text-rose-400">{formatCurrency(worstNet)}</span>
                </div>
              </div>
            </div>

            {/* Deficit Months List */}
            {deficitMonths.length > 0 && (
              <div className="border border-slate-100 rounded-xl p-4 bg-card">
                <h3 className="text-xs font-bold text-foreground uppercase tracking-wider mb-3 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-500" /> Riwayat Bulan Defisit
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                  {deficitMonths.slice(0, 3).map((item, idx) => (
                    <div key={idx} className="p-3 rounded-lg border border-slate-100 bg-slate-50/30 dark:bg-muted/30 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-bold text-foreground">{formatMonthName(item.month)}</p>
                        <p className="text-[10px] text-muted-foreground">Pendapatan: {formatCurrency(item.income)}</p>
                      </div>
                      <span className="font-bold text-rose-700 dark:text-rose-400">{formatCurrency(item.net)}</span>
                    </div>
                  ))}
                  {deficitMonths.length > 3 && (
                    <div className="p-3 rounded-lg border border-dashed border-slate-200 bg-slate-50/10 dark:bg-muted/10 flex items-center justify-center text-xs text-muted-foreground font-semibold italic">
                      + {deficitMonths.length - 3} bulan defisit lainnya
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Kebocoran Kas */}
        {activeTab === 'leak' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Change/Kembalian Indicator */}
              <div className="p-4 rounded-xl border border-emerald-100 bg-emerald-50/20 flex items-center gap-4">
                <div className="p-3 bg-emerald-100 rounded-xl text-emerald-700 shrink-0">
                  <PiggyBank className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">Kembalian Resit Diselamatkan</p>
                  <p className="text-xl font-bold text-foreground mt-0.5">{formatCurrency(changeStats.total)}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Anda berhasil mencatat <span className="font-bold text-emerald-700">{changeStats.count} kali</span> kembalian belanja mikro. Ini mencegah kebocoran uang kecil!
                  </p>
                </div>
              </div>

              {/* Needs Ratio Chart/Visual */}
              <div className="p-4 rounded-xl border border-slate-100 bg-slate-50/50 dark:bg-muted/50 flex flex-col justify-between">
                <div>
                  <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Rasio Kategori Kebutuhan</p>
                  <div className="flex items-baseline gap-2 mt-1">
                    <p className="text-xl font-bold text-foreground">{needsStats.ratio.toFixed(1)}%</p>
                    <span className="text-[10px] text-amber-600 font-bold bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100">⚠️ Terlalu Tinggi</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                    Pengeluaran terlabel &quot;Needs&quot; mendominasi. Kemungkinan besar banyak tarik tunai ATM yang sebenarnya digunakan untuk keinginan (*wants*).
                  </p>
                </div>
                {/* Progress bar */}
                <div className="w-full bg-slate-200 rounded-full h-1.5 mt-3">
                  <div 
                    className="bg-indigo-600 h-1.5 rounded-full" 
                    style={{ width: `${Math.min(needsStats.ratio, 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Top 5 Expenses List */}
            <div className="border border-slate-100 rounded-xl p-4 bg-card">
              <h3 className="text-xs font-bold text-foreground uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <Info className="w-4 h-4 text-indigo-500" /> 5 Transaksi Pengeluaran Terbesar
              </h3>
              <div className="divide-y divide-slate-100">
                {topExpenses.map((t, idx) => (
                  <div key={t.id || idx} className="py-2.5 flex items-center justify-between text-xs first:pt-0 last:pb-0">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-slate-100 dark:bg-muted text-muted-foreground font-bold flex items-center justify-center text-[10px]">
                        {idx + 1}
                      </span>
                      <div>
                        <p className="font-semibold text-foreground line-clamp-1">{t.description || 'Pengeluaran tanpa deskripsi'}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {new Date(t.date).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })} • {t.payment_method || 'Tunai'}
                        </p>
                      </div>
                    </div>
                    <span className="font-bold text-rose-700 dark:text-rose-400">-{formatCurrency(Number(t.expense))}</span>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-muted-foreground italic mt-3 bg-slate-50 dark:bg-muted p-2 rounded-lg leading-relaxed">
                *Tarik Tunai besar tanpa rincian sering menjadi &quot;Cash Leak&quot;. Disarankan mencatat kembali subkategori penggunaan dana setelah ditarik.
              </p>
            </div>
          </div>
        )}

        {/* Tab 3: Rekomendasi Aksi */}
        {activeTab === 'recommendations' && (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground font-semibold mb-2">
              Beri tanda centang pada rekomendasi yang telah atau sedang Anda lakukan:
            </p>

            {/* Checklist items */}
            {[
              {
                id: 'emergency_fund',
                title: 'Bangun Dana Darurat (Emergency Fund)',
                badge: 'Prioritas Utama',
                badgeColor: 'bg-rose-50 text-rose-700 border-rose-100',
                desc: 'Target minimal Rp 3.000.000 (sekitar 6x pengeluaran bulanan rata-rata Rp 500rb). Simpan di rekening terpisah (seperti Kantong Bank Jago atau SeaBank) agar tidak tercampur.'
              },
              {
                id: 'audit_needs',
                title: 'Audit Klasifikasi Kategori "Needs"',
                badge: 'Evaluasi Anggaran',
                badgeColor: 'bg-amber-50 text-amber-700 border-amber-100',
                desc: `Rasio Kebutuhan Anda saat ini mencapai ${needsStats.ratio.toFixed(1)}%. Lakukan pemisahan ketat antara Kebutuhan Pokok (Needs - 50%), Keinginan (Wants - 30%), dan Tabungan langsung di awal bulan (20%).`
              },
              {
                id: 'salary_yourself',
                title: 'Implementasi Strategi "Gaji Diri Sendiri"',
                badge: 'Manajemen Volatilitas',
                badgeColor: 'bg-indigo-50 text-indigo-700 border-indigo-100',
                desc: `Untuk mengatasi fluktuasi pendapatan bulanan (Puncak: ${formatMonthName(peakMonth)}, Paceklik: ${formatMonthName(worstMonth)}), simpan surplus di bulan puncak dan cairkan gaji tetap bulanan sebesar Rp 500.000 ke rekening operasional.`
              },
              {
                id: 'reduce_cash_leaks',
                title: 'Kurangi Transaksi Tunai Tanpa Rincian',
                badge: 'Efisiensi Pencatatan',
                badgeColor: 'bg-emerald-50 text-emerald-700 border-emerald-100',
                desc: 'Tarik tunai ATM besar harus didetailkan kembali transaksinya di FinTrack. Prioritaskan pembayaran nontunai (QRIS/E-Wallet/Transfer) agar tercatat otomatis oleh sistem.'
              }
            ].map((rec) => {
              const isDone = !!completedRecommendations[rec.id]
              const descriptionId = `recommendation-detail-${rec.id}`
              return (
                <button
                  key={rec.id}
                  type="button"
                  onClick={() => toggleRecommendation(rec.id)}
                  aria-expanded={!isDone}
                  aria-controls={descriptionId}
                  className={cn(
                    "w-full text-left p-4 rounded-xl border transition-all cursor-pointer flex gap-3.5 select-none min-h-11",
                    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    isDone
                      ? 'border-primary/20 bg-muted/30 shadow-sm opacity-75'
                      : 'border-border bg-card hover:border-primary/40 hover:shadow-sm'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 size-4.5 shrink-0 rounded border flex items-center justify-center",
                      isDone ? 'border-primary bg-primary text-primary-foreground' : 'border-input'
                    )}
                  >
                    {isDone ? <CheckCircle2 className="size-3" aria-hidden="true" /> : null}
                  </span>
                  <span className="space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={cn(
                        "text-xs font-bold transition-all",
                        isDone ? 'text-muted-foreground line-through' : 'text-foreground'
                      )}>
                        {rec.title}
                      </span>
                      <span className={cn("inline-flex px-2 py-0.5 rounded text-[9px] font-bold border shrink-0", rec.badgeColor)}>
                        {rec.badge}
                      </span>
                    </span>
                    <span
                      id={descriptionId}
                      hidden={isDone}
                      className="block text-[11px] text-muted-foreground leading-relaxed"
                    >
                      {rec.desc}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
