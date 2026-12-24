import { NextRequest, NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { AuthService } from './types'
import { createClient } from '@/lib/supabase/server'
import { updateSession as supabaseUpdateSession } from '@/lib/supabase/middleware'
import { redirect } from 'next/navigation'
import { logError } from '@/lib/logging/log-error'

export class SupabaseAuthService implements AuthService {
  async login(origin: string): Promise<void> {
    const supabase = await createClient()

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo: `${origin}/auth/callback`,
      },
    })

    if (error) {
      logError('github_auth', error)
      redirect('/login?message=Autentikasi%20gagal.%20Silakan%20coba%20lagi.')
    }

    if (data.url) {
      redirect(data.url)
    }
  }

  async loginWithPassword(email: string, password: string): Promise<{ error: unknown; user: User | null }> {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    })
    return { error, user: data?.user ?? null }
  }

  async signOut(): Promise<void> {
    const supabase = await createClient()
    await supabase.auth.signOut()
  }

  async isVaultMember(): Promise<{ data: boolean | null; error: unknown }> {
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('is_fintrack_vault_member')
    return { data: typeof data === 'boolean' ? data : null, error }
  }

  async logout(): Promise<void> {
    await this.signOut()
    redirect('/login')
  }

  async updateSession(request: NextRequest): Promise<NextResponse> {
    return await supabaseUpdateSession(request)
  }

  async getUser() {
    const supabase = await createClient()
    return await supabase.auth.getUser()
  }
}
