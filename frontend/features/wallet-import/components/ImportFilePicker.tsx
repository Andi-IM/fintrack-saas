'use client'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { AlertTriangle, FileSpreadsheet, ImageIcon, Loader2, RotateCcw } from 'lucide-react'
import type { EvidenceFileSelection } from '@/features/wallet-import/hooks/use-file-hash'

export interface ImportFilePickerProps {
  indexFile: File | null
  methodFile: File | null
  evidence: EvidenceFileSelection
  disabled?: boolean
  onIndexFileChange: (file: File | null) => void
  onMethodFileChange: (file: File | null) => void
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function ImportFilePicker({
  indexFile,
  methodFile,
  evidence,
  disabled = false,
  onIndexFileChange,
  onMethodFileChange,
}: ImportFilePickerProps) {
  const readyScreenshots = evidence.entries.filter((entry) => entry.meta).length
  const rejectedScreenshots = evidence.entries.filter((entry) => entry.error)
  const progressPercent = evidence.totalToHash > 0
    ? Math.round((evidence.hashedCount / evidence.totalToHash) * 100)
    : 0

  return (
    <Card className="rounded-xl border-slate-200 bg-card shadow-sm">
      <CardHeader className="border-b border-slate-100 pb-4">
        <CardTitle as="h2" className="text-base font-bold text-foreground">
          1. Pilih berkas impor
        </CardTitle>
        <CardDescription>
          Pilih dua TSV dan paket screenshot GoPay. Pratinjau tidak menyimpan data atau file apa pun.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6 pt-6">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="wallet-import-index" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
              index.tsv
            </Label>
            <input
              id="wallet-import-index"
              type="file"
              accept=".tsv,text/tab-separated-values,text/plain"
              disabled={disabled}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null
                onIndexFileChange(file)
                event.target.value = ''
              }}
              className="block w-full cursor-pointer rounded-lg border border-slate-200 bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {indexFile ? `${indexFile.name} · ${formatFileSize(indexFile.size)}` : 'Belum dipilih. Wajib.'}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="wallet-import-method" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
              jenis_pembayaran_bukti.tsv
            </Label>
            <input
              id="wallet-import-method"
              type="file"
              accept=".tsv,text/tab-separated-values,text/plain"
              disabled={disabled}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null
                onMethodFileChange(file)
                event.target.value = ''
              }}
              className="block w-full cursor-pointer rounded-lg border border-slate-200 bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {methodFile ? `${methodFile.name} · ${formatFileSize(methodFile.size)}` : 'Belum dipilih. Wajib, karena memuat status batal dan porsi bayar.'}
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="wallet-import-screenshots" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Paket screenshot bukti
            </Label>
            {evidence.entries.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled || evidence.hashing}
                onClick={evidence.reset}
                className="text-muted-foreground"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Kosongkan pilihan
              </Button>
            )}
          </div>
          <input
            id="wallet-import-screenshots"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
            disabled={disabled}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              evidence.selectFiles(files)
              event.target.value = ''
            }}
            className="block w-full cursor-pointer rounded-lg border border-slate-200 bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
          />
          <p className="text-xs text-muted-foreground">
            Format PNG, JPEG, atau WebP, maksimal 4 MB per file. File di-hash SHA-256 di browser dan tidak dikompres.
          </p>

          {evidence.entries.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:bg-muted/40">
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-foreground">
                <span>
                  {readyScreenshots} screenshot siap
                  {evidence.hashing ? ` · menghitung sidik jari ${evidence.hashedCount}/${evidence.totalToHash}` : ''}
                </span>
                {evidence.hashing ? (
                  <span className="flex items-center gap-1 text-indigo-700">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    Memproses
                  </span>
                ) : null}
              </div>
              {evidence.hashing && (
                <div
                  role="progressbar"
                  aria-label="Progres hashing screenshot"
                  aria-valuemin={0}
                  aria-valuemax={evidence.totalToHash}
                  aria-valuenow={evidence.hashedCount}
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
                >
                  <div
                    className="h-full rounded-full bg-indigo-600 transition-all"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              )}
              {rejectedScreenshots.length > 0 && (
                <div className="mt-3 space-y-1 text-rose-700">
                  <p className="flex items-center gap-1 font-bold">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    {rejectedScreenshots.length} file ditolak
                  </p>
                  <ul className="list-inside list-disc space-y-0.5">
                    {rejectedScreenshots.slice(0, 8).map((entry, index) => (
                      <li key={`${entry.name}-${index}`}>
                        {entry.name}: {entry.error}
                      </li>
                    ))}
                  </ul>
                  {rejectedScreenshots.length > 8 && (
                    <p>dan {rejectedScreenshots.length - 8} file lain.</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <ul className="list-inside list-disc space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-muted-foreground dark:bg-muted/40">
          <li>Zona waktu TSV diasumsikan Asia/Jakarta (WIB).</li>
          <li>Sumber &quot;Via ...&quot; diisi manual di pratinjau; aplikasi tidak menebak dari screenshot.</li>
          <li>Bukti tanpa ID transaksi memakai SHA-256 screenshot; tanpa ID dan tanpa screenshot baris tidak valid.</li>
        </ul>
      </CardContent>
    </Card>
  )
}
