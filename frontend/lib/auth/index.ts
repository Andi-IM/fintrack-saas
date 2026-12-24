import { AuthService } from './types'
import { SupabaseAuthService } from './supabase-auth'
import { FakeAuthService } from './fake-auth'
import { isE2EMode } from '@/lib/e2e-mode'

let authServiceInstance: AuthService | null = null

export function getAuthService(): AuthService {
  if (authServiceInstance) {
    return authServiceInstance
  }

  authServiceInstance = isE2EMode() ? new FakeAuthService() : new SupabaseAuthService()

  return authServiceInstance
}
