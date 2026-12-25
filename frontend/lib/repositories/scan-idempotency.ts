import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { logError } from '@/lib/logging/log-error'
import type { Database } from '@/lib/database.types'

export const IDEMPOTENCY_CONFLICT_ERROR =
  'Permintaan simpan ini sudah pernah dipakai untuk data yang berbeda. Tutup tinjauan lalu ulangi scan.'

export const IDEMPOTENCY_REMOVED_ERROR =
  'Permintaan simpan ini sudah pernah diproses dan datanya sudah dihapus. Tutup tinjauan lalu ulangi scan.'

// The save may have committed, so the caller must retry the same request id and payload.
export class AmbiguousSaveError extends Error {
  constructor() {
    super('Save outcome is unknown')
    this.name = 'AmbiguousSaveError'
  }
}
// The key's row was committed and then removed (tombstone). It can never commit again.
export class ScanRequestRemovedError extends Error {
  constructor() {
    super(IDEMPOTENCY_REMOVED_ERROR)
    this.name = 'ScanRequestRemovedError'
  }
}

type ServerSupabase = SupabaseClient<Database>
type StagingBucket = 'receipts' | 'statements'

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`
}

export function scanRequestFingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

// One object per (owner, request id): a retry of the same request maps to the same key.
export function buildStagedObjectPath(userId: string, requestId: string): string {
  return `${userId}/${requestId}`
}

// Uploads without overwrite. An existing object at the key is reused only when its bytes match
// this attempt; any other content under the same request id is a conflict.
export async function stageRequestFile(
  supabase: ServerSupabase,
  bucket: StagingBucket,
  path: string,
  bytes: Buffer,
  contentType: string
): Promise<{ created: boolean }> {
  const storage = supabase.storage.from(bucket)
  const { error: uploadError } = await storage.upload(path, bytes, {
    contentType,
    upsert: false,
    duplex: 'half',
  })
  if (!uploadError) return { created: true }

  const { data: existing, error: downloadError } = await storage.download(path)
  if (downloadError || !existing) {
    logError('Error uploading scan file:', uploadError)
    throw new Error(`Failed to upload file: ${uploadError.message}`)
  }
  if (!Buffer.from(await existing.arrayBuffer()).equals(bytes)) {
    throw new Error(IDEMPOTENCY_CONFLICT_ERROR)
  }
  return { created: false }
}

// Every database error carries a five-character SQLSTATE, and a failing function rolls back.
// PostgREST and transport errors have no such code, so the commit may have happened.
export function isRolledBack(error: { code?: string }): boolean {
  return /^[0-9A-Z]{5}$/.test(error.code ?? '')
}
