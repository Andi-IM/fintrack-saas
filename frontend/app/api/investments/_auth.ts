import { timingSafeEqual } from 'node:crypto'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient as createServerSupabaseClient } from '@/lib/supabase/server'
import { requireVaultSession, type VaultGuardFailure } from '@/lib/auth/vault-guard'
import { getInvestmentRepository } from '@/lib/repositories/investments'
import type { InvestmentRepository } from '@/lib/repositories/types'

export type AuthorizedInvestmentRequest =
  | { ok: true; userId: string; repo: InvestmentRepository; supabase: SupabaseClient }
  | { ok: false; failure: VaultGuardFailure }

const UNAVAILABLE: VaultGuardFailure = {
  ok: false,
  status: 503,
  error: 'Authorization service unavailable',
}

const REFRESH_JOB_SECRET_ENV = 'PRICE_REFRESH_JOB_SECRET'
const MIN_JOB_SECRET_LENGTH = 32
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export function getBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization')
  if (!authHeader) return null
  const match = /^bearer\s+(\S+)$/i.exec(authHeader.trim())
  return match ? match[1] : null
}

/**
 * Verified principal + correctly authenticated repository for investment API
 * handlers. Cookie sessions reuse the SSR client; explicit bearer tokens get a
 * Supabase client carrying that token so RLS applies as the verified user.
 */
export async function authorizeInvestmentRequest(request: Request): Promise<AuthorizedInvestmentRequest> {
  const bearerToken = getBearerToken(request)
  if (!bearerToken) {
    let supabase: SupabaseClient
    try {
      supabase = await createServerSupabaseClient()
    } catch {
      return { ok: false, failure: UNAVAILABLE }
    }
    const guard = await requireVaultSession(supabase)
    if (!guard.ok) return { ok: false, failure: guard }
    return {
      ok: true,
      userId: guard.userId,
      repo: getInvestmentRepository({ client: supabase, userId: guard.userId }),
      supabase,
    }
  }

  const guard = await requireVaultSession(undefined, bearerToken)
  if (!guard.ok) return { ok: false, failure: guard }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) return { ok: false, failure: UNAVAILABLE }

  const supabase = createSupabaseClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${bearerToken}` } },
  })
  return {
    ok: true,
    userId: guard.userId,
    repo: getInvestmentRepository({ client: supabase, userId: guard.userId }),
    supabase,
  }
}

export type RefreshJobAuth =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string }

/**
 * Authorizes the scheduled price-refresh job with a dedicated server-only
 * bearer secret. Supabase JWTs and short secrets are never accepted.
 */
export function authorizePriceRefreshJob(request: Request): RefreshJobAuth {
  const secret = process.env[REFRESH_JOB_SECRET_ENV]
  if (
    typeof secret !== 'string' ||
    Buffer.byteLength(secret) < MIN_JOB_SECRET_LENGTH ||
    JWT_SHAPE.test(secret)
  ) {
    return { ok: false, status: 503, error: 'Refresh job not configured' }
  }

  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header)
  if (!match || JWT_SHAPE.test(match[1])) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }

  const provided = Buffer.from(match[1])
  const expected = Buffer.from(secret)
  if (provided.length !== expected.length) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }
  // Buffer length equality was checked above, so timingSafeEqual cannot throw.
  if (!timingSafeEqual(provided, expected)) {
    return { ok: false, status: 401, error: 'Unauthorized' }
  }
  return { ok: true }
}
