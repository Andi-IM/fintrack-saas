import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { saveReceipt } from '@/features/receipts/actions/receipts'
import { saveBankStatement } from '@/features/bank-statements/actions/statements'
import { mapReceiptResultToPayload, mapBankStatementResultToPayload } from '../utils/scan-mapper'

const POST_SAVE_REDIRECTS = {
  Receipt: '/receipts',
  BankStatement: '/statements',
} as const

const GENERIC_SAVE_ERROR = 'Failed to save data. Please try again.'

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

  const handleSaveScannedItems = async () => {
    if (inFlight.current) return
    if (!scanResult || !fileToScan) return
    if (scanContext === 'BankStatement' && !scanResult.accountId) {
      // Keep the review form open (status stays 'success') so the user can
      // pick or create the account instead of losing the extraction.
      setSaveError('Pilih akun bank yang sudah ada atau buat akun baru dulu — statement tidak dapat disimpan tanpa akun.')
      return
    }

    inFlight.current = true
    setSaving(true)
    setSaveError(null)

    try {
      if (scanContext === 'Receipt') {
        const payload = mapReceiptResultToPayload(scanResult, fileToScan)
        const result = await saveReceipt(payload)
        if (!result.success) {
          // Review stays mounted with the same file, items and account.
          setSaveError(result.error || GENERIC_SAVE_ERROR)
          return
        }
      } else {
        const payload = mapBankStatementResultToPayload(scanResult, fileToScan)
        const result = await saveBankStatement({ ...payload, accountId: scanResult.accountId as string })
        if (!result.success) {
          setSaveError(result.error || GENERIC_SAVE_ERROR)
          return
        }
      }

      // Only after a confirmed commit: clear the review and leave the page.
      resetScan()
      router.push(POST_SAVE_REDIRECTS[scanContext])
    } catch {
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
