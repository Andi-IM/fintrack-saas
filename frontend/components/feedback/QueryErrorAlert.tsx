'use client'

import Link from 'next/link'
import { AlertCircle, LogIn, RefreshCw } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api-error'

interface QueryErrorAlertProps {
  error: unknown
  onRetry: () => void
  /** What failed, e.g. "holdings" — used in the title. */
  subject: string
}

/**
 * Error surface for failed data queries. 401 offers a sign-in link, 403 states
 * the access problem, everything else offers a retry. Never prints the raw
 * exception.
 */
export function QueryErrorAlert({ error, onRetry, subject }: QueryErrorAlertProps) {
  const status = error instanceof ApiError ? error.status : undefined

  if (status === 401) {
    return (
      <Alert variant="destructive">
        <LogIn aria-hidden="true" />
        <AlertTitle>Could not load {subject}</AlertTitle>
        <AlertDescription>
          Your session has ended.{' '}
          <Link href="/login" className="underline underline-offset-4">
            Sign in again
          </Link>
        </AlertDescription>
      </Alert>
    )
  }

  if (status === 403) {
    return (
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>Could not load {subject}</AlertTitle>
        <AlertDescription>You do not have access to this data.</AlertDescription>
      </Alert>
    )
  }

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Could not load {subject}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>Something went wrong while loading {subject}.</span>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  )
}
