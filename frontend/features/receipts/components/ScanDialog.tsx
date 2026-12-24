'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { useDropzone, type FileRejection } from 'react-dropzone'
import { UploadCloud, Sparkles, AlertCircle } from 'lucide-react'
import { compressImageIfNeeded } from '@/lib/ocr/compress-image'
import { Button } from "@/components/ui/button"
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { useOcrScanner } from '@/features/receipts/hooks/use-ocr-scanner'
import { isStatementReaderPilotAvailable } from '@/features/receipts/actions/statement-reader'
import { ScanProgressIndicator } from './ScanProgressIndicator'
import { ReceiptReviewForm } from './ReceiptReviewForm'
import { BankStatementReviewForm } from './BankStatementReviewForm'
import { cn } from '@/lib/utils'
import { Account } from '@/lib/repositories/types'

/** Server OCR trust boundary (lib/ocr/request-guards.ts). */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
/** Images above this are re-encoded by compressImageIfNeeded; PDFs are never compressed. */
const IMAGE_COMPRESS_TARGET_BYTES = 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png']
const PDF_TYPE = 'application/pdf'

export function ScanDialog({ scanContext, accounts = [] }: { scanContext: 'Receipt' | 'BankStatement'; accounts?: Account[] }) {
  const {
    fileToScan,
    scanStatus,
    pilotJobPhase,
    pilotStartedAt,
    scanResult,
    errorMessage,
    setFileToScan,
    setScanStatus,
    setScanResult,
    setErrorMessage,
  } = useScanStore()

  const { handleProcessScan, handleProcessPilotScan } = useOcrScanner(scanContext)
  const [pilotAvailable, setPilotAvailable] = useState(false)
  const [pilotElapsedSeconds, setPilotElapsedSeconds] = useState(0)

  // Tick the elapsed timer while a pilot job is queued or being read, so the
  // waiting state visibly progresses instead of looking stuck.
  useEffect(() => {
    if (scanStatus !== 'waiting' || pilotStartedAt === null) return
    const update = () =>
      setPilotElapsedSeconds(Math.max(0, Math.floor((Date.now() - pilotStartedAt) / 1000)))
    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [scanStatus, pilotStartedAt])

  // ADR-094 pilot is opt-in per account (server-side allowlist). When it is
  // off, this stays false and the dialog behaves exactly as before.
  useEffect(() => {
    if (scanContext !== 'BankStatement') return
    let cancelled = false
    isStatementReaderPilotAvailable()
      .then((result) => {
        if (!cancelled) setPilotAvailable(result.success && result.data?.available === true)
      })
      .catch(() => {
        if (!cancelled) setPilotAvailable(false)
      })
    return () => {
      cancelled = true
    }
  }, [scanContext])

  const rejectFile = useCallback((message: string) => {
    setErrorMessage(message)
    setScanStatus('error')
    setFileToScan(null)
  }, [setErrorMessage, setScanStatus, setFileToScan])

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const original = acceptedFiles[0]
    if (!original) return

    if (original.type === PDF_TYPE) {
      if (scanContext !== 'BankStatement') {
        rejectFile('PDF is only supported for bank statements. Upload a JPG or PNG image.')
        return
      }
      if (original.size > MAX_UPLOAD_BYTES) {
        rejectFile('File is larger than the 4 MB limit. PDFs are not compressed.')
        return
      }
      setFileToScan(original)
      setScanStatus('idle')
      setScanResult(null)
      setErrorMessage(null)
      return
    }

    if (!IMAGE_TYPES.includes(original.type)) {
      rejectFile('Unsupported file type. Upload a JPG or PNG image.')
      return
    }

    let file = original
    if (file.size > IMAGE_COMPRESS_TARGET_BYTES) {
      try {
        file = await compressImageIfNeeded(file)
      } catch {
        rejectFile('Image could not be prepared for upload. Try another file.')
        return
      }
    }

    // Re-validate after compression: the server enforces the same 4 MB limit.
    if (file.size > MAX_UPLOAD_BYTES) {
      rejectFile('File is larger than the 4 MB limit even after compression. Try a smaller image.')
      return
    }

    setFileToScan(file)
    setScanStatus('idle')
    setScanResult(null)
    setErrorMessage(null)
  }, [rejectFile, scanContext, setErrorMessage, setScanStatus, setFileToScan, setScanResult])

  const onDropRejected = useCallback((rejections: FileRejection[]) => {
    const code = rejections[0]?.errors?.[0]?.code
    if (code === 'file-invalid-type') {
      rejectFile(
        scanContext === 'BankStatement'
          ? 'Unsupported file type. Upload a JPG or PNG image, or a PDF statement.'
          : 'Unsupported file type. Upload a JPG or PNG image.'
      )
      return
    }
    if (code === 'file-too-large') {
      rejectFile('File is larger than the 4 MB limit.')
      return
    }
    if (code === 'too-many-files') {
      rejectFile('Only one file can be uploaded at a time.')
      return
    }
    rejectFile('This file cannot be uploaded.')
  }, [rejectFile, scanContext])

  const accept = useMemo<Record<string, string[]>>(() => {
    const base: Record<string, string[]> = { 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'] }
    if (scanContext === 'BankStatement') base[PDF_TYPE] = ['.pdf']
    return base
  }, [scanContext])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    onDropRejected,
    accept,
    maxFiles: 1,
    maxSize: MAX_UPLOAD_BYTES,
  })

  return (
    <Card className="shadow-sm border-border rounded-xl bg-gradient-to-br from-indigo-500/10 to-card flex-1 overflow-hidden">
      <div className="absolute top-0 left-0 w-full h-1 bg-indigo-500/100"></div>
      <CardHeader className="pb-4">
        <div className="flex items-center gap-2 mb-1">
          <Sparkles className="w-5 h-5 text-indigo-500" />
          <CardTitle className="text-lg font-bold text-foreground">
            {scanContext === 'Receipt' ? 'Smart Receipt Scanner' : 'Bank Statement AI'}
          </CardTitle>
        </div>
        <CardDescription className="text-muted-foreground font-medium">
          {scanContext === 'Receipt' 
            ? 'Upload a receipt and let our AI extract the total and items instantly.' 
            : 'Upload a PDF statement to automatically categorize multiple transactions.'}
        </CardDescription>
      </CardHeader>
      
      <CardContent className="space-y-4">
        {!fileToScan && (
          <div 
            {...getRootProps()} 
            className={cn("border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all duration-200 ease-in-out",
              isDragActive ? 'border-indigo-500 bg-indigo-500/100/15 shadow-inner' : 'border-indigo-500/30 hover:border-indigo-400 hover:bg-indigo-500/100/10 bg-card/50')}
            role="button"
            aria-label={`Upload ${scanContext === 'Receipt' ? 'receipt image' : 'PDF statement'}`}
            tabIndex={0}
          >
            <input {...getInputProps()} />
            <div className="bg-indigo-500/100/15 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 group-hover:scale-110 transition-transform">
              <UploadCloud className="w-8 h-8 text-indigo-500" aria-hidden="true" />
            </div>
            <p className="text-sm font-bold tracking-tight text-foreground mb-1">
              Drag & drop your {scanContext === 'Receipt' ? 'receipt image' : 'PDF statement'} here
            </p>
          </div>
        )}

        {!fileToScan && (
          <div className="bg-amber-500/100/10 border border-amber-500/30 rounded-xl p-3.5 flex items-start gap-2.5 shadow-sm text-left">
            <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
            <div className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed font-semibold">
              <p className="font-bold text-amber-950 mb-0.5">Info Unggah PDF (OCR.space API):</p>
              <ul className="list-disc pl-4 space-y-0.5 text-amber-800 dark:text-amber-300/90 font-medium">
                <li>JPG atau PNG, dikompresi ke target <strong>1 MB</strong>; PDF tidak dikompres</li>
                <li>Ukuran file maksimal: <strong>4 MB</strong></li>
                <li>Maksimal halaman: <strong>3 Halaman</strong></li>
              </ul>
            </div>
          </div>
        )}

        {fileToScan && scanStatus === 'idle' && (
          <div className="bg-card text-card-foreground border border-border rounded-xl p-4 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="bg-indigo-500/100/15 p-2 rounded-lg">
                <FileText className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div className="flex-1 overflow-hidden">
                <p className="text-sm font-bold text-foreground truncate">{fileToScan.name}</p>
                <p className="text-xs text-muted-foreground">{(fileToScan.size / 1024).toFixed(0)} KB</p>
              </div>
              <Button size="sm" variant="ghost" className="text-rose-500 hover:text-rose-700 hover:bg-rose-500/100/10" onClick={() => setFileToScan(null)}>
                Remove
              </Button>
            </div>
            <Button onClick={handleProcessScan} className="w-full mt-4 bg-indigo-600 text-white hover:bg-indigo-700 font-bold shadow-md shadow-indigo-200">
              <Sparkles className="w-4 h-4 mr-2" /> Extract with AI
            </Button>
            {scanContext === 'BankStatement' && pilotAvailable && (
              <Button
                onClick={handleProcessPilotScan}
                variant="outline"
                className="w-full mt-2 font-bold border-indigo-500/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/100/10"
              >
                Baca via Statement Reader (pilot, asinkron)
              </Button>
            )}
          </div>
        )}

        {scanStatus === 'waiting' && (
          <div
            className="bg-card text-card-foreground border border-border rounded-xl p-6 text-center space-y-2 shadow-sm"
            role="status"
            aria-live="polite"
            aria-label="Waiting for statement reader"
          >
            <p className="text-sm font-bold text-foreground">
              {pilotJobPhase === 'reading'
                ? 'Sedang dibaca…'
                : 'Mengantre di Statement Reader…'}
            </p>
            <p className="text-xs text-muted-foreground">
              {pilotJobPhase === 'reading'
                ? 'E-statement sudah diambil dan sedang dibaca. Hasil review akan muncul di halaman ini begitu selesai; jangan tutup tab ini.'
                : 'Job sudah terkirim dan menunggu diambil pembaca. Status akan berubah begitu pembacaan dimulai; jangan tutup tab ini.'}
            </p>
            <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400" aria-label="Elapsed time">
              {Math.floor(pilotElapsedSeconds / 60)}:
              {String(pilotElapsedSeconds % 60).padStart(2, '0')} berjalan
            </p>
          </div>
        )}

        {(scanStatus === 'scanning' || scanStatus === 'error') && (
          <ScanProgressIndicator
            scanStatus={scanStatus}
            errorMessage={errorMessage}
            onRetry={() => setScanStatus('idle')}
          />
        )}

        {scanStatus === 'success' && scanResult && (
          scanContext === 'Receipt' ? <ReceiptReviewForm accounts={accounts} /> : <BankStatementReviewForm accounts={accounts.filter((account) => account.type === 'bank')} />
        )}
      </CardContent>
    </Card>
  )
}

function FileText({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/><line x1="10" x2="8" y1="9" y2="9"/></svg>
  )
}
