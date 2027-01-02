'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { Account } from '@/lib/repositories/types'
import type {
  WalletImportRecordItem,
  WalletImportStatus,
} from '@/features/wallet-import/types'
import { listWalletImportRecords } from '@/features/wallet-import/actions/wallet-import'
import { AlertTriangle, ChevronRight, Coins, Loader2, RefreshCw } from 'lucide-react'
import { formatCurrency } from '@/lib/utils/transaction'
import { cn } from '@/lib/utils'
import { ImportRecordDetail } from './ImportRecordDetail'
import {
  REASON_LABELS,
  STATUS_BADGE_CLASSES,
  STATUS_LABELS,
  formatCoinAmount,
  formatOccurredAt,
  rawIsCoinOnly,
} from './import-helpers'

export interface WalletImportRecordsPanelProps {
  initialRecords: WalletImportRecordItem[]
  initialNextCursor: string | null
  accounts: Account[]
  initialSelectedId?: string | null
}

const STATUS_FILTERS: { value: WalletImportStatus | ''; label: string }[] = [
  { value: '', label: 'Semua status' },
  { value: 'needs_review', label: 'Perlu ditinjau' },
  { value: 'posted', label: 'Dibukukan' },
  { value: 'evidence_only', label: 'Bukti saja' },
]

function recordNominalLabel(record: WalletImportRecordItem): string {
  if ((record.unitEntry && record.links.length === 0) || rawIsCoinOnly(record.raw)) {
    return formatCoinAmount(Math.abs(record.raw.nominal))
  }
  return formatCurrency(Math.abs(record.raw.nominal))
}

export function WalletImportRecordsPanel({
  initialRecords,
  initialNextCursor,
  accounts,
  initialSelectedId = null,
}: WalletImportRecordsPanelProps) {
  // `source` is the initialRecords snapshot this list belongs to, so responses
  // started before a server refresh cannot overwrite the refreshed list.
  const [list, setList] = useState(() => ({
    records: initialRecords,
    nextCursor: initialNextCursor,
    source: initialRecords,
  }))
  const { records, nextCursor } = list
  const [statusFilter, setStatusFilter] = useState<WalletImportStatus | ''>('')
  const [onlyCandidates, setOnlyCandidates] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<WalletImportRecordItem | null>(
    () => initialRecords.find((record) => record.id === initialSelectedId) ?? null
  )
  const [lookupMessage, setLookupMessage] = useState<string | null>(null)
  const [pendingLookupId, setPendingLookupId] = useState<string | null>(() => {
    if (!initialSelectedId) return null
    return initialRecords.some((record) => record.id === initialSelectedId)
      ? null
      : initialSelectedId
  })
  const requestIdRef = useRef(0)
  const detailRef = useRef<HTMLElement>(null)
  const selectedId = selectedRecord?.id ?? null

  // The detail renders below the whole list, so bring it into view once per
  // selection (button or ?record= link). Saving keeps the id, so no re-scroll.
  // Focus moves too, so the next Tab continues inside the detail, not the list.
  useEffect(() => {
    if (!selectedId) return
    detailRef.current?.scrollIntoView({ block: 'start' })
    detailRef.current?.focus({ preventScroll: true })
  }, [selectedId])

  const [syncedInitial, setSyncedInitial] = useState(initialRecords)
  if (syncedInitial !== initialRecords) {
    setSyncedInitial(initialRecords)
    setList({ records: initialRecords, nextCursor: initialNextCursor, source: initialRecords })
    setStatusFilter('')
    setOnlyCandidates(false)
    setLoading(false)
  }

  const [syncedSelectedId, setSyncedSelectedId] = useState(initialSelectedId)
  if (syncedSelectedId !== initialSelectedId) {
    setSyncedSelectedId(initialSelectedId)
    const found = initialSelectedId
      ? initialRecords.find((record) => record.id === initialSelectedId) ?? null
      : null
    setSelectedRecord(found)
    setPendingLookupId(initialSelectedId && !found ? initialSelectedId : null)
  }

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  const { source } = list
  const fetchFirstPage = useCallback(
    async (status: WalletImportStatus | '', candidates: boolean) => {
      const requestId = ++requestIdRef.current
      setLoading(true)
      setError(null)
      try {
        const response = await listWalletImportRecords({
          status: status || undefined,
          hasMatchCandidate: candidates ? true : undefined,
        })
        if (requestIdRef.current !== requestId) return
        if (!response.success) {
          setError(response.error || 'Gagal memuat catatan impor.')
          return
        }
        const items = response.data?.items ?? []
        const cursor = response.data?.nextCursor ?? null
        setList((current) =>
          current.source === source ? { records: items, nextCursor: cursor, source } : current
        )
      } catch {
        if (requestIdRef.current !== requestId) return
        setError('Terjadi kesalahan saat memuat catatan impor. Coba lagi.')
      } finally {
        if (requestIdRef.current === requestId) setLoading(false)
      }
    },
    [source]
  )

  const applyFilter = (nextStatus: WalletImportStatus | '', nextCandidates: boolean) => {
    setStatusFilter(nextStatus)
    setOnlyCandidates(nextCandidates)
    void fetchFirstPage(nextStatus, nextCandidates)
  }

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return
    const requestId = requestIdRef.current
    const requestSource = source
    setLoadingMore(true)
    setError(null)
    try {
      const response = await listWalletImportRecords({
        status: statusFilter || undefined,
        hasMatchCandidate: onlyCandidates ? true : undefined,
        cursor: nextCursor,
      })
      if (requestIdRef.current !== requestId) return
      if (!response.success) {
        setError(response.error || 'Gagal memuat catatan impor berikutnya.')
        return
      }
      const more = response.data?.items ?? []
      const cursor = response.data?.nextCursor ?? null
      setList((current) => {
        if (current.source !== requestSource) return current
        const known = new Set(current.records.map((item) => item.id))
        return {
          records: [...current.records, ...more.filter((item) => !known.has(item.id))],
          nextCursor: cursor,
          source: requestSource,
        }
      })
    } catch {
      if (requestIdRef.current !== requestId) return
      setError('Terjadi kesalahan saat memuat catatan impor berikutnya.')
    } finally {
      setLoadingMore(false)
    }
  }

  // Deep link (/import?record=<id> from a transaction or preview row): fetch
  // the record by id when it is not on the first page.
  useEffect(() => {
    if (!pendingLookupId) return
    let cancelled = false
    void listWalletImportRecords({ recordId: pendingLookupId })
      .then((response) => {
        if (cancelled) return
        setPendingLookupId(null)
        if (!response.success) {
          setLookupMessage(response.error || 'Catatan impor tidak dapat dimuat.')
          return
        }
        const found = response.data?.items[0] ?? null
        if (found) {
          setSelectedRecord(found)
          setLookupMessage(null)
        } else {
          setLookupMessage('Catatan impor tidak ditemukan.')
        }
      })
      .catch(() => {
        if (cancelled) return
        setPendingLookupId(null)
        setLookupMessage('Gagal mencari catatan impor.')
      })
    return () => {
      cancelled = true
    }
  }, [pendingLookupId])

  const handleDetailUpdated = () => {
    void fetchFirstPage(statusFilter, onlyCandidates)
    if (!selectedId) return
    const requestedId = selectedId
    void listWalletImportRecords({ recordId: requestedId })
      .then((response) => {
        const updated = response.success ? response.data?.items[0] : undefined
        if (!updated) return
        setSelectedRecord((current) => (current?.id === requestedId ? updated : current))
      })
      .catch(() => {})
  }

  const reviewCount = records.filter((record) => record.status === 'needs_review').length
  const candidateCount = records.filter((record) =>
    Object.values(record.candidates).some((list) => (list?.length ?? 0) > 0)
  ).length

  return (
    <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
      <CardHeader className="border-b border-slate-100 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle as="h2" className="text-base font-bold text-foreground">
              Antrean catatan impor
            </CardTitle>
            <CardDescription>
              Lengkapi catatan perlu ditinjau (mis. porsi Coins, VISA, tanggal) lalu bukukan tepat sekali.
              Terlihat {records.length} catatan · {reviewCount} perlu ditinjau · {candidateCount} punya
              kandidat mutasi.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void fetchFirstPage(statusFilter, onlyCandidates)}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden="true" />
            Muat ulang
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor="import-record-status" className="text-xs font-bold text-muted-foreground">
              Status
            </label>
            <select
              id="import-record-status"
              value={statusFilter}
              disabled={loading}
              onChange={(event) =>
                applyFilter(event.target.value as WalletImportStatus | '', onlyCandidates)
              }
              className="h-11 rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {STATUS_FILTERS.map((filter) => (
                <option key={filter.value || 'all'} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </select>
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={onlyCandidates}
              disabled={loading}
              onChange={(event) => applyFilter(statusFilter, event.target.checked)}
              className="h-4 w-4 accent-indigo-600"
            />
            Hanya yang punya kandidat mutasi
          </label>
        </div>

        {error && (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
        {lookupMessage && (
          <p role="status" className="text-xs text-muted-foreground">
            {lookupMessage}
          </p>
        )}

        {loading ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Memuat catatan impor...
          </p>
        ) : records.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-muted-foreground">
            Belum ada catatan impor untuk filter ini.
          </p>
        ) : (
          <ul className="space-y-2" aria-label="Daftar catatan impor">
            {records.map((record) => {
              const hasCandidates = Object.values(record.candidates).some(
                (list) => (list?.length ?? 0) > 0
              )
              const active = record.id === selectedId
              return (
                <li
                  key={record.id}
                  className={cn(
                    'rounded-xl border p-3',
                    active ? 'border-indigo-300 bg-indigo-50/50' : 'border-slate-200 bg-card'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold text-muted-foreground">
                        Baris {record.raw.rowNo}
                        {record.externalId ? ` · ID ${record.externalId}` : ' · tanpa ID transaksi'}
                        {record.raw.fileName ? ` · ${record.raw.fileName}` : ''}
                      </p>
                      <p className="mt-0.5 break-words text-sm font-bold text-foreground">
                        {record.raw.title || 'Tanpa judul'}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatOccurredAt(record.occurredAt ?? record.raw.occurredAt)} ·{' '}
                        {recordNominalLabel(record)}
                        {record.raw.method ? ` · ${record.raw.method}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge
                        variant="outline"
                        className={cn('font-bold', STATUS_BADGE_CLASSES[record.status])}
                      >
                        {STATUS_LABELS[record.status]}
                      </Badge>
                      {record.unitEntry && (
                        <span className="flex items-center gap-1 text-[10px] font-bold text-amber-800">
                          <Coins className="h-3 w-3" aria-hidden="true" />
                          {formatCoinAmount(record.unitEntry.amount)}
                        </span>
                      )}
                    </div>
                  </div>

                  {record.reviewReasons.length > 0 && (
                    <ul className="mt-2 space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                      {record.reviewReasons.map((reason) => (
                        <li key={reason} className="flex items-start gap-1">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>{REASON_LABELS[reason] ?? reason}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {record.links.length} baris kas
                      {record.raw.cancelled ? ' · dibatalkan/refund' : ''}
                      {hasCandidates ? ' · ada kandidat mutasi' : ''}
                    </span>
                    <Button
                      type="button"
                      variant={active ? 'default' : 'outline'}
                      size="xs"
                      onClick={() => setSelectedRecord(active ? null : record)}
                    >
                      {active ? 'Tutup detail' : 'Tinjau'}
                      <ChevronRight className="h-3 w-3" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {nextCursor && !loading && (
          <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            Muat lebih banyak
          </Button>
        )}

        {selectedRecord && (
          <section
            ref={detailRef}
            tabIndex={-1}
            aria-label={`Detail catatan ${selectedRecord.raw.title || 'Tanpa judul'}`}
            className="border-t border-slate-100 pt-6"
          >
            <ImportRecordDetail
              key={`${selectedRecord.id}:${selectedRecord.revision}`}
              record={selectedRecord}
              accounts={accounts}
              onUpdated={handleDetailUpdated}
            />
          </section>
        )}
      </CardContent>
    </Card>
  )
}
