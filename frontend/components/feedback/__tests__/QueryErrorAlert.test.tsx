import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { QueryErrorAlert } from '../QueryErrorAlert'
import { ApiError } from '@/lib/api-error'

describe('QueryErrorAlert', () => {
  it('shows a sign-in link for 401 without a retry button', () => {
    render(<QueryErrorAlert error={new ApiError(401, 'nope')} onRetry={vi.fn()} subject="holdings" />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /sign in again/i })).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument()
  })

  it('states the access problem for 403', () => {
    render(<QueryErrorAlert error={new ApiError(403, 'nope')} onRetry={vi.fn()} subject="holdings" />)

    expect(screen.getByText(/you do not have access to this data/i)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('offers a retry for generic failures and never prints the raw error', () => {
    const onRetry = vi.fn()
    render(<QueryErrorAlert error={new Error('PRIVATE_FINANCE_MARKER')} onRetry={onRetry} subject="holdings" />)

    expect(screen.queryByText(/PRIVATE_FINANCE_MARKER/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
