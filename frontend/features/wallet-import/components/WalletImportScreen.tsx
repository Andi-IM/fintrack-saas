'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { CheckCircle2, Loader2, RefreshCw, Upload, XCircle } from 'lucide-react'
import type { Account } from '@/lib/repositories/types'
import type {
  CommitWalletImportPayload,
  Mapping,
  MappingKind,
  Overrides,
  PreviewOutcome,
  PreviewResult,
  WalletImportDisposition,
} from '@/features/wallet-import/types'
import { useEvidenceFileSelection } from '@/features/wallet-import/hooks/use-file-hash'
import { useWalletImportPreview } from '@/features/wallet-import/hooks/use-wallet-import-preview'
import { useWalletImportCommit, type CommitTask } from '@/features/wallet-import/hooks/use-wallet-import-commit'
import {
  deleteWalletMapping,
  listWalletMappings,
} from '@/features/wallet-import/actions/wallet-import'
import { ImportFilePicker } from './ImportFilePicker'
import { ImportSummary } from './ImportSummary'
import { ImportMappingPanel } from './ImportMappingPanel'
import { ImportPreviewList } from './ImportPreviewList'
import { ImportItemEditor } from './ImportItemEditor'
import { normalizeMappingKey } from '@/lib/wallet-import/constants'
import { cleanOverrides } from './import-helpers'

export interface WalletImportScreenProps {
  accounts: Account[]
}

interface TsvCache {
  indexTsv: string
  methodTsv: string
}

const COMMITTABLE_OUTCOMES: PreviewOutcome[] = ['post', 'evidence_only', 'needs_review']

function mergeMappings(previous: Mapping[], saved: Mapping[]): Mapping[] {
  if (saved.length === 0) return previous
  if (previous.length === 0) return saved
  const merged = new Map(
    previous.map((mapping) => [`${mapping.kind}:${mapping.key}`, mapping])
  )
  for (const mapping of saved) {
    const mapKey = `${mapping.kind}:${mapping.key}`
    if (!merged.has(mapKey)) merged.set(mapKey, mapping)
  }
  return [...merged.values()]
}

export function WalletImportScreen({ accounts }: WalletImportScreenProps) {
  const router = useRouter()
  const evidence = useEvidenceFileSelection()
  const previewHook = useWalletImportPreview()
  const commit = useWalletImportCommit()

  const [indexFile, setIndexFile] = useState<File | null>(null)
  const [methodFile, setMethodFile] = useState<File | null>(null)
  const [tsvCache, setTsvCache] = useState<TsvCache | null>(null)
  const [phase, setPhase] = useState<'setup' | 'preview'>('setup')
  const [setupError, setSetupError] = useState<string | null>(null)
  const [mappings, setMappings] = useState<Mapping[]>([])
  const [mappingError, setMappingError] = useState<string | null>(null)
  const [mappingLoadError, setMappingLoadError] = useState<string | null>(null)
  const [mappingBusy, setMappingBusy] = useState(false)
  const [overrides, setOverrides] = useState<Record<string, Overrides>>({})
  const [activeOutcome, setActiveOutcome] = useState<PreviewOutcome | 'all'>('all')
  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(new Set())
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null)
  const [dirtyToken, setDirtyToken] = useState(0)
  const [commitActive, setCommitActive] = useState(false)
  const [commitTasks, setCommitTasks] = useState<CommitTask[]>([])
  const [evidenceMetaSnapshot, setEvidenceMetaSnapshot] = useState(evidence.metaList)

  const preview = previewHook.preview
  const previewItems = useMemo(() => preview?.items ?? [], [preview])

  if (evidenceMetaSnapshot !== evidence.metaList) {
    setEvidenceMetaSnapshot(evidence.metaList)
    setDirtyToken((value) => value + 1)
  }

  const previewStale =
    dirtyToken > 0 ||
    Boolean(previewHook.error) ||
    mappingBusy ||
    Boolean(mappingError) ||
    Boolean(mappingLoadError)

  useEffect(() => {
    let cancelled = false
    void listWalletMappings()
      .then((response) => {
        if (cancelled) return
        if (!response.success) {
          setMappingLoadError(response.error || 'Gagal memuat pemetaan tersimpan.')
          return
        }
        const saved = response.data ?? []
        setMappings((previous) => mergeMappings(previous, saved))
        setMappingLoadError(null)
      })
      .catch(() => {
        if (!cancelled) setMappingLoadError('Gagal memuat pemetaan tersimpan.')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const reloadMappings = async (): Promise<Mapping[] | null> => {
    try {
      const response = await listWalletMappings()
      if (!response.success) {
        setMappingLoadError(response.error || 'Gagal memuat pemetaan tersimpan.')
        return null
      }
      const merged = mergeMappings(mappings, response.data ?? [])
      setMappings(merged)
      setMappingLoadError(null)
      return merged
    } catch {
      setMappingLoadError('Gagal memuat pemetaan tersimpan.')
      return null
    }
  }

  const buildPreviewInput = () => {
    if (!tsvCache) return null
    return {
      indexTsv: tsvCache.indexTsv,
      methodTsv: tsvCache.methodTsv,
      files: evidence.metaList,
      mappings,
      overrides,
    }
  }

  useEffect(() => {
    if (phase !== 'preview' || dirtyToken === 0 || commitActive || evidence.hashing) return
    const input = buildPreviewInput()
    if (!input) return
    const token = dirtyToken
    const timer = setTimeout(() => {
      void previewHook.run(input).then((result) => {
        if (result) {
          setDirtyToken((current) => (current === token ? 0 : current))
        }
      })
    }, 700)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyToken, phase, commitActive, evidence.hashing])

  const resetForNewFiles = () => {
    previewHook.reset()
    commit.reset()
    setTsvCache(null)
    setPhase('setup')
    setSetupError(null)
    setOverrides({})
    setActiveOutcome('all')
    setSelectedRowKeys(new Set())
    setEditingRowKey(null)
    setDirtyToken(0)
    setCommitActive(false)
    setCommitTasks([])
  }

  const handleIndexFileChange = (file: File | null) => {
    resetForNewFiles()
    setIndexFile(file)
  }

  const handleMethodFileChange = (file: File | null) => {
    resetForNewFiles()
    setMethodFile(file)
  }

  const handleEvidenceSelect = (files: File[]) => {
    resetForNewFiles()
    evidence.selectFiles(files)
  }

  const handleNewPackage = () => {
    resetForNewFiles()
    setIndexFile(null)
    setMethodFile(null)
    evidence.reset()
  }

  const handlePreview = async () => {
    if (!indexFile || !methodFile) {
      setSetupError('Pilih index.tsv dan jenis_pembayaran_bukti.tsv terlebih dahulu.')
      return
    }
    if (evidence.hashing) {
      setSetupError('Tunggu proses hashing screenshot selesai.')
      return
    }
    setSetupError(null)
    let indexTsv: string
    let methodTsv: string
    try {
      ;[indexTsv, methodTsv] = await Promise.all([indexFile.text(), methodFile.text()])
    } catch {
      setSetupError('Gagal membaca file TSV. Pastikan file teks valid dan dapat diakses.')
      return
    }
    const cache: TsvCache = { indexTsv, methodTsv }
    setTsvCache(cache)
    setDirtyToken(0)
    const result = await previewHook.run({
      indexTsv,
      methodTsv,
      files: evidence.metaList,
      mappings,
      overrides,
    })
    if (result) {
      setPhase('preview')
    }
  }

  const handleRefreshPreview = async () => {
    const input = buildPreviewInput()
    if (!input) return
    setMappingError(null)
    const loadedMappings = await reloadMappings()
    const token = dirtyToken
    const result = await previewHook.run({
      ...input,
      mappings: loadedMappings ?? input.mappings,
    })
    if (result) {
      setDirtyToken((current) => (current === token ? 0 : current))
    }
  }

  const upsertMapping = (mapping: Mapping) => {
    setMappingError(null)
    setMappings((previous) => {
      const index = previous.findIndex(
        (item) => item.kind === mapping.kind && item.key === mapping.key
      )
      if (index === -1) return [...previous, mapping]
      const next = [...previous]
      next[index] = mapping
      return next
    })
    setDirtyToken((value) => value + 1)
  }

  const removeMapping = async (kind: MappingKind, key: string) => {
    if (mappingBusy) return
    setMappingError(null)
    setMappingBusy(true)
    try {
      const response = await deleteWalletMapping({ kind, key })
      if (!response.success) {
        setMappingError(response.error || 'Gagal menghapus pemetaan.')
        setDirtyToken((value) => value + 1)
        return
      }
      setMappings((previous) =>
        previous.filter((item) => !(item.kind === kind && item.key === key))
      )
      setDirtyToken((value) => value + 1)
    } catch {
      setMappingError('Gagal menghapus pemetaan. Coba lagi.')
      setDirtyToken((value) => value + 1)
    } finally {
      setMappingBusy(false)
    }
  }

  const updateOverride = (rowKey: string, next: Overrides | null) => {
    setOverrides((previous) => {
      const copy = { ...previous }
      if (!next) {
        delete copy[rowKey]
      } else {
        const cleaned = cleanOverrides(next)
        if (Object.keys(cleaned).length === 0) delete copy[rowKey]
        else copy[rowKey] = cleaned
      }
      return copy
    })
    setDirtyToken((value) => value + 1)
  }

  const handleBulkVia = (rowKeys: string[], value: string) => {
    setOverrides((previous) => {
      const next = { ...previous }
      for (const rowKey of rowKeys) {
        next[rowKey] = cleanOverrides({ ...(previous[rowKey] ?? {}), viaSource: value })
      }
      return next
    })
    setDirtyToken((value) => value + 1)
  }

  const handleBulkDisposition = (rowKeys: string[], disposition: WalletImportDisposition) => {
    setOverrides((previous) => {
      const next = { ...previous }
      for (const rowKey of rowKeys) {
        next[rowKey] = cleanOverrides({ ...(previous[rowKey] ?? {}), disposition })
      }
      return next
    })
    setDirtyToken((value) => value + 1)
  }

  const titles = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of previewItems) {
      const title = item.raw.title?.trim()
      if (!title) continue
      counts.set(title, (counts.get(title) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([title, count]) => ({ title, count }))
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
  }, [previewItems])

  const viaSources = useMemo(() => {
    const seen = new Map<string, string>()
    for (const override of Object.values(overrides)) {
      const value = override.viaSource?.trim()
      if (!value) continue
      const key = normalizeMappingKey(value)
      if (!seen.has(key)) seen.set(key, value)
    }
    return [...seen.values()]
  }, [overrides])

  const buildCommitTasks = (result: PreviewResult): CommitTask[] => {
    const fileBySha = new Map<string, File>()
    for (const entry of evidence.entries) {
      if (entry.meta) fileBySha.set(entry.meta.sha256, entry.file)
    }
    return result.items
      .filter((item) => COMMITTABLE_OUTCOMES.includes(item.outcome))
      .map((item) => {
        const base = cleanOverrides(overrides[item.rowKey] ?? {})
        const links = {
          ...(item.suggestedLinks ?? {}),
          ...(base.links ?? {}),
        }
        const hasLinks = Object.keys(links).length > 0
        const effectiveOverrides: Overrides = hasLinks ? { ...base, links } : base
        const payload: CommitWalletImportPayload = {
          raw: item.raw,
          overrides: effectiveOverrides,
          fileSha256: item.file?.sha256 ?? null,
          ...(hasLinks ? { links } : {}),
        }
        const file = item.file ? fileBySha.get(item.file.sha256) ?? null : null
        return {
          rowKey: item.rowKey,
          label: `${item.raw.title || 'Tanpa judul'} (baris ${item.raw.rowNo})`,
          payload,
          file,
        }
      })
  }

  const committableCount = previewItems.filter((item) =>
    COMMITTABLE_OUTCOMES.includes(item.outcome)
  ).length

  const handleConfirm = async () => {
    if (commit.running || previewHook.pending || previewStale || !preview) return
    const tasks = buildCommitTasks(preview)
    if (tasks.length === 0) {
      setSetupError('Tidak ada bukti yang perlu diimpor dari pratinjau ini.')
      return
    }
    setSetupError(null)
    setCommitTasks(tasks)
    setCommitActive(true)
    await commit.start(tasks, mappings)
    router.refresh()
    const refreshInput = buildPreviewInput()
    if (refreshInput) {
      void previewHook.run(refreshInput)
    }
  }

  const handleResumeFailed = async () => {
    await commit.resumeFailed()
    router.refresh()
  }

  const editingItem = editingRowKey
    ? previewItems.find((item) => item.rowKey === editingRowKey) ?? null
    : null

  const disabled = commit.running || commitActive

  const doneCount = commitTasks.filter(
    (task) => commit.states[task.rowKey]?.status === 'done'
  ).length
  const errorTasks = commitTasks.filter(
    (task) => commit.states[task.rowKey]?.status === 'error'
  )
  const queuedCount = commitTasks.filter((task) => {
    const status = commit.states[task.rowKey]?.status
    return status === 'queued' || status === 'running'
  }).length
  const failedCount = errorTasks.length
  const processedCount = doneCount + failedCount
  const currentTask = commitTasks.find((task) => task.rowKey === commit.currentRowKey)
  const commitProgressPercent =
    commitTasks.length > 0 ? Math.round((processedCount / commitTasks.length) * 100) : 0

  return (
    <div className="space-y-6">
      <ImportFilePicker
        indexFile={indexFile}
        methodFile={methodFile}
        evidence={{ ...evidence, selectFiles: handleEvidenceSelect }}
        disabled={disabled || commit.running}
        onIndexFileChange={handleIndexFileChange}
        onMethodFileChange={handleMethodFileChange}
      />

      {phase === 'setup' || !preview ? (
        <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
          <CardContent className="space-y-3 pt-6">
            {setupError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                {setupError}
              </p>
            )}
            {previewHook.error && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                {previewHook.error}
              </p>
            )}
            {mappingLoadError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                {mappingLoadError}
              </p>
            )}
            <Button
              type="button"
              onClick={handlePreview}
              disabled={
                !indexFile ||
                !methodFile ||
                evidence.hashing ||
                previewHook.pending ||
                commit.running
              }
              className="w-full bg-indigo-600 text-white hover:bg-indigo-700 sm:w-auto"
            >
              {previewHook.pending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="h-4 w-4" aria-hidden="true" />
              )}
              {previewHook.pending ? 'Menyiapkan pratinjau...' : 'Buat pratinjau (belum menyimpan apa pun)'}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
            <CardHeader className="border-b border-slate-100 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle as="h2" className="text-base font-bold text-foreground">
                    3. Pratinjau hasil
                  </CardTitle>
                  <CardDescription>
                    {previewHook.pending
                      ? 'Memperbarui pratinjau setelah koreksi...'
                      : previewStale
                        ? 'Pratinjau perlu diperbarui sebelum konfirmasi.'
                        : 'Koreksi baris atau massal sebelum konfirmasi. Belum ada data yang tersimpan.'}
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRefreshPreview}
                  disabled={previewHook.pending || commit.running || commitActive}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${previewHook.pending ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Perbarui pratinjau
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 pt-6">
              {previewHook.error && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                  {previewHook.error}
                </p>
              )}
              {mappingLoadError && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                  {mappingLoadError}
                </p>
              )}
              {setupError && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                  {setupError}
                </p>
              )}
              <ImportSummary
                counts={preview.counts}
                totalItems={preview.items.length}
                activeOutcome={activeOutcome}
                onSelectOutcome={setActiveOutcome}
                warnings={preview.warnings}
                unmatchedFiles={preview.unmatchedFiles}
                balanceImpact={preview.balanceImpact}
              />
            </CardContent>
          </Card>

          <ImportMappingPanel
            mappings={mappings}
            accounts={accounts}
            titles={titles}
            viaSources={viaSources}
            disabled={disabled || mappingBusy}
            error={mappingError}
            onUpsert={upsertMapping}
            onRemove={(kind, key) => {
              void removeMapping(kind, key)
            }}
          />

          <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
            <CardHeader className="border-b border-slate-100 pb-4">
              <CardTitle as="h2" className="text-base font-bold text-foreground">
                4. Daftar bukti ({previewItems.length})
              </CardTitle>
              <CardDescription>
                Pilih beberapa baris untuk koreksi massal, atau buka Koreksi untuk mengubah klasifikasi,
                sumber &quot;Via&quot;, porsi Rupiah, tanggal, kategori, dan penautan mutasi.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-6">
              <ImportPreviewList
                items={
                  activeOutcome === 'all'
                    ? previewItems
                    : previewItems.filter((item) => item.outcome === activeOutcome)
                }
                overrides={overrides}
                accounts={accounts}
                selectedRowKeys={selectedRowKeys}
                disabled={disabled}
                onToggleRow={(rowKey) => {
                  setSelectedRowKeys((previous) => {
                    const next = new Set(previous)
                    if (next.has(rowKey)) next.delete(rowKey)
                    else next.add(rowKey)
                    return next
                  })
                }}
                onSelectRows={(rowKeys) => setSelectedRowKeys(new Set(rowKeys))}
                onClearSelection={() => setSelectedRowKeys(new Set())}
                onBulkApplyVia={handleBulkVia}
                onBulkApplyDisposition={handleBulkDisposition}
                onOpenEditor={setEditingRowKey}
              />
            </CardContent>
          </Card>

          <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
            <CardHeader className="border-b border-slate-100 pb-4">
              <CardTitle as="h2" className="text-base font-bold text-foreground">
                5. Konfirmasi impor
              </CardTitle>
              <CardDescription>
                Server mengklasifikasi ulang dari data mentah, koreksi, dan pemetaan tersimpan. Impor berjalan
                satu per satu dan aman diulang bila terputus.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-6">
              {!commitActive ? (
                <>
                  <p className="text-sm text-foreground">
                    Akan diproses: <strong>{committableCount}</strong> bukti (
                    {preview.counts.post} dibukukan, {preview.counts.evidenceOnly} bukti saja,{' '}
                    {preview.counts.needsReview} perlu ditinjau). Dilewati:{' '}
                    {preview.counts.alreadyImported} sudah tercatat, {preview.counts.conflict} konflik,{' '}
                    {preview.counts.invalid} tidak valid.
                  </p>
                  {preview.counts.alreadyImported > 0 && (
                    <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
                      Bukti yang sudah tercatat tidak akan dibukukan ulang. Ini termasuk melanjutkan impor
                      setelah terputus.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      onClick={handleConfirm}
                      disabled={
                        commit.running ||
                        previewHook.pending ||
                        previewStale ||
                        evidence.hashing ||
                        committableCount === 0
                      }
                      className="bg-indigo-600 text-white hover:bg-indigo-700"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      Konfirmasi impor {committableCount} bukti
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleNewPackage}
                      disabled={commit.running}
                    >
                      Pilih ulang paket berkas
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-4">
                  {commit.saveError && (
                    <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">
                      Gagal menyimpan pemetaan: {commit.saveError}
                    </p>
                  )}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-bold text-foreground">
                        {commit.running
                          ? `Menyimpan ${processedCount}/${commitTasks.length} bukti...`
                          : `Selesai diproses: ${processedCount}/${commitTasks.length} bukti`}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {doneCount} berhasil · {failedCount} gagal
                        {queuedCount > 0 && !commit.running ? ` · ${queuedCount} tertunda` : ''}
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Progres konfirmasi impor"
                      aria-valuemin={0}
                      aria-valuemax={commitTasks.length}
                      aria-valuenow={processedCount}
                      className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
                    >
                      <div
                        className="h-full rounded-full bg-indigo-600 transition-all"
                        style={{ width: `${commitProgressPercent}%` }}
                      />
                    </div>
                    {currentTask && commit.running && (
                      <p className="text-xs text-muted-foreground" aria-live="polite">
                        Sedang menyimpan: {currentTask.label}
                      </p>
                    )}
                  </div>

                  {errorTasks.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                      <p className="flex items-center gap-1 font-bold">
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Bukti yang gagal (aman diulang):
                      </p>
                      <ul className="max-h-40 space-y-1 overflow-y-auto">
                        {errorTasks.slice(0, 20).map((task) => {
                          const state = commit.states[task.rowKey]
                          return (
                            <li key={task.rowKey}>
                              {task.label}: {state?.message || 'Gagal menyimpan.'}
                              {state?.unknownOutcome ? ' Hasil belum pasti; ulangi aman.' : ''}
                            </li>
                          )
                        })}
                        {errorTasks.length > 20 && <li>dan {errorTasks.length - 20} bukti lain.</li>}
                      </ul>
                    </div>
                  )}

                  {!commit.running && doneCount === commitTasks.length && commitTasks.length > 0 && (
                    <p className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Semua {doneCount} bukti selesai diproses.
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {commit.running ? (
                      <Button type="button" variant="outline" onClick={commit.stop}>
                        Hentikan setelah baris ini
                      </Button>
                    ) : (
                      <>
                        {(failedCount > 0 || queuedCount > 0) && (
                          <Button
                            type="button"
                            onClick={handleResumeFailed}
                            className="bg-indigo-600 text-white hover:bg-indigo-700"
                          >
                            <RefreshCw className="h-4 w-4" aria-hidden="true" />
                            Lanjutkan yang gagal / tertunda
                          </Button>
                        )}
                        <Button type="button" variant="outline" onClick={handleNewPackage}>
                          Impor paket lain
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {editingItem && (
        <ImportItemEditor
          key={editingRowKey}
          item={editingItem}
          overrides={overrides[editingRowKey ?? '']}
          accounts={accounts}
          saving={previewHook.pending}
          onSave={(rowKey, next) => {
            updateOverride(rowKey, next)
            setEditingRowKey(null)
          }}
          onClose={() => setEditingRowKey(null)}
        />
      )}
    </div>
  )
}
