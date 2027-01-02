'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Coins, Eye, Loader2 } from 'lucide-react'
import type {
  ListUnitLedgerResult,
  UnitAccountBalance,
  UnitLedgerEntryItem,
} from '@/features/wallet-import/types'
import { listUnitLedger } from '@/features/wallet-import/actions/wallet-import'
import { WalletEvidenceDialog, type EvidenceTarget } from './WalletEvidenceDialog'
import { formatCoinAmount, formatDateOnly, formatOccurredAt } from './import-helpers'

export interface CoinAccountSectionProps {
  unitAccounts: UnitAccountBalance[]
}

export function CoinAccountSection({ unitAccounts }: CoinAccountSectionProps) {
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    unitAccounts[0]?.id ?? null
  )
  const [entries, setEntries] = useState<UnitLedgerEntryItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadedAccountId, setLoadedAccountId] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [evidenceTarget, setEvidenceTarget] = useState<EvidenceTarget>(null)

  const activeAccountId = unitAccounts.some((account) => account.id === selectedAccountId)
    ? selectedAccountId
    : unitAccounts[0]?.id ?? null
  const loading = activeAccountId !== null && loadedAccountId !== activeAccountId

  useEffect(() => {
    if (!activeAccountId) return
    let cancelled = false
    void listUnitLedger({ unitAccountId: activeAccountId })
      .then((response) => {
        if (cancelled) return
        setLoadedAccountId(activeAccountId)
        if (!response.success) {
          setError(response.error || 'Gagal memuat riwayat GoPay Coins.')
          return
        }
        const data: ListUnitLedgerResult | undefined = response.data
        setError(null)
        setEntries(data?.items ?? [])
        setNextCursor(data?.nextCursor ?? null)
      })
      .catch(() => {
        if (cancelled) return
        setLoadedAccountId(activeAccountId)
        setError('Terjadi kesalahan saat memuat riwayat GoPay Coins.')
      })
    return () => {
      cancelled = true
    }
  }, [activeAccountId])

  const loadMore = async () => {
    if (!activeAccountId || !nextCursor || loadingMore) return
    setLoadingMore(true)
    setError(null)
    try {
      const response = await listUnitLedger({ unitAccountId: activeAccountId, cursor: nextCursor })
      if (!response.success) {
        setError(response.error || 'Gagal memuat riwayat GoPay Coins berikutnya.')
        return
      }
      const more = response.data?.items ?? []
      setEntries((previous) => {
        const known = new Set(previous.map((entry) => entry.id))
        return [...previous, ...more.filter((entry) => !known.has(entry.id))]
      })
      setNextCursor(response.data?.nextCursor ?? null)
    } catch {
      setError('Terjadi kesalahan saat memuat riwayat GoPay Coins berikutnya.')
    } finally {
      setLoadingMore(false)
    }
  }

  const selectedAccount = unitAccounts.find((account) => account.id === activeAccountId) ?? null

  return (
    <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
      <CardHeader className="border-b border-slate-100 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle as="h2" className="flex items-center gap-2 text-base font-bold text-foreground">
              <Coins className="h-4 w-4 text-amber-600" aria-hidden="true" />
              GoPay Coins
            </CardTitle>
            <CardDescription>
              Unit coin terpisah dengan saldo sendiri; tidak pernah dijumlahkan ke total Rupiah, net
              worth, atau laporan pemasukan/pengeluaran.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 pt-6">
        {unitAccounts.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-muted-foreground">
            Belum ada akun GoPay Coins. Akun coin dibuat otomatis saat impor bukti yang menyertakan coin.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-3">
              {unitAccounts.map((account) => {
                const active = account.id === activeAccountId
                return (
                  <button
                    key={account.id}
                    type="button"
                    onClick={() => {
                      if (active) return
                      setSelectedAccountId(account.id)
                      setEntries([])
                      setNextCursor(null)
                      setError(null)
                    }}
                    aria-pressed={active}
                    className={`rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                      active
                        ? 'border-amber-400 bg-amber-50 text-amber-950'
                        : 'border-slate-200 bg-card text-foreground hover:bg-slate-50 dark:hover:bg-muted'
                    }`}
                  >
                    <span className="block text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      {account.displayName} · saldo coin
                    </span>
                    <span className="mt-1 block font-mono text-lg font-bold">
                      {formatCoinAmount(account.currentBalance)}
                    </span>
                    <span className="mt-1 block text-[11px] text-muted-foreground">
                      Saldo awal {formatCoinAmount(account.openingBalance)} per{' '}
                      {formatDateOnly(account.openingBalanceAt)}
                    </span>
                  </button>
                )
              })}
            </div>

            {selectedAccount && (
              <section aria-label={`Riwayat ${selectedAccount.displayName}`} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Riwayat coin
                  </h3>
                  <span className="text-[11px] text-muted-foreground">
                    {entries.length} baris dimuat
                  </span>
                </div>

                {error && (
                  <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                    {error}
                  </p>
                )}

                {loading ? (
                  <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Memuat riwayat...
                  </p>
                ) : entries.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-muted-foreground">
                    Belum ada riwayat coin.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {entries.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">
                            {entry.description || 'Tanpa deskripsi'}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {formatOccurredAt(entry.occurredAt)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono font-bold ${
                              entry.amount > 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {entry.amount > 0 ? '+' : ''}
                            {formatCoinAmount(entry.amount)}
                          </span>
                          {entry.evidencePath && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Lihat bukti ${entry.description || 'entri coin'}`}
                              onClick={() => setEvidenceTarget({ recordId: entry.recordId })}
                              className="h-8 w-8 text-violet-700 hover:bg-violet-50"
                            >
                              <Eye className="h-4 w-4" />
                            </Button>
                          )}
                          <Link
                            href={`/import?record=${entry.recordId}`}
                            className="text-[11px] font-bold text-indigo-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          >
                            Detail impor
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {nextCursor && !loading && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    Muat lebih banyak
                  </Button>
                )}
              </section>
            )}
          </>
        )}
      </CardContent>

      <WalletEvidenceDialog target={evidenceTarget} onClose={() => setEvidenceTarget(null)} />
    </Card>
  )
}
