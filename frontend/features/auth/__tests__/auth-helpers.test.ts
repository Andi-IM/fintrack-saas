import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DefaultOriginResolver, resolveAuthOrigin } from '@/features/auth/actions/auth-helpers'

describe('DefaultOriginResolver', () => {
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    vi.clearAllMocks()
    originalEnv = { ...process.env }
    // Clean environment variables for tests
    delete process.env.APP_URL
    delete process.env.NEXT_PUBLIC_VERCEL_URL
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('returns the configured APP_URL origin', async () => {
    process.env.APP_URL = 'https://custom-app.com/auth/callback?from=login'
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).resolves.toBe('https://custom-app.com')
  })

  it('returns the configured Vercel origin when APP_URL is unset', async () => {
    process.env.NEXT_PUBLIC_VERCEL_URL = 'my-vercel-deployment.vercel.app'
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).resolves.toBe('https://my-vercel-deployment.vercel.app')
  })

  it('ignores request headers and uses the local origin in non-production', async () => {
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).resolves.toBe('http://localhost:3000')
  })

  it('rejects production OAuth when no trusted origin is configured', async () => {
    process.env.NODE_ENV = 'production'
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).rejects.toThrow(
      'APP_URL or NEXT_PUBLIC_VERCEL_URL must be configured for OAuth'
    )
  })

  it('rejects invalid configured origins in production', async () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_URL = 'javascript:alert(1)'
    process.env.NEXT_PUBLIC_VERCEL_URL = 'https://'
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).rejects.toThrow(
      'APP_URL or NEXT_PUBLIC_VERCEL_URL must be configured for OAuth'
    )
  })

  it('uses a valid Vercel origin when APP_URL is invalid', async () => {
    process.env.APP_URL = 'javascript:alert(1)'
    process.env.NEXT_PUBLIC_VERCEL_URL = 'trusted.vercel.app'
    const resolver = new DefaultOriginResolver()
    await expect(resolver.resolve()).resolves.toBe('https://trusted.vercel.app')
  })
})

describe('resolveAuthOrigin', () => {
  it('uses the configured APP_URL origin', async () => {
    process.env.APP_URL = 'https://app-url-from-wrapper.com'
    const result = await resolveAuthOrigin()
    expect(result).toBe('https://app-url-from-wrapper.com')
  })
})
