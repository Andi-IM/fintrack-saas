import { useRef } from 'react'
import { useScanStore } from '@/features/receipts/hooks/use-scan-store'
import { scanDocumentWithAI } from '@/features/receipts/actions/ocr'
import {
  createStatementReaderJob,
  getStatementReaderJob,
} from '@/features/receipts/actions/statement-reader'
import { getBrowserTimezoneOffset } from '@/lib/utils/date'

const PILOT_POLL_INTERVAL_MS = 3000
const PILOT_POLL_TIMEOUT_MS = 15 * 60 * 1000

export function useOcrScanner(scanContext: 'Receipt' | 'BankStatement') {
  const {
    fileToScan,
    setScanStatus,
    setScanProgress,
    setScanResult,
    setScanToken,
    setErrorMessage,
    setPilotJobId,
    setPilotJobPhase,
    setPilotStartedAt,
  } = useScanStore()

  // Synchronous lock: `scanStatus` alone cannot stop a second click that lands
  // before React re-renders the disabled button.
  const scanInFlight = useRef(false)

  const handleProcessScan = async () => {
    if (!fileToScan || scanInFlight.current) return
    scanInFlight.current = true
    setScanStatus('scanning')
    setScanProgress(0)
    setScanToken(null)
    setErrorMessage(null)

    try {
      const formData = new FormData()
      formData.append('file', fileToScan)
      formData.append('context', scanContext)
      formData.append('requestId', crypto.randomUUID())

      // Get browser timezone offset in ISO8601 format
      const offsetStr = getBrowserTimezoneOffset()
      formData.append('timezoneOffset', offsetStr)

      const result = await scanDocumentWithAI(formData)

      if (result.success) {
        setScanProgress(100)
        const { scanToken, ...ocrResult } = result.data ?? {}
        setScanResult(result.data ? ocrResult : null)
        setScanToken(scanToken ?? null)
        setScanStatus('success')
      } else {
        setScanStatus('error')
        setErrorMessage(result.error)
      }
    } catch (err) {
      setScanStatus('error')
      setErrorMessage(err instanceof Error ? err.message : 'An unexpected error occurred during scan.')
    } finally {
      scanInFlight.current = false
    }
  }


  /**
   * ADR-094 pilot: asynchronous statement reading. Creates a job, then polls
   * until the worker/agent writes the result back. The result lands in the
   * same intermediate review state as the synchronous scan; nothing is saved
   * before the user confirms there.
   */
  const handleProcessPilotScan = async () => {
    if (!fileToScan || scanContext !== 'BankStatement') return
    setScanStatus('waiting')
    setScanProgress(0)
    setScanToken(null)
    setPilotJobId(null)
    setPilotJobPhase('queued')
    setPilotStartedAt(Date.now())
    setErrorMessage(null)

    try {
      const formData = new FormData()
      formData.append('file', fileToScan)
      formData.append('timezoneOffset', getBrowserTimezoneOffset())

      const created = await createStatementReaderJob(formData)
      if (!created.success || !created.data) {
        setScanStatus('error')
        setErrorMessage(created.success ? 'Unable to start the statement reader job.' : created.error)
        return
      }

      const { jobId } = created.data
      setPilotJobId(jobId)

      const deadline = Date.now() + PILOT_POLL_TIMEOUT_MS
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, PILOT_POLL_INTERVAL_MS))
        const polled = await getStatementReaderJob(jobId)
        if (!polled.success || !polled.data) {
          setScanStatus('error')
          setErrorMessage(polled.success ? 'Statement reader job not found.' : polled.error)
          return
        }
        if (polled.data.status === 'done' && polled.data.result) {
          setScanResult(polled.data.result)
          setScanToken(null)
          setErrorMessage(
            polled.data.warnings && polled.data.warnings.length > 0
              ? polled.data.warnings.join(' ')
              : null
          )
          setScanProgress(100)
          setPilotJobPhase(null)
          setScanStatus('success')
          return
        }
        if (polled.data.status === 'failed') {
          setScanStatus('error')
          setErrorMessage(
            `Statement reader failed (${polled.data.errorCode ?? 'unknown'}). ` +
              'You can retry, or use the standard Extract with AI path.'
          )
          return
        }
        // Surface the phase so the user can tell a queued job from one the
        // worker has claimed and is actively reading.
        setPilotJobPhase(polled.data.status === 'processing' ? 'reading' : 'queued')
      }

      setScanStatus('error')
      setErrorMessage(
        'Statement reader is taking longer than expected. The job may still finish; ' +
          'please try again later or use the standard Extract with AI path.'
      )
    } catch (err) {
      setScanStatus('error')
      setErrorMessage(err instanceof Error ? err.message : 'An unexpected error occurred during scan.')
    }
  }

  return {
    handleProcessScan,
    handleProcessPilotScan,
  }
}
