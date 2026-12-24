'use server'

import { getAuthService } from '@/lib/auth'
import { OriginResolver, DefaultOriginResolver } from './auth-helpers'
import { ActionResponse } from '@/lib/actions/types'
import { redirect } from 'next/navigation'
import { isRedirectError } from 'next/dist/client/components/redirect-error'
import { isAuthorizedEmail } from '@/lib/auth/authorized-email'
import { isLocalCredentialLoginEnabled } from '@/lib/auth/local-login'
import { z } from '@/lib/zod'

const authCredentialsSchema = z.object({
  email: z.string().email('Format email tidak valid'),
  password: z.string().min(6, 'Kata sandi minimal harus 6 karakter'),
})

const INVALID_CREDENTIALS = 'Kombinasi email dan kata sandi salah.'

export async function login(originResolver?: OriginResolver | FormData): Promise<void> {
  const resolver = (originResolver && 'resolve' in originResolver) ? originResolver : new DefaultOriginResolver()
  const origin = await resolver.resolve()
  
  const authService = getAuthService()
  await authService.login(origin)
}

export async function logout(): Promise<void> {
  const authService = getAuthService()
  await authService.logout()
}

export async function loginWithCredentials(input: unknown): Promise<ActionResponse> {
  const result = authCredentialsSchema.safeParse(input)
  if (!result.success) {
    const errorMsg = result.error.issues[0].message
    return { success: false, error: errorMsg }
  }

  if (!isLocalCredentialLoginEnabled()) {
    return { success: false, error: INVALID_CREDENTIALS }
  }

  const { email, password } = result.data
  if (!isAuthorizedEmail(email)) {
    return { success: false, error: INVALID_CREDENTIALS }
  }

  try {
    const authService = getAuthService()
    const signIn = await authService.loginWithPassword(email, password)
    if (signIn.error) {
      return { success: false, error: INVALID_CREDENTIALS }
    }

    const user = signIn.user
    const verified = Boolean(user?.email_confirmed_at || user?.confirmed_at)
    if (!user?.email || !verified || !isAuthorizedEmail(user.email)) {
      await authService.signOut()
      return { success: false, error: INVALID_CREDENTIALS }
    }

    const membership = await authService.isVaultMember()
    if (membership.error || membership.data !== true) {
      await authService.signOut()
      return { success: false, error: INVALID_CREDENTIALS }
    }

    redirect('/')
  } catch (error) {
    if (isRedirectError(error)) throw error
    console.error('Login credentials error')
    return { success: false, error: INVALID_CREDENTIALS }
  }
}
