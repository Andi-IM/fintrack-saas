'use client'

import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { formatCurrency } from '@/lib/utils/transaction'
import type { Account } from '@/lib/repositories/types'
import { ArrowDownLeft, ArrowUpRight, Filter, ImageIcon, Search } from 'lucide-react'
import type {
  LegKey,
  Overrides,
  PreviewItem,
  WalletImportDisposition,
} from '@/features/wallet-import/types'
import {
  DISPOSITION_LABELS,
  LEG_LABELS,
  OUTCOME_BADGE_CLASSES,
  OUTCOME_LABELS,
  REASON_LABELS,
  formatCoinAmount,
  formatDateOnly,
  formatLegAmount,
  formatOccurredAt,
  formatPreviewNominal,
  formatPreviewTotal,
} from './import-helpers'

export interface ImportPreviewListProps {
  items: PreviewItem[]
  overrides: Record<string, Overrides>
  accounts: Account[]
  selectedRowKeys: Set<string>
  disabled?: boolean
  onToggleRow: (rowKey: string) => void
  onSelectRows: (rowKeys: string[]) => void
  onClearSelection: () => void
  onBulkApplyVia: (rowKeys: string[], value: string) => void
  onBulkApplyDisposition: (rowKeys: string[], disposition: WalletImportDisposition) => void
  onOpenEditor: (rowKey: string) => void
}

const PAGE_SIZE = 40
const DISPOSITIONS: WalletImportDisposition[] = ['spend', 'income', 'transfer', 'evidence_only']
const ALL_LEG_KEYS = Object.keys(LEG_LABELS) as LegKey[]

export function ImportPreviewList({
  items,
  overrides,
  accounts,
  selectedRowKeys,
  disabled = false,
  onToggleRow,
  onSelectRows,
  onClearSelection,
  onBulkApplyVia,
  onBulkApplyDisposition,
  onOpenEditor,
}: ImportPreviewListProps) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [bulkVia, setBulkVia] = useState('')
  const [bulkDisposition, setBulkDisposition] = useState<WalletImportDisposition | ''>('')

  const accountName = (accountId: string | null | undefined) => {
    if (!accountId) return 'Tanpa akun'
    return accounts.find((account) => account.id === accountId)?.display_name ?? 'Akun tidak ditemukan'
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter((item) => {
      const haystack = [
        item.raw.title,
        item.raw.externalId ?? '',
        item.raw.fileName ?? '',
        item.raw.method ?? '',
        item.rowKey,
        OUTCOME_LABELS[item.outcome],
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [items, query])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const validPage = Math.min(page, totalPages)
  const startIndex = (validPage - 1) * PAGE_SIZE
  const pageItems = filtered.slice(startIndex, startIndex + PAGE_SIZE)
  const pageKeys = pageItems.map((item) => item.rowKey)
  const allPageSelected = pageKeys.length > 0 && pageKeys.every((key) => selectedRowKeys.has(key))

  const selectedKeys = [...selectedRowKeys]
  const selectedVisibleKeys = filtered
    .map((item) => item.rowKey)
    .filter((key) => selectedRowKeys.has(key))

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            aria-label="Cari bukti dalam pratinjau"
            placeholder="Cari judul, ID transaksi, file, metode..."
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(1)
            }}
            className="h-11 rounded-lg border-slate-200 pl-9 text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Filter className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            Menampilkan {filtered.length === 0 ? 0 : startIndex + 1}–
            {Math.min(startIndex + PAGE_SIZE, filtered.length)} dari {filtered.length} bukti
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs dark:bg-muted/40">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
          <input
            type="checkbox"
            checked={allPageSelected}
            disabled={disabled || pageKeys.length === 0}
            onChange={() => {
              if (allPageSelected) {
                const remaining = new Set(selectedRowKeys)
                for (const key of pageKeys) remaining.delete(key)
                onSelectRows([...remaining])
              } else {
                onSelectRows([...new Set([...selectedRowKeys, ...pageKeys])])
              }
            }}
            className="h-4 w-4 accent-indigo-600"
          />
          Pilih semua di halaman ini
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {filtered.length > pageItems.length && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() => onSelectRows(filtered.map((item) => item.rowKey))}
            >
              Pilih semua hasil filter ({filtered.length})
            </Button>
          )}
          {selectedRowKeys.size > 0 && (
            <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={onClearSelection}>
              Batalkan pilihan ({selectedRowKeys.size})
            </Button>
          )}
        </div>
      </div>

      {selectedKeys.length > 0 && (
        <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
          <p className="text-xs font-bold text-indigo-900">
            Koreksi massal untuk {selectedKeys.length} bukti terpilih
            {selectedVisibleKeys.length !== selectedKeys.length
              ? ` (${selectedVisibleKeys.length} terlihat di filter)`
              : ''}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1 space-y-1">
                <label htmlFor="bulk-via-source" className="text-xs font-bold text-indigo-900">
                  Sumber &quot;Via&quot;
                </label>
                <Input
                  id="bulk-via-source"
                  type="text"
                  value={bulkVia}
                  disabled={disabled}
                  placeholder="Mis. Via Jago"
                  onChange={(event) => setBulkVia(event.target.value)}
                  className="h-11 rounded-lg border-indigo-200 bg-card"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={disabled || bulkVia.trim().length === 0}
                onClick={() => {
                  onBulkApplyVia(selectedKeys, bulkVia.trim())
                  setBulkVia('')
                }}
              >
                Terapkan Via
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1 space-y-1">
                <label htmlFor="bulk-disposition" className="text-xs font-bold text-indigo-900">
                  Ubah klasifikasi
                </label>
                <select
                  id="bulk-disposition"
                  value={bulkDisposition}
                  disabled={disabled}
                  onChange={(event) =>
                    setBulkDisposition(event.target.value as WalletImportDisposition | '')
                  }
                  className="h-11 w-full rounded-lg border border-indigo-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">Pilih klasifikasi</option>
                  {DISPOSITIONS.map((disposition) => (
                    <option key={disposition} value={disposition}>
                      {DISPOSITION_LABELS[disposition]}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={disabled || !bulkDisposition}
                onClick={() => {
                  if (!bulkDisposition) return
                  onBulkApplyDisposition(selectedKeys, bulkDisposition)
                  setBulkDisposition('')
                }}
              >
                Terapkan klasifikasi
              </Button>
            </div>
          </div>
        </div>
      )}

      {pageItems.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-muted-foreground">
          Tidak ada bukti yang cocok dengan pencarian atau filter.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Daftar bukti pratinjau">
          {pageItems.map((item) => {
            const override = overrides[item.rowKey]
            const selected = selectedRowKeys.has(item.rowKey)
            const hasCandidates = Object.values(item.candidates).some((list) => (list?.length ?? 0) > 1)
            const suggestedKeys = ALL_LEG_KEYS.filter((key) => item.suggestedLinks[key])
            const linkOverrideKeys = Object.entries(override?.links ?? {}).filter(
              ([key, value]) => key !== 'coins' && value !== undefined
            )

            return (
              <li
                key={item.rowKey}
                className={cn(
                  'rounded-xl border bg-card p-3 shadow-sm transition-colors',
                  selected ? 'border-indigo-300 ring-1 ring-indigo-200' : 'border-slate-200'
                )}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={disabled}
                    aria-label={`Pilih bukti baris ${item.raw.rowNo} ${item.raw.title || ''}`}
                    onChange={() => onToggleRow(item.rowKey)}
                    className="mt-1 h-4 w-4 shrink-0 accent-indigo-600"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-muted-foreground">
                          Baris {item.raw.rowNo}
                          {item.raw.externalId ? ` · ID ${item.raw.externalId}` : ' · tanpa ID transaksi'}
                          {item.raw.fileName ? ` · ${item.raw.fileName}` : ' · tanpa file'}
                        </p>
                        <p className="mt-0.5 break-words text-sm font-bold text-foreground">
                          {item.raw.title || 'Tanpa judul'}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {formatOccurredAt(item.raw.occurredAt)} · {formatPreviewNominal(item.raw, item.legs)}
                          {item.raw.total !== null && item.raw.total !== item.raw.nominal
                            ? ` · total ${formatPreviewTotal(item.raw, item.legs)}`
                            : ''}
                          {item.raw.method ? ` · ${item.raw.method}` : ' · metode belum ada'}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge
                          variant="outline"
                          className={cn('font-bold', OUTCOME_BADGE_CLASSES[item.outcome])}
                        >
                          {OUTCOME_LABELS[item.outcome]}
                        </Badge>
                        {item.raw.cancelled && (
                          <span className="text-[10px] font-bold text-rose-700">Dibatalkan / refund</span>
                        )}
                        {!item.file && (
                          <span className="flex items-center gap-1 text-[10px] font-bold text-amber-800">
                            <ImageIcon className="h-3 w-3" aria-hidden="true" />
                            Tanpa screenshot
                          </span>
                        )}
                      </div>
                    </div>

                    {item.reasons.length > 0 && (
                      <ul className="space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                        {item.reasons.map((reason) => (
                          <li key={reason}>{REASON_LABELS[reason] ?? reason}</li>
                        ))}
                      </ul>
                    )}

                    {override && Object.keys(override).length > 0 && (
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {override.disposition && (
                          <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-bold text-indigo-800">
                            Klasifikasi: {DISPOSITION_LABELS[override.disposition]}
                          </span>
                        )}
                        {override.viaSource !== undefined && (
                          <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 font-bold text-sky-800">
                            Via: {override.viaSource || '(dikosongkan)'}
                          </span>
                        )}
                        {override.accountId && (
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700">
                            Akun: {accountName(override.accountId)}
                          </span>
                        )}
                        {override.counterpartAccountId && (
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700">
                            Tujuan: {accountName(override.counterpartAccountId)}
                          </span>
                        )}
                        {override.rupiahAmount !== undefined && (
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700">
                            Porsi Rupiah: {formatCurrency(override.rupiahAmount)}
                          </span>
                        )}
                        {override.coinAmount !== undefined && (
                          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-medium text-amber-900">
                            Porsi Coins: {formatCoinAmount(override.coinAmount)}
                          </span>
                        )}
                        {override.occurredAt && (
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700">
                            Tanggal: {formatOccurredAt(override.occurredAt)}
                          </span>
                        )}
                        {(override.mainCategory || override.subCategory) && (
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-700">
                            Kategori: {[override.mainCategory, override.subCategory].filter(Boolean).join(' / ')}
                          </span>
                        )}
                        {linkOverrideKeys.length > 0 && (
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800">
                            Penautan dipilih manual
                          </span>
                        )}
                      </div>
                    )}

                    {item.legs.length > 0 && (
                      <ul className="space-y-1 text-xs">
                        {item.legs.map((leg) => {
                          const isCoin = leg.unit === 'GOPAY_COIN' || leg.key === 'coins'
                          return (
                            <li key={leg.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              {leg.direction === 'in' ? (
                                <ArrowDownLeft className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5 text-rose-700" aria-hidden="true" />
                              )}
                              <span className="font-bold">{LEG_LABELS[leg.key]}</span>
                              <span className="text-muted-foreground">
                                {isCoin ? 'GoPay Coins' : accountName(leg.accountId)}
                              </span>
                              <span
                                className={cn(
                                  'font-mono font-bold',
                                  leg.key === 'refund' || leg.direction === 'in'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-rose-700 dark:text-rose-400'
                                )}
                              >
                                {leg.key === 'refund' || leg.direction === 'in' ? '+' : '-'}
                                {formatLegAmount(leg.amount, leg.unit)}
                              </span>
                              <span className="text-muted-foreground">
                                {leg.date ? formatDateOnly(leg.date) : 'tanggal belum ada'}
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    )}

                    {(suggestedKeys.length > 0 || hasCandidates) && (
                      <p className="text-[11px] text-muted-foreground">
                        {suggestedKeys.length > 0
                          ? `Usulan tautan mutasi: ${suggestedKeys.map((key) => LEG_LABELS[key]).join(', ')}.`
                          : ''}
                        {hasCandidates ? ' Ada beberapa kandidat mutasi; pilih lewat Koreksi.' : ''}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={disabled}
                        onClick={() => onOpenEditor(item.rowKey)}
                      >
                        Koreksi
                      </Button>
                      {item.outcome === 'already_imported' && item.recordId && (
                        <a
                          href={`/import?record=${item.recordId}`}
                          className="inline-flex min-h-11 items-center rounded-2xl px-3 text-xs font-bold text-indigo-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        >
                          Lihat catatan impor
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
          <span className="text-muted-foreground">
            Halaman {validPage} dari {totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={validPage <= 1}
              onClick={() => setPage((previous) => Math.max(1, previous - 1))}
            >
              Sebelumnya
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={validPage >= totalPages}
              onClick={() => setPage((previous) => Math.min(totalPages, previous + 1))}
            >
              Berikutnya
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
