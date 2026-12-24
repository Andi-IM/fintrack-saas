'use server'

import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from '@/lib/zod'
import { OCRResult } from '@/lib/ocr/types'
import { documentProcessor } from '@/lib/ocr/processor'
import { ActionResponse } from '@/lib/actions/types'
import { OpenAIBankStatementParser } from '@/lib/ocr/openai-parser'
import { requireVaultSession, VaultGuardResult } from '@/lib/auth/vault-guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { logOcrError, ocrErrorCode } from '@/lib/ocr/observability'
import {
  MAX_OCR_FILENAME_LENGTH,
  MAX_OCR_PROVIDER_TIMEOUT_MS,
  MAX_OCR_UPLOAD_BYTES,
  RAW_OCR_TEXT_MAX_LENGTH,
  REPARSE_PROMPT_INPUT_MAX_LENGTH,
  detectSupportedMimeType,
} from '@/lib/ocr/request-guards'
import { createScanToken, verifyScanToken } from '@/lib/ocr/scan-token'
import { extractAccountIdentity } from '@/lib/ocr/account-identity'

const SCAN_FAILURE = 'Unable to process this document.'
const REPARSE_FAILURE = 'Unable to re-scan this statement.'
const RETRY_FAILURE = 'Too many requests. Please try again shortly.'
const LEASE_UNAVAILABLE_FAILURE = 'Service unavailable. Please try again shortly.'

const timezoneOffsetSchema = z.string().regex(/^[+-](?:0\d|1[0-4]):[0-5]\d$/, 'Invalid timezone offset').optional()

const scanInputSchema = z.object({
  context: z.enum(['Receipt', 'BankStatement']),
  timezoneOffset: timezoneOffsetSchema,
  requestId: z.string().uuid('Invalid request ID').optional(),
})

const receiptItemSchema = z.object({
  name: z.string(),
  amount: z.number(),
  quantity: z.number().optional(),
  price: z.number().optional(),
}).strict()

const bankTransactionSchema = z.object({
  date: z.string(),
  name: z.string(),
  amount: z.number(),
  type: z.enum(['income', 'expense']),
  category: z.string(),
  bank: z.string(),
}).strict()

const ocrResultSchema = z.object({
  rawText: z.string().optional(),
  merchant: z.string().optional(),
  items: z.array(z.union([receiptItemSchema, bankTransactionSchema])).optional(),
  total: z.number().optional(),
  category: z.string().optional(),
  statementPeriod: z.string().optional(),
  totalItems: z.number().optional(),
  bank: z.string().optional(),
  accountId: z.string().uuid().nullable().optional(),
  accountLast4: z.string().regex(/^\d{4}$/).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  openingBalance: z.number().optional(),
  closingBalance: z.number().optional(),
  address: z.string().optional(),
  date: z.string().optional(),
  paymentMethod: z.string().optional(),
  amountPaid: z.number().optional(),
  change: z.number().optional(),
  type: z.enum(['shopping', 'atm']).optional(),
  atmId: z.string().optional(),
  transactionType: z.enum(['withdrawal', 'deposit', 'transfer']).optional(),
  fee: z.number().optional(),
  referenceNumber: z.string().optional(),
}).strict()

const reparseInputSchema = z.object({
  rawText: z.string().trim().min(1, 'Raw OCR text is required').max(RAW_OCR_TEXT_MAX_LENGTH),
  currentResult: ocrResultSchema,
  timezoneOffset: timezoneOffsetSchema,
  filename: z.string().max(MAX_OCR_FILENAME_LENGTH, 'Filename is too long').optional(),
  scanToken: z.string().min(1).max(2048).optional(),
  requestId: z.string().uuid('Invalid request ID').optional(),
})

type ScanDocumentData = OCRResult & { scanToken?: string }

function guardFailure(guard: VaultGuardResult): ActionResponse<never> | null {
  if (guard.ok) return null
  const error = guard.status === 403 ? 'Forbidden' : guard.status === 503 ? LEASE_UNAVAILABLE_FAILURE : 'Unauthorized'
  return { success: false, error }
}

async function authenticate(): Promise<{ ok: true; userId: string } | { ok: false; response: ActionResponse<never> }> {
  const guard = await requireVaultSession()
  const failure = guardFailure(guard)
  if (failure) return { ok: false, response: failure }
  if (!guard.ok) return { ok: false, response: { success: false, error: 'Unauthorized' } }
  return { ok: true, userId: guard.userId }
}

interface TimeoutSignal {
  signal: AbortSignal
  clear: () => void
}

function createTimeoutSignal(): TimeoutSignal {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MAX_OCR_PROVIDER_TIMEOUT_MS)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function leaseDeniedCode(data: unknown): string {
  if (data === 'rate_limited' || data === 'user_busy' || data === 'global_busy') return data
  return 'lease_denied'
}

async function acquireOcrLease(
  userId: string,
  runId: string,
  operation: string,
  failureMessage: string
): Promise<{ ok: true; admin: SupabaseClient } | { ok: false; error: string }> {
  let admin: SupabaseClient
  try {
    admin = createAdminClient()
  } catch {
    logOcrError('[OCR] lease client unavailable', {
      operation,
      provider: 'ocr_lease',
      code: 'admin_client_unavailable',
      requestId: runId,
    })
    return { ok: false, error: failureMessage }
  }

  try {
    const { data, error } = await admin.rpc('acquire_ocr_lease', { p_user_id: userId, p_run_id: runId })
    if (error) {
      logOcrError('[OCR] lease acquire failed', {
        operation,
        provider: 'ocr_lease',
        code: 'lease_acquire_failed',
        requestId: runId,
      })
      return { ok: false, error: failureMessage }
    }
    if (data !== 'ok') {
      logOcrError('[OCR] lease denied', {
        operation,
        provider: 'ocr_lease',
        code: leaseDeniedCode(data),
        requestId: runId,
      })
      return { ok: false, error: RETRY_FAILURE }
    }
    return { ok: true, admin }
  } catch {
    logOcrError('[OCR] lease acquire failed', {
      operation,
      provider: 'ocr_lease',
      code: 'lease_acquire_failed',
      requestId: runId,
    })
    return { ok: false, error: failureMessage }
  }
}

async function releaseOcrLease(admin: SupabaseClient, runId: string, operation: string): Promise<void> {
  try {
    const { error } = await admin.rpc('release_ocr_lease', { p_run_id: runId })
    if (error) {
      logOcrError('[OCR] lease release failed', {
        operation,
        provider: 'ocr_lease',
        code: 'lease_release_failed',
        requestId: runId,
      })
    }
  } catch {
    logOcrError('[OCR] lease release failed', {
      operation,
      provider: 'ocr_lease',
      code: 'lease_release_failed',
      requestId: runId,
    })
  }
}

export async function scanDocumentWithAI(formData: FormData): Promise<ActionResponse<ScanDocumentData>> {
  const auth = await authenticate()
  if (!auth.ok) return auth.response

  const fileEntry = formData.get('file')
  const contextEntry = formData.get('context')
  const timezoneOffsetEntry = formData.get('timezoneOffset')
  const requestIdEntry = formData.get('requestId')

  if (!fileEntry || typeof fileEntry === 'string') {
    return { success: false, error: 'No valid file provided' }
  }

  const parsed = scanInputSchema.safeParse({
    context: contextEntry,
    timezoneOffset: typeof timezoneOffsetEntry === 'string' ? timezoneOffsetEntry : undefined,
    requestId:
      typeof requestIdEntry === 'string' && requestIdEntry.length > 0
        ? requestIdEntry
        : undefined,
  })

  if (!parsed.success) {
    return {
      success: false,
      error: 'Invalid input',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const file = fileEntry
  const { context, timezoneOffset } = parsed.data

  if (file.size === 0) {
    return { success: false, error: 'No valid file provided' }
  }
  if (file.size > MAX_OCR_UPLOAD_BYTES) {
    return { success: false, error: 'File is too large. Maximum upload size is 4 MB.' }
  }
  if (file.name.length > MAX_OCR_FILENAME_LENGTH) {
    return { success: false, error: 'Filename is too long.' }
  }

  const header = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const mimeType = detectSupportedMimeType(header)
  if (!mimeType) {
    return { success: false, error: 'Unsupported file type. Upload a PDF, JPEG, PNG, or WebP file.' }
  }

  // The caller's request id is also the lease run id: a duplicate in-flight
  // scan with the same id is rejected by the lease instead of running twice.
  const runId = parsed.data.requestId ?? randomUUID()
  const lease = await acquireOcrLease(auth.userId, runId, 'ocr_scan', LEASE_UNAVAILABLE_FAILURE)
  if (!lease.ok) {
    return { success: false, error: lease.error }
  }

  const timeout = createTimeoutSignal()
  try {
    const result = await documentProcessor.process(file, context, timezoneOffset, {
      signal: timeout.signal,
      requestId: runId,
      mimeType,
    })
    if (!result) {
      logOcrError('[OCR] scan returned no result', {
        operation: 'ocr_scan',
        provider: 'ocr_pipeline',
        code: 'empty_result',
        requestId: runId,
      })
      return { success: false, error: SCAN_FAILURE }
    }

    if (context === 'BankStatement' && result.rawText) {
      const scanToken = createScanToken(auth.userId, result.rawText)
      return { success: true, data: { ...result, scanToken } }
    }

    return { success: true, data: result }
  } catch (error) {
    logOcrError('[OCR] scan failed', {
      operation: 'ocr_scan',
      provider: 'ocr_pipeline',
      code: ocrErrorCode(error),
      requestId: runId,
    })
    return { success: false, error: SCAN_FAILURE }
  } finally {
    timeout.clear()
    await releaseOcrLease(lease.admin, runId, 'ocr_scan')
  }
}

export async function reparseBankStatementWithAI(input: unknown): Promise<ActionResponse<OCRResult>> {
  const auth = await authenticate()
  if (!auth.ok) return auth.response

  const parsed = reparseInputSchema.safeParse(input)

  if (!parsed.success) {
    return {
      success: false,
      error: 'Invalid re-scan input',
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    }
  }

  const { rawText, currentResult, timezoneOffset, filename, scanToken, requestId } = parsed.data
  const serializedCurrentResult = JSON.stringify(currentResult)
  if (rawText.length + serializedCurrentResult.length > REPARSE_PROMPT_INPUT_MAX_LENGTH) {
    return { success: false, error: 'Re-scan input is too large. Reduce the current parsed result before trying again.' }
  }

  if (!scanToken || !verifyScanToken(scanToken, auth.userId, rawText)) {
    logOcrError('[OCR] re-scan token rejected', {
      operation: 'ocr_reparse',
      provider: 'scan_token',
      code: 'scan_token_invalid',
    })
    return { success: false, error: REPARSE_FAILURE }
  }

  const runId = requestId ?? randomUUID()
  const lease = await acquireOcrLease(auth.userId, runId, 'ocr_reparse', REPARSE_FAILURE)
  if (!lease.ok) {
    return { success: false, error: lease.error }
  }

  const timeout = createTimeoutSignal()
  try {
    const parser = new OpenAIBankStatementParser()
    const result = await parser.reparse(rawText, currentResult, timezoneOffset, filename, {
      signal: timeout.signal,
      requestId: runId,
    })

    if (!result) {
      logOcrError('[OCR] re-scan returned no result', {
        operation: 'ocr_reparse',
        provider: 'ocr_pipeline',
        code: 'empty_result',
        requestId: runId,
      })
      return { success: false, error: REPARSE_FAILURE }
    }

    // Re-derive statement identity from the raw text and keep the account
    // the user already picked; the AI reparse must not silently drop either.
    return {
      success: true,
      data: {
        ...result,
        ...extractAccountIdentity(rawText),
        accountId: currentResult.accountId ?? result.accountId ?? null,
        rawText,
      },
    }
  } catch (error) {
    logOcrError('[OCR] re-scan failed', {
      operation: 'ocr_reparse',
      provider: 'ocr_pipeline',
      code: ocrErrorCode(error),
      requestId: runId,
    })
    return { success: false, error: REPARSE_FAILURE }
  } finally {
    timeout.clear()
    await releaseOcrLease(lease.admin, runId, 'ocr_reparse')
  }
}
