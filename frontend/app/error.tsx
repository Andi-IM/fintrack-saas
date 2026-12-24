'use client'

import { useEffect } from 'react'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  // Log only the operation and a stable code; never the message or stack,
  // which may echo financial data.
  useEffect(() => {
    console.error('[fintrack]', { operation: 'route_error' })
  }, [error])

  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
      <AlertCircle className="size-10 text-destructive" aria-hidden="true" />
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="text-muted-foreground max-w-md">
        This page could not be displayed. Your data was not changed.
      </p>
      <Button type="button" onClick={reset}>
        <RefreshCw aria-hidden="true" />
        Try again
      </Button>
    </main>
  )
}
