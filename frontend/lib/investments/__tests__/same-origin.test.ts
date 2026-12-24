import { describe, it, expect, afterEach } from 'vitest'
import { isTrustedSessionMutation } from '@/lib/investments/same-origin'

const APP_URL = process.env.APP_URL

afterEach(() => {
  if (APP_URL === undefined) delete process.env.APP_URL
  else process.env.APP_URL = APP_URL
})

function mutation(headers: Record<string, string> = {}): Request {
  return new Request('https://app.example.com/api/investments/data', { method: 'DELETE', headers })
}

describe('isTrustedSessionMutation', () => {
  it('rejects a cross-site browser origin', () => {
    process.env.APP_URL = 'https://app.example.com'
    expect(isTrustedSessionMutation(mutation({ origin: 'https://evil.example' }))).toBe(false)
  })

  it('accepts the configured app origin', () => {
    process.env.APP_URL = 'https://app.example.com'
    expect(isTrustedSessionMutation(mutation({ origin: 'https://app.example.com' }))).toBe(true)
  })

  it('rejects bearer-token callers even without an origin', () => {
    process.env.APP_URL = 'https://app.example.com'
    expect(isTrustedSessionMutation(mutation({ authorization: 'Bearer token' }))).toBe(false)
  })

  it('rejects a lookalike origin that only shares a prefix', () => {
    process.env.APP_URL = 'https://app.example.com'
    expect(isTrustedSessionMutation(mutation({ origin: 'https://app.example.com.evil.test' }))).toBe(false)
  })
})
