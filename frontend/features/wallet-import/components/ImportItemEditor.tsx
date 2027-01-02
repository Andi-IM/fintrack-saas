'use client'

import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Account } from '@/lib/repositories/types'
import type { LegKey, Overrides, PreviewItem, WalletImportDisposition } from '@/features/wallet-import/types'
import { formatCurrency } from '@/lib/utils/transaction'
import {
  CATEGORY_OPTIONS,
  DISPOSITION_LABELS,
  LEG_LABELS,
  jakartaInputToIso,
  occurredAtToJakartaInput,
  formatCoinAmount,
  formatDateOnly,
  formatLegAmount,
  formatOccurredAt,
  formatPaymentPortion,
  formatPreviewNominal,
  formatPreviewTotal,
} from './import-helpers'

export interface ImportItemEditorProps {
  item: PreviewItem | null
  overrides: Overrides | undefined
  accounts: Account[]
  saving?: boolean
  onSave: (rowKey: string, overrides: Overrides) => void
  onClose: () => void
}

const DISPOSITIONS: WalletImportDisposition[] = ['spend', 'income', 'transfer', 'evidence_only']
const LEG_KEYS = Object.keys(LEG_LABELS) as LegKey[]

export function ImportItemEditor({
  item,
  overrides,
  accounts,
  saving = false,
  onSave,
  onClose,
}: ImportItemEditorProps) {
  const [draft, setDraft] = useState<Overrides>(() =>
    overrides ? { ...overrides, links: overrides.links ? { ...overrides.links } : undefined } : {}
  )
  const [linkDrafts, setLinkDrafts] = useState<Partial<Record<LegKey, string>>>(() => {
    const links: Partial<Record<LegKey, string>> = {}
    for (const legKey of LEG_KEYS) {
      const value = overrides?.links?.[legKey]
      if (value === null) links[legKey] = '__none__'
      else if (value) links[legKey] = value
      else if (item?.suggestedLinks[legKey]) links[legKey] = item.suggestedLinks[legKey] as string
      else links[legKey] = '__auto__'
    }
    return links
  })
  const [rupiahText, setRupiahText] = useState(
    overrides?.rupiahAmount !== undefined ? String(overrides.rupiahAmount) : ''
  )
  const [coinText, setCoinText] = useState(
    overrides?.coinAmount !== undefined ? String(overrides.coinAmount) : ''
  )
  const [rupiahError, setRupiahError] = useState<string | null>(null)
  const [coinError, setCoinError] = useState<string | null>(null)

  const legKeysWithCandidates = useMemo(() => {
    if (!item) return [] as LegKey[]
    const keys = new Set<LegKey>()
    for (const legKey of LEG_KEYS) {
      if (legKey === 'coins') continue
      if (
        item.legs.some((leg) => leg.key === legKey) ||
        (item.candidates[legKey]?.length ?? 0) > 0 ||
        item.suggestedLinks[legKey] ||
        overrides?.links?.[legKey] !== undefined
      ) {
        keys.add(legKey)
      }
    }
    return [...keys]
  }, [item, overrides])

  if (!item) return null

  const itemCurrencyAccounts = accounts.filter((account) => account.currency === 'IDR')

  const handleSave = () => {
    const trimmedRupiah = rupiahText.trim()
    const parsedRupiah = trimmedRupiah.length > 0 ? Number(trimmedRupiah.replace(',', '.')) : null
    const rupiahInvalid =
      parsedRupiah !== null && (!Number.isFinite(parsedRupiah) || parsedRupiah < 0)
    const trimmedCoin = coinText.trim()
    const parsedCoin = trimmedCoin.length > 0 ? Number(trimmedCoin.replace(',', '.')) : null
    const coinInvalid = parsedCoin !== null && (!Number.isInteger(parsedCoin) || parsedCoin < 0)
    setRupiahError(rupiahInvalid ? 'Porsi Rupiah harus berupa angka 0 atau lebih.' : null)
    setCoinError(coinInvalid ? 'Porsi Coins harus berupa bilangan bulat 0 atau lebih.' : null)
    if (rupiahInvalid || coinInvalid) return

    const next: Overrides = {}
    if (draft.disposition) next.disposition = draft.disposition
    if (draft.accountId) next.accountId = draft.accountId
    if (draft.counterpartAccountId !== undefined) next.counterpartAccountId = draft.counterpartAccountId
    if (draft.viaSource !== undefined) {
      const trimmed = draft.viaSource?.trim() ?? ''
      next.viaSource = trimmed.length > 0 ? trimmed : null
    }
    if (parsedRupiah !== null) next.rupiahAmount = parsedRupiah
    if (parsedCoin !== null) next.coinAmount = parsedCoin
    if (draft.occurredAt) next.occurredAt = draft.occurredAt
    if (draft.mainCategory) next.mainCategory = draft.mainCategory
    if (draft.subCategory) next.subCategory = draft.subCategory

    const links: Partial<Record<LegKey, string | null>> = {}
    for (const legKey of legKeysWithCandidates) {
      const value = linkDrafts[legKey] ?? '__auto__'
      if (value === '__auto__') continue
      links[legKey] = value === '__none__' ? null : value
    }
    if (Object.keys(links).length > 0) next.links = links
    onSave(item.rowKey, next)
  }

  const rawOccurredAt = draft.occurredAt ?? item.raw.occurredAt
  const currentDateInput = draft.occurredAt
    ? occurredAtToJakartaInput(draft.occurredAt)
    : occurredAtToJakartaInput(item.raw.occurredAt)

  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Koreksi bukti</DialogTitle>
          <DialogDescription>
            {item.raw.title || 'Tanpa judul'} · {formatPreviewNominal(item.raw, item.legs)}
            {item.raw.externalId ? ` · ID ${item.raw.externalId}` : ' · tanpa ID transaksi'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:bg-muted/40">
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <dt className="font-bold text-muted-foreground">Tanggal raw</dt>
                <dd>{formatOccurredAt(item.raw.occurredAt)}</dd>
              </div>
              <div>
                <dt className="font-bold text-muted-foreground">Metode</dt>
                <dd>{item.raw.method || 'Tidak ada di TSV'}</dd>
              </div>
              <div>
                <dt className="font-bold text-muted-foreground">Nominal / Total</dt>
                <dd>
                  {formatPreviewNominal(item.raw, item.legs)}
                  {formatPreviewTotal(item.raw, item.legs) !== null
                    ? ` / ${formatPreviewTotal(item.raw, item.legs)}`
                    : ''}
                </dd>
              </div>
              <div>
                <dt className="font-bold text-muted-foreground">Screenshot</dt>
                <dd>{item.file?.name || item.raw.fileName || 'Tidak ada'}</dd>
              </div>
              {item.raw.cancelled && (
                <div className="sm:col-span-2 font-bold text-rose-700">Ditandai dibatalkan / di-refund.</div>
              )}
              {item.raw.portions.length > 0 && (
                <div className="sm:col-span-2">
                  <dt className="font-bold text-muted-foreground">Rincian pembayaran</dt>
                  <dd>{item.raw.portions.map(formatPaymentPortion).join(' · ')}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="import-editor-disposition" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Klasifikasi
              </Label>
              <select
                id="import-editor-disposition"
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
              <Label htmlFor="import-editor-account" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Akun
              </Label>
              <select
                id="import-editor-account"
                value={draft.accountId ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    accountId: event.target.value || undefined,
                  }))
                }
                className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Otomatis / ikut pemetaan</option>
                {itemCurrencyAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.display_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-counterpart" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Akun tujuan (opsional)
              </Label>
              <select
                id="import-editor-counterpart"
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
                {itemCurrencyAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.display_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-via" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Sumber &quot;Via&quot;
              </Label>
              <Input
                id="import-editor-via"
                type="text"
                value={draft.viaSource ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    viaSource: event.target.value,
                  }))
                }
                placeholder="Mis. Via Jago"
                className="h-11 rounded-lg border-slate-200"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-rupiah" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Porsi Rupiah (gabungan Coins)
              </Label>
              <Input
                id="import-editor-rupiah"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={rupiahText}
                onChange={(event) => {
                  setRupiahText(event.target.value)
                  setRupiahError(null)
                }}
                placeholder="Kosongkan bila tidak relevan"
                aria-invalid={rupiahError ? true : undefined}
                aria-describedby={rupiahError ? 'import-editor-rupiah-error' : undefined}
                className="h-11 rounded-lg border-slate-200"
              />
              {rupiahError && (
                <p id="import-editor-rupiah-error" role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">
                  {rupiahError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-coin" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Porsi Coins (coin)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="import-editor-coin"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={coinText}
                  onChange={(event) => {
                    setCoinText(event.target.value)
                    setCoinError(null)
                  }}
                  placeholder="Kosongkan bila tidak relevan"
                  aria-invalid={coinError ? true : undefined}
                  aria-describedby={coinError ? 'import-editor-coin-error' : undefined}
                  className="h-11 rounded-lg border-slate-200"
                />
                <span className="shrink-0 text-xs font-bold text-muted-foreground">coin</span>
              </div>
              {coinError && (
                <p id="import-editor-coin-error" role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-400">
                  {coinError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-date" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Tanggal transaksi (WIB)
              </Label>
              <Input
                id="import-editor-date"
                type="datetime-local"
                value={currentDateInput}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    occurredAt: jakartaInputToIso(event.target.value),
                  }))
                }
                className="h-11 rounded-lg border-slate-200 font-mono"
              />
              {rawOccurredAt && !currentDateInput && (
                <p className="text-xs text-muted-foreground">Nilai raw: {rawOccurredAt}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="import-editor-main-category" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Kategori utama
              </Label>
              <select
                id="import-editor-main-category"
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
              <Label htmlFor="import-editor-sub-category" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Sub kategori
              </Label>
              <Input
                id="import-editor-sub-category"
                type="text"
                value={draft.subCategory ?? ''}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    subCategory: event.target.value,
                  }))
                }
                className="h-11 rounded-lg border-slate-200"
              />
            </div>
          </div>

          {legKeysWithCandidates.length > 0 && (
            <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Tautkan ke mutasi bank
              </legend>
              {legKeysWithCandidates.map((legKey) => {
                const candidates = item.candidates[legKey] ?? []
                const suggested = item.suggestedLinks[legKey]
                const draftValue = linkDrafts[legKey] ?? '__auto__'
                return (
                  <div key={legKey} className="space-y-1">
                    <Label htmlFor={`import-link-${legKey}`} className="text-xs font-bold text-foreground">
                      {LEG_LABELS[legKey]}
                      {suggested ? (
                        <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                          Usulan otomatis
                        </span>
                      ) : null}
                    </Label>
                    <select
                      id={`import-link-${legKey}`}
                      value={draftValue}
                      onChange={(event) =>
                        setLinkDrafts((previous) => ({ ...previous, [legKey]: event.target.value }))
                      }
                      className="h-11 w-full rounded-lg border border-slate-200 bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="__auto__">Otomatis (pakai usulan bila tunggal)</option>
                      <option value="__none__">Jangan tautkan</option>
                      {suggested && !candidates.some((candidate) => candidate.cashFlowId === suggested) && (
                        <option value={suggested}>Mutasi terpilih ({suggested.slice(0, 8)}...)</option>
                      )}
                    {candidates.map((candidate) => (
                      <option key={candidate.cashFlowId} value={candidate.cashFlowId}>
                        {formatDateOnly(candidate.date)} · {candidate.description || 'Tanpa deskripsi'} ·{' '}
                        {formatCurrency(
                          Math.abs(item.legs.find((leg) => leg.key === legKey)?.amount ?? 0)
                        )}
                      </option>
                    ))}
                    </select>
                  </div>
                )
              })}
            </fieldset>
          )}

          {item.legs.length > 0 && (
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <p className="font-bold text-muted-foreground">Rencana pembukuan saat ini</p>
              <ul className="mt-1 space-y-1">
                {item.legs.map((leg) => (
                  <li key={leg.key} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {LEG_LABELS[leg.key]} · {leg.direction === 'in' ? 'Masuk' : 'Keluar'} ·{' '}
                      {leg.unit === 'GOPAY_COIN' || leg.key === 'coins'
                        ? formatCoinAmount(leg.amount)
                        : formatLegAmount(leg.amount, leg.unit)}
                    </span>
                    <span className="text-muted-foreground">
                      {leg.date ? formatDateOnly(leg.date) : 'Tanggal belum ada'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Batal
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            Simpan koreksi
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
