'use server'

import { randomUUID } from 'node:crypto'
import { z } from '@/lib/zod'
import { ActionResponse } from '@/lib/actions/types'
import { requireVaultSession } from '@/lib/auth/vault-guard'
import { createClient } from '@/lib/supabase/server'
import { logOcrError } from '@/lib/ocr/observability'
import {
  MAX_OCR_FILENAME_LENGTH,
  MAX_OCR_UPLOAD_BYTES,
  detectSupportedMimeType,
  type SupportedOcrMimeType,
} from '@/lib/ocr/request-guards'
import {
  isPilotUser,
  isStatementReaderJobStatus,
  validateStatementReaderResult,
  type StatementReaderJobView,
} from '@/lib/ocr/statement-reader-pilot'

/**
 * ADR-094 statement-reader pilot server actions.
 *
 * Fail closed: without STATEMENT_READER_PILOT_USER_IDS (server-only) naming
 * the signed-in user, every action here refuses and the synchronous docTR
 * scanner remains the only path. Job rows and files are written with the
 * user's own Supabase client so RLS/storage policies apply; the worker uses
 * its own privileged credential on the Muse VM.
 */

const PILOT_UNAVAILABLE = 'Statement reader pilot is not available for this account.'
const JOB_FAILURE = 'Unable to start the statement reader job.'
const JOB_NOT_FOUND = 'Statement reader job not found.'

const JOB_BUCKET = 'statement-reader-jobs'

const timezoneOffsetSchema = z
  .string()
  .regex(/^[+-](?:0\d|1[0-4]):[0-5]\d$/, 'Invalid timezone offset')
  .optional()

const jobIdSchema = z.string().uuid()

const EXTENSION_BY_MIME: Record<SupportedOcrMimeType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

function pilotAllowlist(): string | undefined {
  return process.env.STATEMENT_READER_PILOT_USER_IDS
}

async function authenticatePilotUser(): Promise<
  { ok: true; userId: string } | { ok: false; response: ActionResponse<never> }
> {
  const guard = await requireVaultSession()
  if (!guard.ok) {
    const error =
      guard.status === 403
        ? 'Forbidden'
        : guard.status === 503
          ? 'Service unavailable. Please try again shortly.'
          : 'Unauthorized'
    return { ok: false, response: { success: false, error } }
  }
  if (!isPilotUser(guard.userId, pilotAllowlist())) {
    return { ok: false, response: { success: false, error: PILOT_UNAVAILABLE } }
  }
  return { ok: true, userId: guard.userId }
}

/** Whether the scanner UI may offer the asynchronous pilot mode. */
export async function isStatementReaderPilotAvailable(): Promise<ActionResponse<{ available: boolean }>> {
  const guard = await requireVaultSession()
  if (!guard.ok) return { success: true, data: { available: false } }
  return { success: true, data: { available: isPilotUser(guard.userId, pilotAllowlist()) } }
}

export async function createStatementReaderJob(
  formData: FormData
): Promise<ActionResponse<{ jobId: string; status: 'pending' }>> {
  const auth = await authenticatePilotUser()
  if (!auth.ok) return auth.response

  const fileEntry = formData.get('file')
  const timezoneOffsetEntry = formData.get('timezoneOffset')
  if (!fileEntry || typeof fileEntry === 'string') {
    return { success: false, error: 'No valid file provided' }
  }

  const parsedTimezone = timezoneOffsetSchema.safeParse(
    typeof timezoneOffsetEntry === 'string' ? timezoneOffsetEntry : undefined
  )
  if (!parsedTimezone.success) {
    return { success: false, error: 'Invalid input' }
  }

  const file = fileEntry
  if (file.size === 0) {
    return { success: false, error: 'No valid file provided' }
  }
  if (file.size > MAX_OCR_UPLOAD_BYTES) {
    return { success: false, error: 'File is too large. Maximum upload size is 4 MB.' }
  }
  if (file.name.length > MAX_OCR_FILENAME_LENGTH) {
    return { success: false, error: 'Filename is too long.' }
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const mimeType = detectSupportedMimeType(bytes.subarray(0, 16))
  if (!mimeType) {
    return {
      success: false,
      error: 'Unsupported file type. Upload a PDF, JPEG, PNG, or WebP file.',
    }
  }

  const jobId = randomUUID()
  const filePath = `${auth.userId}/${jobId}.${EXTENSION_BY_MIME[mimeType]}`
  const supabase = await createClient()

  const { error: uploadError } = await supabase.storage
    .from(JOB_BUCKET)
    .upload(filePath, Buffer.from(bytes), {
      contentType: mimeType,
      upsert: false,
    })
  if (uploadError) {
    logOcrError('[statement-reader] job upload failed', {
      operation: 'statement_reader_create',
      provider: 'supabase_storage',
      code: 'job_upload_failed',
      requestId: jobId,
    })
    return { success: false, error: JOB_FAILURE }
  }

  const { error: insertError } = await supabase.from('statement_reader_jobs').insert({
    id: jobId,
    user_id: auth.userId,
    status: 'pending',
    file_path: filePath,
    filename: file.name,
    mime_type: mimeType,
    file_size: file.size,
    timezone_offset: parsedTimezone.data ?? null,
  })
  if (insertError) {
    // Compensate: never leave an orphaned statement file in the bucket.
    await supabase.storage.from(JOB_BUCKET).remove([filePath])
    logOcrError('[statement-reader] job insert failed', {
      operation: 'statement_reader_create',
      provider: 'supabase_db',
      code: 'job_insert_failed',
      requestId: jobId,
    })
    const busy = insertError.code === '23505'
    return {
      success: false,
      error: busy
        ? 'A statement reader job is already in progress. Please wait for it to finish.'
        : JOB_FAILURE,
    }
  }

  return { success: true, data: { jobId, status: 'pending' } }
}

export async function getStatementReaderJob(
  jobId: unknown
): Promise<ActionResponse<StatementReaderJobView>> {
  const auth = await authenticatePilotUser()
  if (!auth.ok) return auth.response

  const parsedJobId = jobIdSchema.safeParse(jobId)
  if (!parsedJobId.success) {
    return { success: false, error: JOB_NOT_FOUND }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('statement_reader_jobs')
    .select('id, status, result, error_code')
    .eq('id', parsedJobId.data)
    .eq('user_id', auth.userId)
    .maybeSingle()

  if (error || !data || !isStatementReaderJobStatus(data.status)) {
    return { success: false, error: JOB_NOT_FOUND }
  }

  if (data.status === 'done') {
    const validated = validateStatementReaderResult(data.result)
    if (!validated.ok) {
      logOcrError('[statement-reader] invalid job result', {
        operation: 'statement_reader_poll',
        provider: 'statement_reader',
        code: 'invalid_result',
        requestId: parsedJobId.data,
      })
      return { success: false, error: validated.error }
    }
    return {
      success: true,
      data: {
        jobId: data.id,
        status: 'done',
        result: validated.result,
        warnings: validated.warnings,
      },
    }
  }

  if (data.status === 'failed') {
    return {
      success: true,
      data: { jobId: data.id, status: 'failed', errorCode: data.error_code ?? 'unknown' },
    }
  }

  return { success: true, data: { jobId: data.id, status: data.status } }
}
