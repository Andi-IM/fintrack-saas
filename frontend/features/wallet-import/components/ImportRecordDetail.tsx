'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Eye, ImagePlus, Loader2, Save } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatCurrency } from '@/lib/utils/transaction'
import type { Account } from '@/lib/repositories/types'
import type {
  LegKey,
  Overrides,
  WalletImportDisposition,
  WalletImportRecordItem,
} from '@/features/wallet-import/types'
import {
  commitWalletImportRecord,
  updateWalletImportRecord,
} from '@/features/wallet-import/actions/wallet-import'
import { sha256Hex, validateEvidenceFile } from '@/features/wallet-import/hooks/use-file-hash'
import { WalletEvidenceDialog } from './WalletEvidenceDialog'
import {
  CATEGORY_OPTIONS,
  DISPOSITION_LABELS,
  LEG_LABELS,
  REASON_LABELS,
  STATUS_BADGE_CLASSES,
  STATUS_LABELS,
  cleanOverrides,
  formatCoinAmount,
  formatDateOnly,
  formatOccurredAt,
  formatPaymentPortion,
  jakartaInputToIso,
  occurredAtToJakartaInput,
  rawIsCoinOnly,
} from './import-helpers'

const DISPOSITIONS: WalletImportDisposition[] = ['spend', 'income', 'transfer', 'evidence_only']
const LEG_KEYS = Object.keys(LEG_LABELS) as LegKey[]

export interface ImportRecordDetailProps {
  record: WalletImportRecordItem
  accounts: Account[]
  onUpdated?: () => void
}

export function ImportRecordDetail({ record, accounts, onUpdated }: ImportRecordDetailProps) {
  const router = useRouter()
  const [evidenceOpen, setEvidenceOpen] = useState(false)
  const [draft, setDraft] = useState<Overrides>(() => ({ ...record.overrides }))
  const [rupiahText, setRupiahText] = useState(
    record.overrides.rupiahAmount !== undefined ? String(record.overrides.rupiahAmount) : ''
  )
  const [coinText, setCoinText] = useState(
    record.overrides.coinAmount !== undefined ? String(record.overrides.coinAmount) : ''
  )
  const [linkDrafts, setLinkDrafts] = useState<Record<string, string>>(() => {
    const values: Record<string, string> = {}
    for (const legKey of LEG_KEYS) {
      const overrideLink = record.overrides.links?.[legKey]
      if (overrideLink === null) values[legKey] = '__none__'
      else if (overrideLink) values[legKey] = overrideLink
      else values[legKey] = '__keep__'
    }
    return values
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attachFile, setAttachFile] = useState<File | null>(null)
  const [attaching, setAttaching] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)

  const idrAccounts = accounts.filter((account) => account.currency === 'IDR')
  const isCoinOnlyRecord =
    (record.unitEntry !== null && record.links.length === 0) || rawIsCoinOnly(record.raw)
  const dateInput = draft.occurredAt
    ? occurredAtToJakartaInput(draft.occurredAt)
    : occurredAtToJakartaInput(record.occurredAt)

  const legKeys = useMemo(() => {
    const keys = new Set<LegKey>()
    for (const legKey of LEG_KEYS) {
      if (legKey === 'coins') continue
      if (
        record.links.some((link) => link.legKey === legKey) ||
        record.overrides.links?.[legKey] !== undefined ||
        (record.candidates[legKey]?.length ?? 0) > 0
      ) {
        keys.add(legKey)
      }
    }
    return [...keys]
  }, [record])

  const handleSave = async () => {
    let rupiahAmount: number | undefined
    if (rupiahText.trim().length > 0) {
      const parsed = Number(rupiahText.trim().replace(',', '.'))
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError('Porsi Rupiah harus angka 0 atau lebih.')
        return
      }
      rupiahAmount = parsed
    }
    let coinAmount: number | undefined
    if (coinText.trim().length > 0) {
      const parsed = Number(coinText.trim().replace(',', '.'))
      if (!Number.isInteger(parsed) || parsed < 0) {
        setError('Porsi Coins harus bilangan bulat 0 atau lebih.')
        return
      }
      coinAmount = parsed
    }
    setSaving(true)
    setError(null)
    const links: Partial<Record<LegKey, string | null>> = { ...(record.overrides.links ?? {}) }
    delete links.coins
    for (const legKey of legKeys) {
      const value = linkDrafts[legKey] ?? '__keep__'
      if (value === '__keep__') continue
      links[legKey] = value === '__none__' ? null : value
    }
    const next: Overrides = { ...draft }
    delete next.links
    delete next.rupiahAmount
    delete next.coinAmount
    const viaSource = draft.viaSource?.trim() ?? ''
    if (draft.viaSource !== undefined) {
      next.viaSource = viaSource.length > 0 ? viaSource : null
    }
    if (rupiahAmount !== undefined) next.rupiahAmount = rupiahAmount
    if (coinAmount !== undefined) next.coinAmount = coinAmount
    if (Object.keys(links).length > 0) next.links = links
    try {
      const result = await updateWalletImportRecord({
        recordId: record.id,
        expectedRevision: record.revision,
        overrides: cleanOverrides(next),
      })
      if (!result.success) {
        setError(result.error || 'Gagal memperbarui catatan impor.')
        return
      }
      toast.success('Catatan impor diperbarui.')
      onUpdated?.()
      router.refresh()
    } catch {
      setError('Terjadi kesalahan saat memperbarui catatan impor.')
    } finally {
      setSaving(false)
    }
  }

  const handleAttach = async () => {
    if (!attachFile || saving) return
    const validation = validateEvidenceFile(attachFile)
    if (validation) {
      setAttachError(validation)
      return
    }
    setAttaching(true)
    setAttachError(null)
    try {
      const sha256 = await sha256Hex(attachFile)
      const formData = new FormData()
      formData.set(
        'payload',
        JSON.stringify({
          raw: record.raw,
          overrides: record.overrides,
          fileSha256: sha256,
        })
      )
      formData.set('file', attachFile)
      const result = await commitWalletImportRecord(formData)
      if (!result.success) {
        setAttachError(result.error || 'Gagal melampirkan bukti.')
        return
      }
      toast.success('Bukti dilampirkan dan catatan diklasifikasi ulang.')
      setAttachFile(null)
      onUpdated?.()
      router.refresh()
    } catch {
      setAttachError('Gagal melampirkan bukti. Coba lagi.')
    } finally {
      setAttaching(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/import"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-bold text-indigo-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Kembali ke layar impor
        </Link>
      </div>

      <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
        <CardHeader className="border-b border-slate-100 pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle as="h2" className="break-words text-lg font-bold text-foreground">
                {record.raw.title || 'Tanpa judul'}
              </CardTitle>
              <CardDescription>
                Baris {record.raw.rowNo} · {formatOccurredAt(record.occurredAt ?? record.raw.occurredAt)} ·{' '}
                {isCoinOnlyRecord
                  ? formatCoinAmount(Math.abs(record.raw.nominal))
                  : formatCurrency(Math.abs(record.raw.nominal))}
              </CardDescription>
            </div>
            <Badge
              variant="outline"
              className={`font-bold ${STATUS_BADGE_CLASSES[record.status]}`}
            >
              {STATUS_LABELS[record.status]}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4 pt-6">
          <dl className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs sm:grid-cols-2 dark:bg-muted/40">
            <div>
              <dt className="font-bold text-muted-foreground">ID eksternal</dt>
              <dd>{record.externalId || 'Tidak ada (memakai sidik jari file)'}</dd>
            </div>
            <div>
              <dt className="font-bold text-muted-foreground">Sidik jari file</dt>
              <dd className="break-all font-mono">{record.fileSha256 || '-'}</dd>
            </div>
            <div>
              <dt className="font-bold text-muted-foreground">Revisi</dt>
              <dd>{record.revision}</dd>
            </div>
            <div>
              <dt className="font-bold text-muted-foreground">Metode</dt>
              <dd>{record.raw.method || 'Tidak ada'}</dd>
            </div>
            {record.raw.total !== null && (
              <div>
                <dt className="font-bold text-muted-foreground">Total</dt>
                <dd>
                  {isCoinOnlyRecord
                    ? formatCoinAmount(Math.abs(record.raw.total))
                    : formatCurrency(record.raw.total)}
                </dd>
              </div>
            )}
            {record.raw.portions.length > 0 && (
              <div className="sm:col-span-2">
                <dt className="font-bold text-muted-foreground">Rincian pembayaran</dt>
                <dd>{record.raw.portions.map(formatPaymentPortion).join(' · ')}</dd>
              </div>
            )}
          </dl>

          {record.reviewReasons.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <p className="font-bold">Perlu ditinjau karena:</p>
              <ul className="mt-1 list-inside list-disc space-y-0.5">
                {record.reviewReasons.map((reason) => (
                  <li key={reason}>{REASON_LABELS[reason] ?? reason}</li>
                ))}
              </ul>
            </div>
          )}

          {record.unitEntry && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <p className="font-bold">Entri GoPay Coins</p>
              <p className="mt-1 font-mono">
                {record.unitEntry.amount > 0 ? '+' : ''}
                {formatCoinAmount(record.unitEntry.amount)} ·{' '}
                {formatOccurredAt(record.unitEntry.occurredAt)}
              </p>
            </div>
          )}

          {record.links.length > 0 && (
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <p className="font-bold text-muted-foreground">Tautan baris kas</p>
              <ul className="mt-1 space-y-1">
                {record.links.map((link) => (
                  <li key={`${link.legKey}-${link.cashFlowId}`} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{LEG_LABELS[link.legKey]}</span>
                    <span className="text-muted-foreground">
                      {link.linkedExisting ? 'Tertaut ke mutasi yang sudah ada' : 'Baris buatan impor'} ·{' '}
                      <span className="font-mono">{link.cashFlowId.slice(0, 8)}...</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {record.evidencePath ? (
              <Button type="button" variant="outline" onClick={() => setEvidenceOpen(true)}>
                <Eye className="h-4 w-4" aria-hidden="true" />
                Lihat bukti
              </Button>
            ) : (
              <div className="w-full space-y-2 rounded-lg border border-dashed border-slate-300 p-3">
                <Label htmlFor="attach-evidence" className="flex items-center gap-1.5 text-xs font-bold">
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  Lampirkan screenshot bukti
                </Label>
                <p className="text-xs text-muted-foreground">
                  PNG, JPEG, atau WebP, maksimal 4 MB. Catatan akan diklasifikasi ulang setelah bukti dilampirkan.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="attach-evidence"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                    disabled={attaching || saving}
                    onChange={(event) => {
                      setAttachFile(event.target.files?.[0] ?? null)
                      setAttachError(null)
                    }}
                    className="block w-full max-w-md cursor-pointer rounded-lg border border-slate-200 bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-indigo-700"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={!attachFile || attaching || saving}
                    onClick={handleAttach}
                  >
                    {attaching ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    )}
                    Lampirkan
                  </Button>
                </div>
                {attachError && (
                  <p role="alert" className="text-xs font-semibold text-rose-700">
                    {attachError}
                  </p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
        <CardHeader className="border-b border-slate-100 pb-4">
          <CardTitle as="h2" className="text-base font-bold text-foreground">
            Ubah klasifikasi dan tautan
          </CardTitle>
          <CardDescription>
            Melengkapi catatan perlu ditinjau atau mengubah hasil impor. Perubahan memakai revisi saat ini.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-6">
          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
              {error}
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="detail-disposition" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Klasifikasi
              </Label>
              <select
                id="detail-disposition"
                value={draft.disposition ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    disposition: (event.target.value || undefined) as WalletImportDisposition | undefined,
                  }))
                }
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Otomatis</option>
                {DISPOSITIONS.map((disposition) => (
                  <option key={disposition} value={disposition}>
                    {DISPOSITION_LABELS[disposition]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-account" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Akun
              </Label>
              <select
                id="detail-account"
                value={draft.accountId ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({ ...previous, accountId: event.target.value || undefined }))
                }
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Otomatis / ikut pemetaan</option>
                {idrAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.display_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-counterpart" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Akun tujuan (opsional)
              </Label>
              <select
                id="detail-counterpart"
                value={draft.counterpartAccountId ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    counterpartAccountId: event.target.value || null,
                  }))
                }
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Tidak ada</option>
                {idrAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.display_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-via" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Sumber &quot;Via&quot;
              </Label>
              <Input
                id="detail-via"
                type="text"
                value={draft.viaSource ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({ ...previous, viaSource: event.target.value }))
                }
                className="h-11 rounded-lg border-slate-200"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-rupiah" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Porsi Rupiah
              </Label>
              <Input
                id="detail-rupiah"
                type="number"
                min={0}
                step={1}
                value={rupiahText}
                onChange={(event) => setRupiahText(event.target.value)}
                className="h-11 rounded-lg border-slate-200"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-coin" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Porsi Coins (coin)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="detail-coin"
                  type="number"
                  min={0}
                  step={1}
                  value={coinText}
                  onChange={(event) => setCoinText(event.target.value)}
                  className="h-11 rounded-lg border-slate-200"
                />
                <span className="shrink-0 text-xs font-bold text-muted-foreground">coin</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-date" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Tanggal transaksi (WIB)
              </Label>
              <Input
                id="detail-date"
                type="datetime-local"
                value={dateInput}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    occurredAt: jakartaInputToIso(event.target.value),
                  }))
                }
                className="h-11 rounded-lg border-slate-200 font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-main-category" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Kategori utama
              </Label>
              <select
                id="detail-main-category"
                value={draft.mainCategory ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    mainCategory: event.target.value || undefined,
                  }))
                }
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Otomatis</option>
                {CATEGORY_OPTIONS.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="detail-sub-category" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Sub kategori
              </Label>
              <Input
                id="detail-sub-category"
                type="text"
                value={draft.subCategory ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({ ...previous, subCategory: event.target.value }))
                }
                className="h-11 rounded-lg border-slate-200"
              />
            </div>
          </div>

          {legKeys.length > 0 && (
            <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Tautan mutasi bank
              </legend>
              {legKeys.map((legKey) => {
                const candidates = record.candidates[legKey] ?? []
                const existing = record.links.find((link) => link.legKey === legKey)
                const draftValue = linkDrafts[legKey] ?? '__keep__'
                const overrideValue = draft.links?.[legKey]
                return (
                  <div key={legKey} className="space-y-1">
                    <Label htmlFor={`detail-link-${legKey}`} className="text-xs font-bold">
                      {LEG_LABELS[legKey]}
                      {existing && (
                        <span className="ml-2 font-normal text-muted-foreground">
                          {existing.linkedExisting ? 'tertaut ke mutasi' : 'baris buatan impor'}
                        </span>
                      )}
                    </Label>
                    <select
                      id={`detail-link-${legKey}`}
                      value={draftValue}
                      onChange={(event) => {
                        const value = event.target.value
                        setLinkDrafts((previous) => ({ ...previous, [legKey]: value }))
                        setDraft((previous) => ({
                          ...previous,
                          links: {
                            ...(previous.links ?? {}),
                            [legKey]: value === '__keep__' ? undefined : value === '__none__' ? null : value,
                          },
                        }))
                      }}
                      className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="__keep__">
                        {existing
                          ? existing.linkedExisting
                            ? 'Pertahankan tautan mutasi'
                            : 'Pertahankan baris impor'
                          : 'Otomatis'}
                      </option>
                      <option value="__none__">Jangan tautkan</option>
                      {overrideValue && !candidates.some((candidate) => candidate.cashFlowId === overrideValue) && (
                        <option value={overrideValue}>Mutasi terpilih ({overrideValue.slice(0, 8)}...)</option>
                      )}
                      {candidates.map((candidate) => (
                        <option key={candidate.cashFlowId} value={candidate.cashFlowId}>
                          {formatDateOnly(candidate.date)} · {candidate.description || 'Tanpa deskripsi'}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </fieldset>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={handleSave}
              disabled={saving || attaching}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="h-4 w-4" aria-hidden="true" />
              )}
              Simpan perubahan
            </Button>
          </div>
        </CardContent>
      </Card>

      <WalletEvidenceDialog
        target={evidenceOpen ? { recordId: record.id } : null}
        onClose={() => setEvidenceOpen(false)}
      />
    </div>
  )
}
