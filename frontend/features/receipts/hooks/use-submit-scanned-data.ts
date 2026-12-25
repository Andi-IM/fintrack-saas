import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { saveReceipt } from '@/features/receipts/actions/receipts'
import { saveBankStatement } from '@/features/bank-statements/actions/statements'
import {
  BankStatementScanPayload,
  ReceiptScanPayload,
  mapBankStatementResultToPayload,
  mapReceiptResultToPayload,
} from '../utils/scan-mapper'

const POST_SAVE_REDIRECTS = {
  Receipt: '/receipts',
  BankStatement: '/statements',
} as const

const GENERIC_SAVE_ERROR = 'Failed to save data. Please try again.'
const AMBIGUOUS_EDIT_ERROR =
  'Status simpan sebelumnya belum pasti. Coba simpan ulang tanpa mengubah data, atau muat ulang halaman.'
const REQUEST_REMOVED_ERROR =
  'Simpan sebelumnya dibatalkan karena datanya sudah dihapus. Tekan Simpan sekali lagi untuk menyimpan sebagai data baru.'

type StatementPayload = BankStatementScanPayload & { accountId: string }

function reviewFingerprint(scanResult: unknown, file: File): string {
  return JSON.stringify({ scanResult, file: `${file.name}:${file.size}:${file.lastModified}` })
}

export function useSubmitScannedData(scanContext: 'Receipt' | 'BankStatement') {
  const router = useRouter()
  const {
    fileToScan,
    scanResult,
    resetScan,
  } = useScanStore()

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // Synchronous guard: `saving` state only updates after a render, so a fast
  // double click could otherwise fire two saves.
  const inFlight = useRef(false)
  // One idempotency key (and the exact payload it describes) per reviewed
  // session: retries reuse both so a lost response cannot create duplicates;
  // a changed payload after a definitive failure starts a fresh key.
  const requestSession = useRef<{
    requestId: string
    fingerprint: string
    ambiguous: boolean
    receiptPayload?: ReceiptScanPayload
    statementPayload?: StatementPayload
  } | null>(null)

  const handleSaveScannedItems = async () => {
    if (inFlight.current) return
    if (!scanResult || !fileToScan) return
    if (scanContext === 'BankStatement' && !scanResult.accountId) {
      // Keep the review form open (status stays 'success') so the user can
      // pick or create the account instead of losing the extraction.
      setSaveError('Pilih akun bank yang sudah ada atau buat akun baru dulu — statement tidak dapat disimpan tanpa akun.')
      return
    }

    const fingerprint = reviewFingerprint(scanResult, fileToScan)

    let session = requestSession.current
    if (session && session.fingerprint !== fingerprint) {
      if (session.ambiguous) {
        setSaveError(AMBIGUOUS_EDIT_ERROR)
        return
      }
      session = null
    }
    if (!session) {
      const requestId = crypto.randomUUID()
      session = { requestId, fingerprint, ambiguous: false }
      if (scanContext === 'Receipt') {
        session.receiptPayload = mapReceiptResultToPayload(scanResult, fileToScan, requestId)
      } else {
        session.statementPayload = {
          ...mapBankStatementResultToPayload(scanResult, fileToScan, requestId),
          accountId: scanResult.accountId as string,
        }
      }
      requestSession.current = session
    }

    inFlight.current = true
    setSaving(true)
    setSaveError(null)

    try {
      const result = scanContext === 'Receipt'
        ? await saveReceipt(session.receiptPayload!)
        : await saveBankStatement(session.statementPayload!)
      if (!result.success && result.requestRemoved) {
        // The key can never commit again, so the next save must start a new request. The review stays mounted.
        requestSession.current = null
        setSaveError(REQUEST_REMOVED_ERROR)
        return
      }
      if (!result.success) {
        // Review stays mounted with the same file, items and account. An unknown outcome keeps the
        // key so the retry replays the same request instead of creating a second record.
        session.ambiguous = result.unknownOutcome === true
        setSaveError(result.unknownOutcome ? AMBIGUOUS_EDIT_ERROR : result.error || GENERIC_SAVE_ERROR)
        return
      }

      // Only after a confirmed commit: clear the review and leave the page.
      requestSession.current = null
      resetScan()
      router.push(POST_SAVE_REDIRECTS[scanContext])
    } catch {
      // The request may have committed before the connection failed; keep the
      // key so a retry of the same payload is idempotent.
      session.ambiguous = true
      setSaveError(GENERIC_SAVE_ERROR)
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return {
    handleSaveScannedItems,
    saving,
    saveError,
  }
}
