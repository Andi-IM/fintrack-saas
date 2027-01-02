'use client'

import { useMemo, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import Link from 'next/link'
import { ExternalLink } from 'lucide-react'
import type { Account } from '@/lib/repositories/types'
import type { Mapping, MappingKind } from '@/features/wallet-import/types'
import { normalizeMappingKey } from '@/lib/wallet-import/constants'
import { ACCOUNT_MAPPING_KEYS, CATEGORY_OPTIONS } from './import-helpers'

export interface ImportMappingPanelProps {
  mappings: Mapping[]
  accounts: Account[]
  titles: { title: string; count: number }[]
  viaSources: string[]
  disabled?: boolean
  error?: string | null
  onUpsert: (mapping: Mapping) => void
  onRemove: (kind: MappingKind, key: string) => void
}

function findAccountMapping(mappings: Mapping[], key: string): Mapping | undefined {
  return mappings.find((mapping) => mapping.kind === 'account' && mapping.key === key)
}

function MerchantRow({
  title,
  count,
  mapping,
  disabled,
  onUpsert,
  onRemove,
}: {
  title: string
  count: number
  mapping: Mapping | undefined
  disabled?: boolean
  onUpsert: (mapping: Mapping) => void
  onRemove: (kind: MappingKind, key: string) => void
}) {
  const key = normalizeMappingKey(title)
  const mainCategory = mapping?.mainCategory ?? ''
  const subCategory = mapping?.subCategory ?? ''

  return (
    <div className="grid gap-2 rounded-lg border border-slate-200 p-2 md:grid-cols-[minmax(0,1fr)_180px_160px] md:items-center">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground" title={title}>
          {title}
        </p>
        <p className="text-[11px] text-muted-foreground">{count} baris</p>
      </div>
      <select
        aria-label={`Kategori utama untuk ${title}`}
        value={mainCategory}
        disabled={disabled}
        onChange={(event) => {
          const value = event.target.value
          if (!value) {
            onRemove('merchant_category', key)
            return
          }
          onUpsert({
            kind: 'merchant_category',
            key,
            mainCategory: value,
            ...(subCategory ? { subCategory } : {}),
          })
        }}
        className="h-11 w-full rounded-lg border border-slate-200 bg-card px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
      >
        <option value="">Belum dipetakan</option>
        {CATEGORY_OPTIONS.map((category) => (
          <option key={category} value={category}>
            {category}
          </option>
        ))}
      </select>
      <Input
        aria-label={`Sub kategori untuk ${title}`}
        type="text"
        value={subCategory}
        disabled={disabled || !mainCategory}
        placeholder="Sub kategori"
        onChange={(event) => {
          if (!mainCategory) return
          const value = event.target.value
          onUpsert({
            kind: 'merchant_category',
            key,
            mainCategory,
            ...(value ? { subCategory: value } : {}),
          })
        }}
        className="h-11 rounded-lg border-slate-200 text-xs"
      />
    </div>
  )
}

export function ImportMappingPanel({
  mappings,
  accounts,
  titles,
  viaSources,
  disabled = false,
  error,
  onUpsert,
  onRemove,
}: ImportMappingPanelProps) {
  const [titleQuery, setTitleQuery] = useState('')
  const idrAccounts = accounts.filter((account) => account.currency === 'IDR')

  const topupKeys = useMemo(() => {
    const keys = new Map<string, string>()
    for (const source of viaSources) {
      const normalized = normalizeMappingKey(source)
      if (normalized) keys.set(normalized, source.trim())
    }
    for (const mapping of mappings) {
      if (mapping.kind === 'topup_source') {
        keys.set(mapping.key, mapping.key)
      }
    }
    return [...keys.entries()]
  }, [viaSources, mappings])

  const filteredTitles = useMemo(() => {
    const query = titleQuery.trim().toLowerCase()
    if (!query) return titles
    return titles.filter((entry) => entry.title.toLowerCase().includes(query))
  }, [titles, titleQuery])

  const mappedMerchantCount = titles.filter((entry) =>
    mappings.some(
      (mapping) =>
        mapping.kind === 'merchant_category' && mapping.key === normalizeMappingKey(entry.title)
    )
  ).length

  const accountLabel = (accountId: string | undefined) => {
    if (!accountId) return ''
    return accounts.find((account) => account.id === accountId)?.display_name ?? accountId
  }

  return (
    <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
      <CardHeader className="border-b border-slate-100 pb-4">
        <CardTitle as="h2" className="text-base font-bold text-foreground">
          2. Pemetaan akun dan kategori
        </CardTitle>
        <CardDescription>
          Pemetaan dipakai ulang untuk impor berikutnya dan disimpan saat konfirmasi. Pemetaan sumber top up
          yang sudah ada dipakai server; perbarui di sini agar baris satu sisi berubah menjadi transfer.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6 pt-6">
        {error && (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
        <section className="space-y-3" aria-labelledby="import-account-mapping-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="import-account-mapping-heading" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Akun sumber dana
            </h3>
            <Link
              href="/accounts"
              className="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Kelola akun
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </Link>
          </div>
          {idrAccounts.length === 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              Belum ada akun IDR aktif. Buat akun terlebih dahulu di halaman Akun sebelum mengonfirmasi impor.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {ACCOUNT_MAPPING_KEYS.map(({ key, label }) => {
              const mapping = findAccountMapping(mappings, key)
              return (
                <div key={key} className="space-y-1">
                  <Label htmlFor={`account-map-${key}`} className="text-xs font-bold text-foreground">
                    {label}
                  </Label>
                  <select
                    id={`account-map-${key}`}
                    value={mapping?.accountId ?? ''}
                    disabled={disabled}
                    onChange={(event) => {
                      const accountId = event.target.value
                      if (!accountId) {
                        onRemove('account', key)
                        return
                      }
                      onUpsert({ kind: 'account', key, accountId })
                    }}
                    className="h-11 w-full rounded-lg border border-slate-200 bg-card px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">Belum dipetakan</option>
                    {idrAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.display_name}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="import-topup-mapping-heading">
          <h3 id="import-topup-mapping-heading" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Sumber top up (&quot;Via ...&quot;)
          </h3>
          {topupKeys.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 p-3 text-xs text-muted-foreground">
              Isi Sumber &quot;Via&quot; pada baris top up (per baris atau massal) untuk memetakannya ke akun.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {topupKeys.map(([normalizedKey, displayValue]) => {
                const mapping = mappings.find(
                  (item) => item.kind === 'topup_source' && item.key === normalizedKey
                )
                return (
                  <div key={normalizedKey} className="space-y-1">
                    <Label htmlFor={`topup-map-${normalizedKey}`} className="text-xs font-bold text-foreground">
                      {displayValue}
                    </Label>
                    <select
                      id={`topup-map-${normalizedKey}`}
                      value={mapping ? mapping.accountId ?? '__own__' : ''}
                      disabled={disabled}
                      onChange={(event) => {
                        const value = event.target.value
                        if (!value) {
                          onRemove('topup_source', normalizedKey)
                          return
                        }
                        if (value === '__own__') {
                          onUpsert({ kind: 'topup_source', key: normalizedKey })
                          return
                        }
                        onUpsert({ kind: 'topup_source', key: normalizedKey, accountId: value })
                      }}
                      className="h-11 w-full rounded-lg border border-slate-200 bg-card px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="">Belum dipetakan (satu sisi)</option>
                      <option value="__own__">Milik sendiri tanpa akun (perantara, mis. Flip)</option>
                      {idrAccounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.display_name}
                        </option>
                      ))}
                    </select>
                    {mapping && (
                      <p className="text-[11px] text-muted-foreground">
                        {mapping.accountId
                          ? `Akun: ${accountLabel(mapping.accountId)}`
                          : 'Milik sendiri tanpa akun (satu sisi transfer)'}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>

        <details className="rounded-lg border border-slate-200 p-3" open={mappedMerchantCount > 0}>
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Kategori merchant ({mappedMerchantCount} dari {titles.length} judul terpetakan)
          </summary>
          <div className="mt-3 space-y-3">
            <Input
              type="search"
              aria-label="Cari judul merchant"
              placeholder="Cari judul merchant..."
              value={titleQuery}
              onChange={(event) => setTitleQuery(event.target.value)}
              className="h-11 rounded-lg border-slate-200"
            />
            {titles.length === 0 ? (
              <p className="text-xs text-muted-foreground">Belum ada judul transaksi dari pratinjau.</p>
            ) : filteredTitles.length === 0 ? (
              <p className="text-xs text-muted-foreground">Tidak ada judul yang cocok.</p>
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {filteredTitles.map((entry) => (
                  <MerchantRow
                    key={entry.title}
                    title={entry.title}
                    count={entry.count}
                    mapping={mappings.find(
                      (mapping) =>
                        mapping.kind === 'merchant_category' &&
                        mapping.key === normalizeMappingKey(entry.title)
                    )}
                    disabled={disabled}
                    onUpsert={onUpsert}
                    onRemove={onRemove}
                  />
                ))}
              </div>
            )}
          </div>
        </details>
      </CardContent>
    </Card>
  )
}
