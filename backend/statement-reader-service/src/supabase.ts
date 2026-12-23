import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { WorkerConfig } from './config.js'

/**
 * Privileged client for the worker. The credential comes from the operator's
 * environment file (service role, or a future scoped equivalent with access
 * to statement_reader_jobs, its RPCs and the statement-reader-jobs bucket).
 * It bypasses RLS, so it must never leave the Muse VM.
 */
export function createWorkerClient(config: WorkerConfig): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export interface ClaimedJob {
  id: string
  user_id: string
  status: string
  file_path: string
  filename: string
  mime_type: string
  file_size: number
  timezone_offset: string | null
  attempts: number
  lease_owner: string | null
  lease_expires_at: string | null
}
