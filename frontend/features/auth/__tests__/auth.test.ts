import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { login, logout, loginWithCredentials } from '@/features/auth/actions/auth'
import { getAuthService } from '@/lib/auth'
import { FakeAuthService } from '@/lib/auth/fake-auth'
import { isLocalCredentialLoginEnabled } from '@/lib/auth/local-login'
import { redirect } from 'next/navigation'

// Mock getAuthService
vi.mock('@/lib/auth', () => ({
  getAuthService: vi.fn(),
}))

// Mock DefaultOriginResolver from '@/features/auth/actions/auth-helpers' to return a fixed origin
vi.mock('@/features/auth/actions/auth-helpers', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/auth/actions/auth-helpers')>()
  return {
    ...original,
    DefaultOriginResolver: class {
      resolve = vi.fn().mockResolvedValue('https://mocked-default-origin.com')
    }
  }
})

const INVALID_CREDENTIALS = 'Kombinasi email dan kata sandi salah.'

describe('Auth Actions', () => {
  let fakeAuthService: FakeAuthService
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env = { ...originalEnv }
    process.env.NODE_ENV = 'development'
    process.env.FINTRACK_LOCAL_PASSWORD_LOGIN = 'true'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.AUTHORIZED_EMAIL = 'authorized@example.com'

    fakeAuthService = new FakeAuthService()
    vi.mocked(getAuthService).mockReturnValue(fakeAuthService)

    // Spy on fakeAuthService methods to prevent them from executing actual NextJS headers/navigation redirects
    vi.spyOn(fakeAuthService, 'login').mockImplementation(async () => {})
    vi.spyOn(fakeAuthService, 'logout').mockImplementation(async () => {})
    vi.spyOn(fakeAuthService, 'signOut').mockImplementation(async () => {})
    vi.spyOn(fakeAuthService, 'isVaultMember').mockResolvedValue({ data: true, error: null })
    vi.spyOn(fakeAuthService, 'loginWithPassword').mockImplementation(async (email) => ({
      error: null,
      user: {
        id: 'user-1',
        email,
        email_confirmed_at: new Date().toISOString(),
      } as never,
    }))
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  describe('login', () => {
    it('should resolve origin using DefaultOriginResolver when no resolver is provided and call login', async () => {
      await login()
      expect(fakeAuthService.login).toHaveBeenCalledWith('https://mocked-default-origin.com')
    })

    it('should resolve origin using custom resolver and call login', async () => {
      const mockResolver = {
        resolve: vi.fn().mockResolvedValue('https://custom-origin.com')
      }
      await login(mockResolver)
      expect(mockResolver.resolve).toHaveBeenCalled()
      expect(fakeAuthService.login).toHaveBeenCalledWith('https://custom-origin.com')
    })

    it('should fallback to DefaultOriginResolver when FormData is provided', async () => {
      const formData = new FormData()
      await login(formData)
      expect(fakeAuthService.login).toHaveBeenCalledWith('https://mocked-default-origin.com')
    })
  })

  describe('logout', () => {
    it('should call authService.logout', async () => {
      await logout()
      expect(fakeAuthService.logout).toHaveBeenCalled()
    })
  })

  describe('local credential login policy', () => {
    const baseEnv = {
      NODE_ENV: 'development',
      FINTRACK_LOCAL_PASSWORD_LOGIN: 'true',
      NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
    } as NodeJS.ProcessEnv

    it('requires explicit opt-in, development mode, and loopback Supabase URL', () => {
      expect(isLocalCredentialLoginEnabled(baseEnv)).toBe(true)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe(true)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: 'http://[::1]:54321' })).toBe(true)

      // Production self-hosted must render OAuth only, even with local flag + loopback URL
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NODE_ENV: 'production' })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NODE_ENV: 'test' })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, FINTRACK_LOCAL_PASSWORD_LOGIN: 'false' })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, FINTRACK_LOCAL_PASSWORD_LOGIN: undefined })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: 'https://remote.example.com' })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: 'not a url' })).toBe(false)
      expect(isLocalCredentialLoginEnabled({ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: undefined })).toBe(false)
    })
  })

  describe('loginWithCredentials', () => {
    it('should fail validation with invalid input', async () => {
      const result = await loginWithCredentials({ email: 'invalid-email', password: '123' })
      expect(result.success).toBe(false)
      expect((result as { error: string }).error).toContain('Format email tidak valid')
    })

    it('fails closed when local credential login is not enabled', async () => {
      process.env.NODE_ENV = 'production'
      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(getAuthService).not.toHaveBeenCalled()
      expect(fakeAuthService.loginWithPassword).not.toHaveBeenCalled()
    })

    it('rejects unauthorized email with a generic failure and no auth work', async () => {
      const result = await loginWithCredentials({ email: 'unauthorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.loginWithPassword).not.toHaveBeenCalled()
    })

    it('fails closed when AUTHORIZED_EMAIL is missing', async () => {
      delete process.env.AUTHORIZED_EMAIL
      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.loginWithPassword).not.toHaveBeenCalled()
    })

    it('normalizes email case and whitespace for the allowlist', async () => {
      process.env.AUTHORIZED_EMAIL = '  Authorized@Example.com '
      await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(fakeAuthService.loginWithPassword).toHaveBeenCalledWith('authorized@example.com', 'password123')
      expect(redirect).toHaveBeenCalledWith('/')
    })

    it('calls sign-in exactly once and redirects to / on success', async () => {
      await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })

      expect(fakeAuthService.loginWithPassword).toHaveBeenCalledTimes(1)
      expect(fakeAuthService.loginWithPassword).toHaveBeenCalledWith('authorized@example.com', 'password123')
      expect(fakeAuthService.isVaultMember).toHaveBeenCalledTimes(1)
      expect(redirect).toHaveBeenCalledWith('/')
    })

    it('returns a generic failure on wrong password and never signs up', async () => {
      vi.spyOn(fakeAuthService, 'loginWithPassword').mockResolvedValue({
        error: { message: 'Invalid login credentials' },
        user: null,
      })

      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'wrong-password' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.loginWithPassword).toHaveBeenCalledTimes(1)
      expect(redirect).not.toHaveBeenCalled()
    })

    it('signs out and fails when the signed-in user is not a vault member', async () => {
      vi.spyOn(fakeAuthService, 'isVaultMember').mockResolvedValue({ data: false, error: null })

      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.signOut).toHaveBeenCalledTimes(1)
      expect(redirect).not.toHaveBeenCalled()
    })

    it('signs out and fails when membership lookup errors', async () => {
      vi.spyOn(fakeAuthService, 'isVaultMember').mockResolvedValue({ data: null, error: new Error('db down') })

      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.signOut).toHaveBeenCalledTimes(1)
      expect(redirect).not.toHaveBeenCalled()
    })

    it('signs out and fails when the signed-in email is unverified', async () => {
      vi.spyOn(fakeAuthService, 'loginWithPassword').mockResolvedValue({
        error: null,
        user: { id: 'user-1', email: 'authorized@example.com', email_confirmed_at: null } as never,
      })

      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })
      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(fakeAuthService.signOut).toHaveBeenCalledTimes(1)
      expect(redirect).not.toHaveBeenCalled()
    })

    it('should catch generic errors and return generic invalid credentials', async () => {
      vi.spyOn(fakeAuthService, 'loginWithPassword').mockRejectedValue(new Error('DB error'))

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const result = await loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })

      expect(result).toEqual({ success: false, error: INVALID_CREDENTIALS })
      expect(consoleErrorSpy).toHaveBeenCalled()
      consoleErrorSpy.mockRestore()
    })

    it('should rethrow redirect errors', async () => {
      const redirectError = new Error('NEXT_REDIRECT')
      ;(redirectError as Error & { digest?: string }).digest = 'NEXT_REDIRECT;replace;/;307;'
      vi.spyOn(fakeAuthService, 'loginWithPassword').mockRejectedValue(redirectError)

      await expect(loginWithCredentials({ email: 'authorized@example.com', password: 'password123' })).rejects.toThrow('NEXT_REDIRECT')
    })
  })
})
