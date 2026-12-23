import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Worker configuration from the environment (ADR-094).
 * Fail closed: without Supabase URL + credential the worker refuses to start.
 * The credential is supplied by the operator through a mode-0600 environment
 * file outside the repository — never commit it, never put it in a unit file.
 */

export interface WorkerConfig {
  supabaseUrl: string
  supabaseServiceRoleKey: string
  workDir: string
  pollIntervalMs: number
  leaseSeconds: number
  maxAttempts: number
  host: string
  port: number
  workerId: string
  bucket: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback
  const value = Number.parseInt(raw, 10)
  if (!Number.isInteger(value) || value < min || value > max) return fallback
  return value
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const supabaseUrl = env.SUPABASE_URL?.trim()
  const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!supabaseUrl) throw new Error('SUPABASE_URL is not configured')
  if (!supabaseServiceRoleKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured')

  const configuredWorkerId = env.STATEMENT_READER_WORKER_ID?.trim()
  const workerId =
    configuredWorkerId && UUID_PATTERN.test(configuredWorkerId)
      ? configuredWorkerId
      : randomUUID()

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    // Persistent home storage on the Muse VM, never /tmp: job state must
    // survive worker restarts so markers and cleanup can be reconciled.
    workDir:
      env.STATEMENT_READER_WORK_DIR?.trim() ||
      join(homedir(), 'workspace', 'statement-reader-jobs'),
    pollIntervalMs: parseIntInRange(env.STATEMENT_READER_POLL_INTERVAL_MS, 15_000, 1_000, 300_000),
    leaseSeconds: parseIntInRange(env.STATEMENT_READER_LEASE_SECONDS, 1_800, 60, 7_200),
    maxAttempts: parseIntInRange(env.STATEMENT_READER_MAX_ATTEMPTS, 3, 1, 10),
    // Localhost only: the VM has no public inbound path and the pilot must
    // not grow one. The health endpoint is for local supervision checks.
    host: '127.0.0.1',
    port: parseIntInRange(env.STATEMENT_READER_PORT, 8_791, 1_024, 65_535),
    workerId,
    bucket: 'statement-reader-jobs',
  }
}
