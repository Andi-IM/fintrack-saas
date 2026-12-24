/**
 * Job state machine for the statement-reader pilot (ADR-094).
 * Mirrors the DB constraints and the claim/complete/fail RPCs in
 * supabase/migrations/20261223000001_statement_reader_pilot.sql.
 */

export type JobStatus = 'pending' | 'processing' | 'done' | 'failed'

export const JOB_STATUSES: readonly JobStatus[] = ['pending', 'processing', 'done', 'failed']

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value)
}

export function isTerminalStatus(status: JobStatus): boolean {
  return status === 'done' || status === 'failed'
}

/**
 * Allowed transitions. `processing -> processing` is the lease re-claim after
 * expiry (attempts increments in the claim RPC); terminal states are final.
 */
export function canTransition(from: JobStatus, to: JobStatus): boolean {
  if (from === to) return from === 'processing'
  switch (from) {
    case 'pending':
      return to === 'processing'
    case 'processing':
      return to === 'done' || to === 'failed'
    case 'done':
    case 'failed':
      return false
  }
}

export interface ClaimableJob {
  status: JobStatus
  attempts: number
  leaseExpiresAt: string | null
}

/** Whether the claim RPC would hand this job to a worker right now. */
export function isClaimable(job: ClaimableJob, now: Date, maxAttempts: number): boolean {
  if (job.attempts >= maxAttempts) return false
  if (job.status === 'pending') return true
  if (job.status === 'processing') {
    if (!job.leaseExpiresAt) return false
    return new Date(job.leaseExpiresAt).getTime() <= now.getTime()
  }
  return false
}

const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/

/** Error codes are short machine-readable tokens, never statement content. */
export function normalizeErrorCode(raw: string | undefined | null): string {
  const cleaned = (raw ?? 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 64)
  return ERROR_CODE_PATTERN.test(cleaned) ? cleaned : 'unknown'
}
