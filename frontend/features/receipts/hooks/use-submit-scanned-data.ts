import { useRouter } from 'next/navigation'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { saveReceipt } from '@/features/receipts/actions/receipts'
import { saveBankStatement } from '@/features/bank-statements/actions/statements'
import { mapReceiptResultToPayload, mapBankStatementResultToPayload } from '../utils/scan-mapper'

const POST_SAVE_REDIRECTS = {
  Receipt: '/receipts',
  BankStatement: '/statements',
} as const

export function useSubmitScannedData(scanContext: 'Receipt' | 'BankStatement') {
  const router = useRouter()
  const {
    fileToScan,
    scanResult,
    setScanStatus,
    setErrorMessage,
    resetScan,
  } = useScanStore()

  const handleSaveScannedItems = async () => {
    if (!scanResult || !fileToScan) return
    if (scanContext === 'BankStatement' && !scanResult.accountId) {
      // Keep the review form open (status stays 'success') so the user can
      // pick or create the account instead of losing the extraction.
      setErrorMessage('Pilih akun bank yang sudah ada atau buat akun baru dulu — statement tidak dapat disimpan tanpa akun.')
      return
    }
    setScanStatus('scanning') // Use scanning as loading state for save

    try {
      if (scanContext === 'Receipt') {
        const payload = mapReceiptResultToPayload(scanResult, fileToScan)
        const result = await saveReceipt(payload)
        if (!result.success) {
          setScanStatus('error')
          setErrorMessage(result.error)
          return
        }
      } else if (scanContext === 'BankStatement') {
        const payload = mapBankStatementResultToPayload(scanResult, fileToScan)
        const result = await saveBankStatement({ ...payload, accountId: scanResult.accountId as string })
        if (!result.success) {
          setScanStatus('error')
          setErrorMessage(result.error)
          return
        }
      }

      resetScan()
      router.push(POST_SAVE_REDIRECTS[scanContext])
    } catch (err) {
      setScanStatus('error')
      const message = err instanceof Error ? err.message : 'Failed to save data.'
      setErrorMessage(message)
    }
  }

  return {
    handleSaveScannedItems,
  }
}
