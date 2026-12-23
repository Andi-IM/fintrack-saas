import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isAuthorizedEmail } from './authorized-email'

export type VaultGuardFailure = { ok: false; status: 401 | 403 | 503; error: string }
export type VaultGuardSuccess = { ok: true; userId: string; email: string }
export type VaultGuardResult = VaultGuardSuccess | VaultGuardFailure

const UNAUTHORIZED: VaultGuardFailure = { ok: false, status: 401, error: 'Unauthorized' }
const FORBIDDEN: VaultGuardFailure = { ok: false, status: 403, error: 'Forbidden' }
const UNAVAILABLE: VaultGuardFailure = { ok: false, status: 503, error: 'Authorization service unavailable' }

interface EmailBearingUser {
  email?: string | null
  email_confirmed_at?: string | null
  confirmed_at?: string | null
}

/**
 * Trusted Supabase principal for cookie/bearer authenticated handlers.
 * 401 no principal, 403 nonmember/unverified email, 503 membership lookup error.
 */
export async function requireVaultSession(
  supabase?: SupabaseClient,
  bearerToken?: string | null
): Promise<VaultGuardResult> {
  const client = supabase ?? (await createClient())
  const { data, error } = bearerToken
    ? await client.auth.getUser(bearerToken)
    : await client.auth.getUser()
  const user: EmailBearingUser | null = data?.user ?? null

  if (error || !user || !user.email) return UNAUTHORIZED
  if (!(user.email_confirmed_at || user.confirmed_at) || !isAuthorizedEmail(user.email)) return FORBIDDEN

  const { data: member, error: memberError } = await client.rpc('is_fintrack_vault_member')
  if (memberError) return UNAVAILABLE
  if (member !== true) return FORBIDDEN

  return { ok: true, userId: data.user!.id, email: user.email }
}

/**
 * Trusted Supabase principal for the API-key branch: verifies the key owner via
 * the admin Auth API and checks both the AUTHORIZED_EMAIL allowlist and vault
 * membership before any scoped repository is constructed.
 */
export async function requireVaultMemberForUser(userId: string): Promise<VaultGuardResult> {
  if (!userId) return UNAUTHORIZED

  let admin: SupabaseClient
  try {
    admin = createAdminClient()
  } catch {
    return UNAVAILABLE
  }

  const { data, error } = await admin.auth.admin.getUserById(userId)
  const user: EmailBearingUser | null = data?.user ?? null

  if (error || !user || !user.email) return UNAUTHORIZED
  if (!(user.email_confirmed_at || user.confirmed_at) || !isAuthorizedEmail(user.email)) return FORBIDDEN

  const { data: member, error: memberError } = await admin.rpc('is_fintrack_vault_member_for_user', {
    p_user_id: userId,
  })
  if (memberError) return UNAVAILABLE
  if (member !== true) return FORBIDDEN

  return { ok: true, userId, email: user.email }
}

/** JSON failure response in the existing { success: false, error } envelope. */
export function vaultGuardResponse(failure: VaultGuardFailure, headers?: HeadersInit): Response {
  return new Response(JSON.stringify({ success: false, error: failure.error }), {
    status: failure.status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  })
}
