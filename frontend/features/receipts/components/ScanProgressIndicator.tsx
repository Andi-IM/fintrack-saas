// Dark-mode variants for indigo text (PR #97)
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface ScanProgressIndicatorProps {
  scanStatus: 'scanning' | 'error'
  errorMessage: string | null
  onRetry: () => void
}

export function ScanProgressIndicator({
  scanStatus,
  errorMessage,
  onRetry,
}: ScanProgressIndicatorProps) {
  if (scanStatus === 'scanning') {
    // The scan server action reports no byte-level progress, so the indicator
    // stays indeterminate instead of animating an invented percentage.
    return (
      <div
        className="bg-card text-card-foreground border border-border rounded-xl p-6 text-center space-y-4 shadow-sm"
        role="status"
        aria-live="polite"
        aria-label="Uploading and extracting document"
      >
        <div className="relative w-20 h-20 mx-auto">
          <svg className="animate-spin w-full h-full text-indigo-100" viewBox="0 0 24 24" aria-hidden="true">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle>
            <path className="opacity-75 text-indigo-600 dark:text-indigo-400" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
        </div>
        <div>
          <p className="text-sm font-bold text-foreground">Uploading and extracting…</p>
          <p className="text-xs text-muted-foreground mt-1">Our AI is extracting relevant financial data</p>
        </div>
      </div>
    )
  }

  if (scanStatus === 'error') {
    return (
      <div 
        className="bg-rose-500/10 border border-rose-500/20 rounded-xl p-6 text-center space-y-4 shadow-sm"
        role="alert"
        aria-live="assertive"
      >
        <div className="bg-rose-500/10 w-12 h-12 rounded-full flex items-center justify-center mx-auto text-rose-700 dark:text-rose-400">
          <AlertCircle className="w-6 h-6" aria-hidden="true" />
        </div>
        <div>
          <p className="text-sm font-bold text-foreground">Processing Failed</p>
          <p className="text-xs text-rose-700 dark:text-rose-400/90 mt-2 break-words leading-relaxed">{errorMessage}</p>
        </div>
        <Button
          variant="outline"
          className="w-full font-bold h-11 border-rose-500/30 text-rose-700 hover:bg-rose-500/100/10"
          onClick={onRetry}
        >
          Try Again
        </Button>
      </div>
    )
  }

  return null
}
