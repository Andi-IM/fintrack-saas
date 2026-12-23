import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { requireVaultSession, type VaultGuardFailure } from '@/lib/auth/vault-guard'
import { getInvestmentRepository } from '@/lib/repositories/investments'
import type { InvestmentRepository } from '@/lib/repositories/types'

export type AuthorizedInvestmentRequest =
  | { ok: true; userId: string; repo: InvestmentRepository }
  | { ok: false; failure: VaultGuardFailure }

const UNAVAILABLE: VaultGuardFailure = {
  ok: false,
  status: 503,
  error: 'Authorization service unavailable',
}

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
  const guard = await requireVaultSession(undefined, bearerToken)
  if (!guard.ok) return { ok: false, failure: guard }

  if (!bearerToken) {
    return { ok: true, userId: guard.userId, repo: getInvestmentRepository({ userId: guard.userId }) }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) return { ok: false, failure: UNAVAILABLE }

  const client = createSupabaseClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${bearerToken}` } },
  })
  return { ok: true, userId: guard.userId, repo: getInvestmentRepository({ client, userId: guard.userId }) }
}
