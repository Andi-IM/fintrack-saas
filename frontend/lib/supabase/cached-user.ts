import { cache } from 'react'
import { getAuthService } from '@/lib/auth'
import { isAuthorizedEmail } from '@/lib/auth/authorized-email'
import type { User } from '@supabase/supabase-js'

/**
 * Fetches the current authenticated user, cached per request cycle using React.cache().
 * Identity always comes from the verified AuthService session; request headers are never
 * trusted as a principal. Returns null if the session, email allowlist or vault membership
 * is not valid.
 */
export const getCachedUser = cache(async (): Promise<Pick<User, 'id' | 'email'> | null> => {
  const authService = getAuthService()
  const {
    data: { user },
    error,
  } = await authService.getUser()

  if (error || !user) return null

  const verifiedEmail = Boolean(user.email_confirmed_at || user.confirmed_at)
  if (!user.email || !verifiedEmail || !isAuthorizedEmail(user.email)) return null

  const { data: member, error: memberError } = await authService.isVaultMember()
  if (memberError || member !== true) return null

  return { id: user.id, email: user.email }
})
